import type { Conn, DB, Row } from "./db/client.ts";
import { sha256 } from "./secrets.ts";

type Chained = "punches" | "auditLog";

// Hash covers the previous row's hash plus every field, so editing or deleting any row (even straight in the
// database itself or the Firestore console, which skips the app's rules) breaks verification from that row on. Rows are numbered (seq) in
// the order they were written; the data layer fills in seq, prevHash and hash (db/client.ts).
// ponytail: someone who rewrites the whole chain isn't caught by the chain alone; the daily anchor (backup.ts) is.
export function rowHash(prevHash: string | null, row: Record<string, unknown>) {
  const body = Object.keys(row).filter((k) => k !== "hash" && k !== "prevHash").sort().map((k) => [k, row[k] ?? null]);
  return sha256(JSON.stringify([prevHash, body]));
}

export async function headHash(db: Conn, table: Chained) {
  const last = await db.first(table, { orderBy: [["seq", "desc"]] });
  return last?.hash ?? null;
}

const PAGE = 1000;

// Reads the chain in order, a page at a time.
export async function verifyChain(db: Conn, table: Chained): Promise<{ ok: true } | { ok: false; brokenAt: string }> {
  let prev: string | null = null, expected = 1, after = 0;
  for (;;) {
    const page: Row<Chained>[] = await db.find(table, { where: [["seq", ">", after]], orderBy: [["seq", "asc"]], limit: PAGE });
    for (const row of page as unknown as Record<string, unknown>[]) {
      // A missing number means a row was deleted.
      if (row.seq !== expected || row.prevHash !== prev || row.hash !== rowHash(prev, row)) return { ok: false, brokenAt: String(row.id) };
      prev = row.hash as string;
      expected++;
    }
    if (page.length < PAGE) {
      // The newest rows deleted: the chain still holds together, but the head the app last wrote is gone.
      const head = "store" in db ? await (db as DB).store.get("_chains", table) : null;
      if (head && head.hash !== prev) return { ok: false, brokenAt: "end of the chain" };
      return { ok: true };
    }
    after = page.at(-1)!.seq;
  }
}
