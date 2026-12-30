// SQLite behind the RawStore interface (store.ts): one file on the server's own disk, using the SQLite built into Node.
// Each collection is a table (id, doc), doc being the record as JSON, so any SQLite tool can read it:
//   SELECT doc ->> '$.firstName', doc ->> '$.lastName' FROM employees WHERE doc ->> '$.active' = 1;
// Never change rows by hand: punches and the audit log are hash-chained, and the daily check reports it.
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AlreadyExists, checkQuery, indexFor, NotFound, type Doc, type Filter, type Query, type RawReader, type RawStore, type WriteOp } from "./store.ts";

const inTransaction = new AsyncLocalStorage<boolean>();

// Table and field names come from the code, never from a request. Checked anyway, because they go into the SQL text.
const name = (s: string) => {
  if (!/^\w+$/.test(s)) throw new Error(`Bad name: ${s}`);
  return s;
};
const field = (f: string) => `(doc ->> '$.${name(f)}')`;

function condition([f, op, v]: Filter): [sql: string, value: string | number | null][] {
  if (v === null) return [[`${field(f)} IS NULL`, null]];
  const value = typeof v === "boolean" ? Number(v) : v; // JSON true reads back as 1
  if (op === "==") return [[`${field(f)} = ?`, value]];
  // A range only matches values of the same type, like Firestore.
  return [[`${field(f)} ${op} ? AND typeof${field(f)} ${typeof value === "string" ? "= 'text'" : "IN ('integer', 'real')"}`, value]];
}

export class SqliteStore implements RawStore {
  private db: DatabaseSync;
  private made = new Set<string>(); // tables and indexes known to exist
  private queue: Promise<unknown> = Promise.resolve();

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    // WAL: scripts can read while the server writes. The timeout is how long a write waits for another process.
    this.db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
  }

  private table(col: string) {
    if (!this.made.has(col)) {
      this.db.exec(`CREATE TABLE IF NOT EXISTS "${name(col)}" (id TEXT PRIMARY KEY, doc TEXT NOT NULL)`);
      this.made.add(col);
    }
    return `"${col}"`;
  }

  // The same indexes Firestore needs, made the first time a query asks for one.
  private index(col: string, q: Query) {
    const need = indexFor(col, q), fields = need ? [...need.eq, ...need.tail.map(([f]) => f)] : (q.where ?? []).slice(0, 1).map(([f]) => f);
    const key = `${col}__${fields.join("_")}`;
    if (!fields.length || this.made.has(key)) return;
    this.db.exec(`CREATE INDEX IF NOT EXISTS "${name(key)}" ON ${this.table(col)} (${fields.map(field).join(", ")})`);
    this.made.add(key);
  }

  private select(what: string, col: string, q: Query) {
    checkQuery(col, q);
    const from = this.table(col), where = (q.where ?? []).flatMap(condition);
    this.index(col, q);
    const order = [...(q.orderBy ?? []).map(([f, dir]) => `${field(f)} ${dir === "desc" ? "DESC" : "ASC"}`), "id"];
    const sql = `SELECT ${what} FROM ${from}${where.length ? ` WHERE ${where.map(([s]) => s).join(" AND ")}` : ""}${what === "doc" ? ` ORDER BY ${order.join(", ")}` : ""}${q.limit === undefined ? "" : ` LIMIT ${Math.trunc(q.limit)}`}`;
    return this.db.prepare(sql).all(...where.flatMap(([, v]) => (v === null ? [] : [v])));
  }

  async get(col: string, id: string): Promise<Doc | null> {
    const row = this.db.prepare(`SELECT doc FROM ${this.table(col)} WHERE id = ?`).get(id);
    return row ? JSON.parse(row.doc as string) : null;
  }
  async query(col: string, q: Query): Promise<Doc[]> {
    return this.select("doc", col, q).map((r) => JSON.parse(r.doc as string));
  }
  async count(col: string, q: Query) {
    return q.limit === undefined ? Number(this.select("count(*) AS n", col, q)[0].n) : (await this.query(col, q)).length;
  }

  // One at a time in this process; BEGIN IMMEDIATE holds off other processes (like npm run reset-password).
  transaction<R>(fn: (r: RawReader) => Promise<{ result: R; ops: WriteOp[] }>): Promise<R> {
    if (inTransaction.getStore()) return Promise.reject(new Error("A transaction was started inside another transaction. Pass the transaction (tx) down instead."));
    return this.next(() => inTransaction.run(true, async () => {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const { result, ops } = await fn(this);
        for (const op of ops) this.write(op);
        this.db.exec("COMMIT");
        return result;
      } catch (e) {
        this.db.exec("ROLLBACK");
        this.made.clear(); // tables made in this transaction are gone again
        throw e;
      }
    }));
  }

  private next<R>(fn: () => R | Promise<R>): Promise<R> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private write(op: WriteOp) {
    const t = this.table(op.col), key = `${op.col}/${op.id}`;
    if (op.kind === "delete") { this.db.prepare(`DELETE FROM ${t} WHERE id = ?`).run(op.id); return; }
    const old = this.db.prepare(`SELECT doc FROM ${t} WHERE id = ?`).get(op.id);
    if (op.kind === "create" && old) throw new AlreadyExists(key);
    if (op.kind === "update" && !old) throw new NotFound(key);
    const doc = op.kind === "update" ? { ...JSON.parse(old!.doc as string), ...op.data } : op.data;
    this.db.prepare(`INSERT INTO ${t} (id, doc) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET doc = excluded.doc`).run(op.id, JSON.stringify(doc));
  }

  // A complete copy of the database in a new file, safe while the app is running.
  backup(file: string): Promise<void> {
    return this.next(() => { this.db.prepare("VACUUM INTO ?").run(file); });
  }
  close() { this.db.close(); }
}
