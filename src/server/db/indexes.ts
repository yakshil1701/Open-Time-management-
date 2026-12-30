// Tests only: Firestore refuses a query whose composite index isn't deployed, so the memory store used in tests
// refuses it too, by checking each query against firestore.indexes.json. RECORD_INDEXES=<file> lists them instead.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import type { IndexNeed } from "./store.ts";

type IndexFile = { indexes: { collectionGroup: string; fields: { fieldPath: string; order: "ASCENDING" | "DESCENDING" }[] }[] };
let declared: IndexFile["indexes"] | null = null;

// The indexes deployed with the app (firestore.indexes.json). A query fits one when the index starts with the query's
// equality fields (any order) and then has its order and range fields in the same order and direction.
export function hasIndex(need: IndexNeed, file = "firestore.indexes.json") {
  declared ??= existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as IndexFile).indexes : [];
  const dir = (d: "asc" | "desc") => (d === "asc" ? "ASCENDING" : "DESCENDING");
  return declared.some((ix) => ix.collectionGroup === need.collection && ix.fields.length === need.eq.length + need.tail.length
    && need.eq.every((f) => ix.fields.slice(0, need.eq.length).some((x) => x.fieldPath === f && x.order === "ASCENDING"))
    && need.tail.every(([f, d], i) => ix.fields[need.eq.length + i].fieldPath === f && ix.fields[need.eq.length + i].order === dir(d)));
}

export function checkIndex(need: IndexNeed) {
  if (process.env.RECORD_INDEXES) appendFileSync(process.env.RECORD_INDEXES, `${JSON.stringify(need)}\n`);
  else if (!hasIndex(need)) throw new Error(`Missing index in firestore.indexes.json: ${need.collection} (${[...need.eq, ...need.tail.map(([f, d]) => `${f} ${d}`)].join(", ")})`);
}
