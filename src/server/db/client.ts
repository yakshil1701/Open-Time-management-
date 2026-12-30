// The data layer: typed collections over a document store (SQLite or Firestore; memory in tests), with the same guarantees
// on each: transactions, unique values, allowed values, append-only and hash-chained records.
// Every write goes through here; nothing else writes to the store (except tests playing an attacker).
import { sha256 } from "../secrets.ts";
import { rowHash } from "../chain.ts";
import { AlreadyExists, NotFound, runQuery, type Doc, type Filter, type Query as RawQuery, type RawReader, type RawStore, type WriteOp } from "./store.ts";
import { SPECS, type Table, type Tables } from "./schema.ts";
import { firestoreFromEnv } from "./firestore.ts";
import { SqliteStore } from "./sqlite.ts";

export type Row<T extends Table> = Tables[T];
// Fields with defaults (and the chain fields the layer fills in) may be left out.
export type Insert<T extends Table> = Partial<Row<T>> & { id: string };

export type Query<T extends Table> = {
  eq?: Partial<Row<T>>; // field == value for each key
  where?: Filter[]; // other comparisons: ["at", ">=", from]
  orderBy?: [keyof Row<T> & string, "asc" | "desc"][];
  limit?: number;
};

export class ConstraintError extends Error {}

const UNIQUE = "_unique", CHAINS = "_chains";

export interface Conn {
  get<T extends Table>(t: T, id: string): Promise<Row<T> | null>;
  find<T extends Table>(t: T, q?: Query<T>): Promise<Row<T>[]>;
  first<T extends Table>(t: T, q?: Query<T>): Promise<Row<T> | null>;
  count<T extends Table>(t: T, q?: Query<T>): Promise<number>;
  insert<T extends Table>(t: T, row: Insert<T>): Promise<Row<T>>;
  update<T extends Table>(t: T, id: string, patch: Partial<Row<T>>): Promise<void>;
  remove<T extends Table>(t: T, id: string): Promise<void>;
  // Runs fn as one all-or-nothing transaction. Inside a transaction, it just runs fn in the same one.
  transaction<R>(fn: (tx: Tx) => Promise<R>): Promise<R>;
}
export type DB = Conn & { store: RawStore };
export type Tx = Conn & { inTransaction: true };

function toRaw<T extends Table>(q: Query<T> = {}): RawQuery {
  const where: Filter[] = Object.entries(q.eq ?? {}).map(([f, v]) => [f, "==", (v ?? null) as Filter[2]]);
  return { where: [...where, ...(q.where ?? [])], orderBy: q.orderBy, limit: q.limit };
}

// Stored form <-> row: JSON fields become text.
function encode<T extends Table>(t: T, row: Partial<Row<T>>): Doc {
  const out: Doc = { ...row };
  for (const f of SPECS[t].json ?? []) if (f in out) out[f] = JSON.stringify(out[f] ?? null);
  return out;
}
function decode<T extends Table>(t: T, doc: Doc | null): Row<T> | null {
  if (!doc) return null;
  const out: Doc = { ...doc };
  for (const f of SPECS[t].json ?? []) if (typeof out[f] === "string") out[f] = JSON.parse(out[f] as string);
  return out as Row<T>;
}

// A transaction's view: reads go to the store and see this transaction's own writes; writes wait for the commit.
class TxBuffer {
  private ops = new Map<string, WriteOp>(); // in order of first write
  private r: RawReader;
  constructor(r: RawReader) { this.r = r; }

  async get(col: string, id: string): Promise<Doc | null> {
    const op = this.ops.get(`${col}/${id}`);
    if (!op) return this.r.get(col, id);
    if (op.kind === "delete") return null;
    if (op.kind === "update") {
      const base = await this.r.get(col, id);
      return base ? { ...base, ...op.data } : null;
    }
    return { ...op.data };
  }

  async query(col: string, q: RawQuery): Promise<Doc[]> {
    const mine = [...this.ops.values()].filter((o) => o.col === col);
    if (!mine.length) return this.r.query(col, q);
    const byId = new Map((await this.r.query(col, { ...q, limit: undefined })).map((d) => [d.id as string, d]));
    for (const o of mine) {
      const d = await this.get(col, o.id);
      if (d) byId.set(o.id, d); else byId.delete(o.id);
    }
    return runQuery(byId.values(), q);
  }

