// Throwaway SQLite databases for the browser tests (playwright.config.ts starts a server on each).
//   node scripts/e2e-db.ts        -> data/e2e-demo.db, the demo organization
//   node scripts/e2e-db.ts empty  -> data/e2e-empty.db, a brand-new install
import { pathToFileURL } from "node:url";
import { rmSync } from "node:fs";
import { makeDb, type DB } from "../src/server/db/client.ts";
import { SqliteStore } from "../src/server/db/sqlite.ts";
import { sha256 } from "../src/server/secrets.ts";
import { seed } from "../src/server/seed.ts";

export const e2eFile = (name: "demo" | "empty") => `data/e2e-${name}.db`;

const open: Record<string, DB> = {};
export const e2eDb = (name: "demo" | "empty") => (open[name] ??= makeDb(new SqliteStore(e2eFile(name))));

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const name = process.argv[2] === "empty" ? "empty" : "demo";
  for (const end of ["", "-wal", "-shm"]) rmSync(e2eFile(name) + end, { force: true });
  rmSync(`data/e2e-${name}-photos`, { recursive: true, force: true });
  const db = e2eDb(name);
  if (name === "demo") {
    await seed(db);
    // A second kiosk so the lockout test doesn't lock the one other tests use.
    await db.insert("kioskDevices", { id: "kiosk-e2e-lockout", propertyId: "demo", name: "Lockout test iPad", tokenHash: sha256("e2e-lockout-device-token") });
  }
  console.log(`${e2eFile(name)} ready`);
}
