// Tests: build the demo organization once per test file, then hand each test its own instant copy, in memory.
// TEST_DB=sqlite runs every test on SQLite instead (npm run test:sqlite).
import { makeDb, type DB } from "./db/client.ts";
import { MemoryStore, type Doc, type RawStore } from "./db/store.ts";
import { SqliteStore } from "./db/sqlite.ts";
import { seed } from "./seed.ts";
import { checkIndex } from "./db/indexes.ts";

const sqlite = process.env.TEST_DB === "sqlite";

// Every query in a test must have its Firestore index (firestore.indexes.json).
const store = () => Object.assign(new MemoryStore(), { onIndex: checkIndex });

let snapshot: MemoryStore | undefined;

export async function seededDb(): Promise<DB> {
  if (!snapshot) {
    const s = store();
    await seed(makeDb(s));
    snapshot = s;
  }
  if (!sqlite) return makeDb(snapshot.snapshot());
  const s: RawStore = new SqliteStore(":memory:"), all = [...snapshot["data"]];
  await s.transaction(async () => ({ result: null, ops: all.flatMap(([col, docs]) => [...docs].map(([id, data]) => ({ kind: "create" as const, col, id, data }))) }));
  return makeDb(s);
}

export const emptyDb = (): DB => makeDb(sqlite ? new SqliteStore(":memory:") : store());

// Plays someone editing the database directly, around the app: changes a stored record, or deletes it (null).
export const tamper = (db: DB, col: string, id: string, data: Doc | null) =>
  db.store.transaction(async () => ({ result: null, ops: [data ? { kind: "update" as const, col, id, data } : { kind: "delete" as const, col, id }] }));