  async count(col: string, q: RawQuery) {
    return [...this.ops.values()].some((o) => o.col === col) ? (await this.query(col, q)).length : this.r.count(col, q);
  }

  write(op: WriteOp) {
    const key = `${op.col}/${op.id}`, prev = this.ops.get(key);
    if (!prev) { this.ops.set(key, op); return; }
    if (op.kind === "delete") {
      if (prev.kind === "create") this.ops.delete(key); // made and removed in the same transaction
      else this.ops.set(key, op);
    } else if (op.kind === "update") {
      if (prev.kind === "delete") throw new NotFound(key);
      this.ops.set(key, { ...prev, data: { ...prev.data, ...op.data } } as WriteOp);
    } else if (op.kind === "create") {
      if (prev.kind !== "delete") throw new AlreadyExists(key);
      this.ops.set(key, { kind: "set", col: op.col, id: op.id, data: op.data });
    } else {
      this.ops.set(key, prev.kind === "create" ? { ...op, kind: "create" } : op);
    }
  }

  list() {
    return [...this.ops.values()];
  }
}

const uniqueId = (t: string, fields: string[], row: Doc) => {
  const values = fields.map((f) => row[f] ?? null);
  return values.some((v) => v === null) ? null : `${t}~${fields.join("+")}~${sha256(JSON.stringify(values))}`;
};

function txConn(buf: TxBuffer): Tx {
  const conn: Tx = {
    inTransaction: true,
    get: async (t, id) => decode(t, await buf.get(t, id)),
    find: async (t, q) => (await buf.query(t, toRaw(q))).map((d) => decode(t, d)!),
    first: async (t, q) => decode(t, (await buf.query(t, toRaw({ ...q, limit: 1 })))[0] ?? null),
    count: (t, q) => buf.count(t, toRaw(q)),

    async insert(t, input) {
      const spec = SPECS[t] as (typeof SPECS)[Table];
      let row = { ...spec.defaults?.(), ...input } as Doc;
      for (const k of Object.keys(row)) if (row[k] === undefined) row[k] = null;
      const broken = (spec.check as ((r: Doc) => string | null) | undefined)?.(row);
      if (broken) throw new ConstraintError(`CHECK constraint failed: ${broken}`);
      if (spec.chained) {
        const head = (await buf.get(CHAINS, t)) as { seq: number; hash: string } | null;
        const seq = (head?.seq ?? 0) + 1, prevHash = head?.hash ?? null;
        const { prevHash: _p, hash: _h, ...rest } = row;
        row = { ...rest, seq, prevHash };
        row.hash = rowHash(prevHash, row);
        buf.write({ kind: "set", col: CHAINS, id: t, data: { seq, hash: row.hash } });
      }
      for (const fields of spec.unique ?? []) {
        const key = uniqueId(t, fields as string[], row);
        if (key) buf.write({ kind: "create", col: UNIQUE, id: key, data: { table: t, id: input.id, fields } });
      }
      buf.write({ kind: "create", col: t, id: input.id, data: encode(t, row as Partial<Row<typeof t>>) });
      return row as Row<typeof t>;
    },

    async update(t, id, patch) {
      const spec = SPECS[t] as (typeof SPECS)[Table];
      if (spec.appendOnly) throw new ConstraintError(spec.appendOnly);
      const before = await buf.get(t, id);
      if (!before) return; // like SQL: updating nothing is not an error
      const clean = Object.fromEntries(Object.entries(patch).filter(([k, v]) => v !== undefined && k !== "id"));
      const after = { ...decode(t, before), ...clean } as Doc;
      const broken = (spec.check as ((r: Doc) => string | null) | undefined)?.(after);
      if (broken) throw new ConstraintError(`CHECK constraint failed: ${broken}`);
      for (const fields of spec.unique ?? []) {
        const was = uniqueId(t, fields as string[], decode(t, before) as Doc), now = uniqueId(t, fields as string[], after);
        if (was === now) continue;
        if (was) buf.write({ kind: "delete", col: UNIQUE, id: was });
        if (now) buf.write({ kind: "create", col: UNIQUE, id: now, data: { table: t, id, fields } });
      }
      buf.write({ kind: "update", col: t, id, data: encode(t, clean as Partial<Row<typeof t>>) });
    },

    async remove(t, id) {
      const spec = SPECS[t] as (typeof SPECS)[Table];
      if (spec.appendOnly) throw new ConstraintError(spec.appendOnly);
      const before = await buf.get(t, id);
      if (!before) return;
      // Anyone who ever clocked in can't be deleted: deactivate them, their hours stay.
      if (t === "employees" && (await buf.query("punches", { where: [["employeeId", "==", id]], limit: 1 })).length) {
        throw new ConstraintError("deactivate employees instead of deleting");
      }
      for (const fields of spec.unique ?? []) {
        const key = uniqueId(t, fields as string[], decode(t, before) as Doc);
        if (key) buf.write({ kind: "delete", col: UNIQUE, id: key });
      }
      buf.write({ kind: "delete", col: t, id });
    },

    transaction: (fn) => fn(conn),
  };
  return conn;
}

