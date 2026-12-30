// The raw document store under the data layer (client.ts): SQLite (sqlite.ts), Cloud Firestore (firestore.ts), or memory for tests.
// All behave the same on purpose: a transaction only reads while it runs and writes everything at the end, all or nothing.
import { AsyncLocalStorage } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";

const inTransaction = new AsyncLocalStorage<boolean>();

export type Op = "==" | "<" | "<=" | ">" | ">=";
export type Filter = readonly [field: string, op: Op, value: string | number | boolean | null];
export type Query = { where?: Filter[]; orderBy?: [field: string, dir: "asc" | "desc"][]; limit?: number };
export type Doc = Record<string, unknown>;

export type WriteOp =
  | { kind: "create"; col: string; id: string; data: Doc } // fails if the document exists
  | { kind: "set"; col: string; id: string; data: Doc }
  | { kind: "update"; col: string; id: string; data: Doc } // fails if it doesn't
  | { kind: "delete"; col: string; id: string };

export interface RawReader {
  get(col: string, id: string): Promise<Doc | null>;
  query(col: string, q: Query): Promise<Doc[]>;
  count(col: string, q: Query): Promise<number>;
}

export interface RawStore extends RawReader {
  // Runs fn (possibly more than once, if another write got in first), then commits the writes it returns.
  transaction<R>(fn: (r: RawReader) => Promise<{ result: R; ops: WriteOp[] }>): Promise<R>;
  backup?(file: string): Promise<void>; // SQLite only; Firestore makes its own backups
}

// Raised when a create meets an existing document. The data layer turns it into a readable message.
export class AlreadyExists extends Error {
  path: string;
  constructor(path: string) { super(`Document already exists: ${path}`); this.path = path; }
}
export class NotFound extends Error {
  path: string;
  constructor(path: string) { super(`No document to update: ${path}`); this.path = path; }
}

// ---------- Firestore's query rules, checked by the memory store too, so tests catch queries Firestore would refuse ----------

const RANGE: Op[] = ["<", "<=", ">", ">="];

export function checkQuery(col: string, q: Query) {
  const ranged = [...new Set((q.where ?? []).filter(([, op]) => RANGE.includes(op)).map(([f]) => f))];
  if (ranged.length > 1) throw new Error(`Query on ${col} has range filters on two fields (${ranged.join(", ")}). Filter one of them in code.`);
  if (ranged.length && q.orderBy?.length && q.orderBy[0][0] !== ranged[0]) {
    throw new Error(`Query on ${col} filters ${ranged[0]} by range, so it must order by ${ranged[0]} first.`);
  }
}

// The composite index a query needs (Firestore builds single-field ones itself): its equality fields, then its order
// and range fields. Used to check firestore.indexes.json.
export type IndexNeed = { collection: string; eq: string[]; tail: [string, "asc" | "desc"][] };
export function indexFor(col: string, q: Query): IndexNeed | null {
  const eq = [...new Set((q.where ?? []).filter(([, op]) => op === "==").map(([f]) => f))].sort();
  const range = (q.where ?? []).find(([, op]) => RANGE.includes(op))?.[0];
  const tail: [string, "asc" | "desc"][] = [];
  for (const [f, d] of q.orderBy ?? []) if (!eq.includes(f) && !tail.some(([t]) => t === f)) tail.push([f, d]);
  if (range && !eq.includes(range) && !tail.some(([t]) => t === range)) tail.push([range, "asc"]);
  if (eq.length + tail.length < 2 || !tail.length) return null; // one field, or equality only (Firestore merges those)
  return { collection: col, eq, tail };
}

// ---------- In memory (tests) ----------

// Firestore's order of types, then values within a type.
const typeRank = (v: unknown) => (v === null || v === undefined ? 0 : typeof v === "boolean" ? 1 : typeof v === "number" ? 2 : typeof v === "string" ? 3 : 4);
export function compare(a: unknown, b: unknown) {
  const ta = typeRank(a), tb = typeRank(b);
  if (ta !== tb) return ta - tb;
  if (ta === 3) return Buffer.compare(Buffer.from(a as string), Buffer.from(b as string)); // UTF-8 byte order, like Firestore
  return (a as number) < (b as number) ? -1 : (a as number) > (b as number) ? 1 : 0;
}

