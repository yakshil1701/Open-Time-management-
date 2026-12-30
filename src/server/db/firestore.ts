// Cloud Firestore behind the RawStore interface (store.ts). Server only: it uses the Admin SDK with the app's own
// service account. Browsers never talk to Firestore directly (firestore.rules refuses every request from one).
import { AsyncLocalStorage } from "node:async_hooks";
import { getApps, initializeApp } from "firebase-admin/app";
import { getFirestore, type Firestore, type Query as FsQuery, type Transaction } from "firebase-admin/firestore";
import { AlreadyExists, checkQuery, NotFound, type Doc, type Query, type RawReader, type RawStore, type WriteOp } from "./store.ts";

const inTransaction = new AsyncLocalStorage<boolean>();

// gRPC status codes Firestore uses for a failed create and a failed update.
const ALREADY_EXISTS = 6, NOT_FOUND = 5;

export class FirestoreStore implements RawStore {
  private fs: Firestore;
  constructor(fs: Firestore) { this.fs = fs; }

  private build(col: string, q: Query): FsQuery {
    checkQuery(col, q);
    let ref: FsQuery = this.fs.collection(col);
    for (const [f, op, v] of q.where ?? []) ref = ref.where(f, op, v);
    for (const [f, dir] of q.orderBy ?? []) ref = ref.orderBy(f, dir);
    if (q.limit !== undefined) ref = ref.limit(q.limit);
    return ref;
  }

  private reader(t?: Transaction): RawReader {
    return {
      get: async (col, id) => {
        const ref = this.fs.collection(col).doc(id);
        const snap = t ? await t.get(ref) : await ref.get();
        return snap.exists ? (snap.data() as Doc) : null;
      },
      query: async (col, q) => {
        const ref = this.build(col, q);
        const snap = t ? await t.get(ref) : await ref.get();
        return snap.docs.map((d) => d.data() as Doc);
      },
      count: async (col, q) => {
        const agg = this.build(col, q).count();
        const snap = t ? await t.get(agg) : await agg.get();
        return snap.data().count;
      },
    };
  }

  get(col: string, id: string) { return this.reader().get(col, id); }
  query(col: string, q: Query) { return this.reader().query(col, q); }
  count(col: string, q: Query) { return this.reader().count(col, q); }

  async transaction<R>(fn: (r: RawReader) => Promise<{ result: R; ops: WriteOp[] }>): Promise<R> {
    if (inTransaction.getStore()) throw new Error("A transaction was started inside another transaction. Pass the transaction (tx) down instead.");
    try {
      return await inTransaction.run(true, () => this.fs.runTransaction(async (t) => {
        const { result, ops } = await fn(this.reader(t));
        for (const op of ops) {
          const ref = this.fs.collection(op.col).doc(op.id);
          if (op.kind === "create") t.create(ref, op.data);
          else if (op.kind === "set") t.set(ref, op.data);
          else if (op.kind === "update") t.update(ref, op.data);
          else t.delete(ref);
        }
        return result;
      }));
    } catch (e) {
      const code = (e as { code?: number }).code, msg = (e as Error).message ?? "";
      if (code === ALREADY_EXISTS) throw new AlreadyExists(/documents\/(\S+)/.exec(msg)?.[1] ?? msg);
      if (code === NOT_FOUND) throw new NotFound(/documents\/(\S+)/.exec(msg)?.[1] ?? msg);
      throw e;
    }
  }
}

// One Firestore client per server process. On App Hosting the project and credentials come from the environment;
// locally, FIRESTORE_EMULATOR_HOST points it at the emulator.
export function firestoreFromEnv() {
  const app = getApps()[0] ?? initializeApp(process.env.GCLOUD_PROJECT || process.env.FIREBASE_PROJECT_ID
    ? { projectId: process.env.GCLOUD_PROJECT ?? process.env.FIREBASE_PROJECT_ID } : undefined);
  const fs = getFirestore(app, process.env.FIRESTORE_DATABASE_ID || "(default)");
  try { fs.settings({ ignoreUndefinedProperties: true }); } catch { /* already set by an earlier call */ }
  return new FirestoreStore(fs);
}

// A store for one named project (browser tests: each test server has its own emulator project, so their data never mixes).
export function firestoreFor(projectId: string) {
  const app = getApps().find((a) => a.name === projectId) ?? initializeApp({ projectId }, projectId);
  const fs = getFirestore(app);
  try { fs.settings({ ignoreUndefinedProperties: true }); } catch { /* already set */ }
  return new FirestoreStore(fs);
}