// "UNIQUE constraint failed: employees.email", like the old database said, so callers and tests can tell what clashed.
function explain(e: unknown): never {
  if (e instanceof AlreadyExists) {
    const m = /_unique\/([^/\s]+)/.exec(e.path) ?? /^_unique\/(.+)$/.exec(e.path);
    if (m) {
      const [table, fields] = m[1].split("~");
      throw new ConstraintError(`UNIQUE constraint failed: ${table}.${(fields ?? "").split("+").join(", ")}`);
    }
    throw new ConstraintError(`UNIQUE constraint failed: ${e.path}`);
  }
  throw e;
}

export function makeDb(store: RawStore): DB {
  const run = <R>(fn: (tx: Tx) => Promise<R>) =>
    store.transaction(async (r) => {
      const buf = new TxBuffer(r);
      const result = await fn(txConn(buf));
      return { result, ops: buf.list() };
    }).catch(explain);
  return {
    store,
    get: async (t, id) => decode(t, await store.get(t, id)),
    find: async (t, q) => (await store.query(t, toRaw(q))).map((d) => decode(t, d)!),
    first: async (t, q) => decode(t, (await store.query(t, toRaw({ ...q, limit: 1 })))[0] ?? null),
    count: (t, q) => store.count(t, toRaw(q)),
    insert: (t, row) => run((tx) => tx.insert(t, row)),
    update: (t, id, patch) => run((tx) => tx.update(t, id, patch)),
    remove: (t, id) => run((tx) => tx.remove(t, id)),
    transaction: run,
  };
}

// Which database this server uses: DATABASE=sqlite or DATABASE=firebase. Not set: Firebase when it's configured
// (Firebase App Hosting, a project id, the emulator), else an SQLite file, which needs no setup.
export function databaseKind(env: Record<string, string | undefined> = process.env): "sqlite" | "firebase" {
  if (env.DATABASE === "sqlite" || env.DATABASE === "firebase") return env.DATABASE;
  if (env.DATABASE) throw new Error(`DATABASE must be sqlite or firebase, not "${env.DATABASE}".`);
  return env.FIRESTORE_EMULATOR_HOST || env.K_SERVICE || env.GCLOUD_PROJECT || env.FIREBASE_CONFIG ? "firebase" : "sqlite";
}

// One connection per server process (kept across dev hot reloads).
const g = globalThis as { __timeclockDb?: DB };
export function getDb(): DB {
  if (g.__timeclockDb) return g.__timeclockDb;
  if (databaseKind() === "firebase") return (g.__timeclockDb = makeDb(firestoreFromEnv()));
  // The disk there is wiped on every restart, so an SQLite file would lose every record.
  if (process.env.K_SERVICE) throw new Error("SQLite can't be used on Firebase App Hosting or Cloud Run. Set DATABASE=firebase.");
  return (g.__timeclockDb = makeDb(new SqliteStore(process.env.DATABASE_PATH || "data/timeclock.db")));
}
export const setDb = (db: DB | undefined) => { g.__timeclockDb = db; };