function matches(doc: Doc, [field, op, value]: Filter) {
  const v = doc[field] ?? null;
  if (op === "==") return isDeepStrictEqual(v, value);
  if (typeRank(v) !== typeRank(value)) return false; // range filters only match values of the same type
  const c = compare(v, value);
  return op === "<" ? c < 0 : op === "<=" ? c <= 0 : op === ">" ? c > 0 : c >= 0;
}

export function runQuery(docs: Iterable<Doc>, q: Query) {
  let out = [...docs].filter((d) => (q.where ?? []).every((f) => matches(d, f)));
  const order = q.orderBy ?? [];
  // Firestore leaves out documents that lack an ordered field; ours always have every field.
  out.sort((a, b) => {
    for (const [f, dir] of order) {
      const c = compare(a[f] ?? null, b[f] ?? null);
      if (c) return dir === "asc" ? c : -c;
    }
    return compare(a.id, b.id); // then by document id, as Firestore does
  });
  if (q.limit !== undefined) out = out.slice(0, q.limit);
  return out;
}

const clone = <T>(v: T): T => structuredClone(v);

export class MemoryStore implements RawStore {
  private data = new Map<string, Map<string, Doc>>();
  // Called with every composite index a query needs (tests check them against firestore.indexes.json).
  onIndex?: (need: IndexNeed) => void;
  private queue: Promise<unknown> = Promise.resolve();

  private col(name: string) {
    let c = this.data.get(name);
    if (!c) this.data.set(name, (c = new Map()));
    return c;
  }

  async get(col: string, id: string) {
    const d = this.col(col).get(id);
    return d ? clone(d) : null;
  }

  async query(col: string, q: Query) {
    checkQuery(col, q);
    const idx = indexFor(col, q);
    if (idx) this.onIndex?.(idx);
    return runQuery(this.col(col).values(), q).map(clone);
  }

  async count(col: string, q: Query) {
    return (await this.query(col, q)).length;
  }

  // One at a time, like a database with a single writer: no retries needed.
  // A transaction started inside another would wait forever here (and in Firestore it wouldn't be part of the first),
  // so it's refused: code inside a transaction must use the transaction it was given.
  transaction<R>(fn: (r: RawReader) => Promise<{ result: R; ops: WriteOp[] }>): Promise<R> {
    if (inTransaction.getStore()) return Promise.reject(new Error("A transaction was started inside another transaction. Pass the transaction (tx) down instead."));
    const run = this.queue.then(() => inTransaction.run(true, async () => {
      const { result, ops } = await fn(this);
      this.apply(ops);
      return result;
    }));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private apply(ops: WriteOp[]) {
    // Check everything first, so a failing commit changes nothing.
    const exists = (col: string, id: string) => this.col(col).has(id);
    const state = new Map<string, boolean>();
    for (const op of ops) {
      const key = `${op.col}/${op.id}`, has = state.get(key) ?? exists(op.col, op.id);
      if (op.kind === "create" && has) throw new AlreadyExists(key);
      if (op.kind === "update" && !has) throw new NotFound(key);
      state.set(key, op.kind !== "delete");
    }
    for (const op of ops) {
      const c = this.col(op.col);
      if (op.kind === "delete") c.delete(op.id);
      else if (op.kind === "update") c.set(op.id, { ...c.get(op.id), ...clone(op.data) });
      else c.set(op.id, clone(op.data));
    }
  }

  // Tests: an instant independent copy (a seeded organization per test), and direct access to play an attacker.
  snapshot() {
    const copy = new MemoryStore();
    copy.onIndex = this.onIndex;
    for (const [name, docs] of this.data) copy.data.set(name, new Map([...docs].map(([id, d]) => [id, clone(d)])));
    return copy;
  }
  raw(col: string) {
    return this.col(col);
  }
}
