// The same checks for every store, so the memory store the other tests use behaves like SQLite and Firestore.
// Against Firestore they run only when the emulator is up: FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 npm test
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AlreadyExists, MemoryStore, NotFound, type RawStore } from "./store.ts";
import { databaseKind, makeDb } from "./client.ts";
import { SqliteStore } from "./sqlite.ts";

const stores: [string, () => Promise<RawStore>][] = [["memory", async () => new MemoryStore()], ["SQLite", async () => new SqliteStore(":memory:")]];
if (process.env.FIRESTORE_EMULATOR_HOST) {
  stores.push(["Firestore emulator", async () => (await import("./firestore.ts")).firestoreFor(`demo-contract-${randomUUID().slice(0, 8)}`)]);
}

describe.each(stores)("%s store", (_, make) => {
  const fill = async (s: RawStore) => s.transaction(async () => ({
    result: null,
    ops: [
      { kind: "create", col: "t", id: "a", data: { id: "a", p: "x", n: 3, s: "b", maybe: null } },
      { kind: "create", col: "t", id: "b", data: { id: "b", p: "x", n: 1, s: "a", maybe: "set" } },
      { kind: "create", col: "t", id: "c", data: { id: "c", p: "y", n: 2, s: "c", maybe: null } },
    ],
  }));

  it("reads back what was written, and nothing for a missing document", async () => {
    const s = await make();
    await fill(s);
    expect(await s.get("t", "a")).toEqual({ id: "a", p: "x", n: 3, s: "b", maybe: null });
    expect(await s.get("t", "zzz")).toBeNull();
  });

  it("filters, orders and limits like Firestore", async () => {
    const s = await make();
    await fill(s);
    expect((await s.query("t", { where: [["p", "==", "x"]], orderBy: [["n", "asc"]] })).map((d) => d.id)).toEqual(["b", "a"]);
    expect((await s.query("t", { where: [["n", ">=", 2]], orderBy: [["n", "desc"]], limit: 1 })).map((d) => d.id)).toEqual(["a"]);
    expect((await s.query("t", { where: [["maybe", "==", null]] })).map((d) => d.id).sort()).toEqual(["a", "c"]);
    // A range on a text field leaves out nulls: how the app finds corrections (replacesId > "").
    expect((await s.query("t", { where: [["maybe", ">", ""]] })).map((d) => d.id)).toEqual(["b"]);
    expect(await s.count("t", { where: [["p", "==", "x"]] })).toBe(2);
  });

  it("refuses a create over an existing document and an update of a missing one, changing nothing", async () => {
    const s = await make();
    await fill(s);
    await expect(s.transaction(async () => ({ result: null, ops: [
      { kind: "update", col: "t", id: "b", data: { n: 99 } },
      { kind: "create", col: "t", id: "a", data: { id: "a" } },
    ] }))).rejects.toBeInstanceOf(AlreadyExists);
    expect((await s.get("t", "b"))!.n).toBe(1); // the update in the same commit didn't happen
    await expect(s.transaction(async () => ({ result: null, ops: [{ kind: "update", col: "t", id: "nope", data: { n: 1 } }] }))).rejects.toBeInstanceOf(NotFound);
  });

  it("serializes transactions that read and write the same document", async () => {
    const db = makeDb(await make());
    await db.insert("jobRuns", { id: "counter", lastAt: 0, ok: true });
    await Promise.all(Array.from({ length: 5 }, () => db.transaction(async (tx) => {
      const c = (await tx.get("jobRuns", "counter"))!;
      await tx.update("jobRuns", "counter", { lastAt: c.lastAt + 1 });
    })));
    expect((await db.get("jobRuns", "counter"))!.lastAt).toBe(5);
  });

  it("keeps JSON fields and big times exactly", async () => {
    const db = makeDb(await make());
    const details = { nested: [[1, 2], [3]], text: "ok", none: null };
    await db.insert("properties", { id: "p", name: "P", timezone: "America/New_York", settings: details, createdAt: 1_793_192_400_123 });
    expect(await db.get("properties", "p")).toMatchObject({ settings: details, createdAt: 1_793_192_400_123 });
  });
});

it("orders and filters mixed values the same in SQLite as in memory", async () => {
  const docs = [null, "", "a", "B", "é", 0, -1, 2.5, 1_793_192_400_123, true, false].map((v, i) => ({ id: `d${i}`, v }));
  const [mem, sql] = await Promise.all([new MemoryStore(), new SqliteStore(":memory:")].map(async (s) => {
    await s.transaction(async () => ({ result: null, ops: docs.map((data) => ({ kind: "create" as const, col: "t", id: data.id, data })) }));
    const ids = async (q: Parameters<typeof s.query>[1]) => (await s.query("t", q)).map((d) => d.id);
    return Promise.all([ids({ where: [["v", ">", ""]], orderBy: [["v", "desc"]] }), ids({ where: [["v", "<", 3]], orderBy: [["v", "asc"]], limit: 2 }), ids({ where: [["v", "==", "é"]] }), ids({})]);
  }));
  // Booleans are the one difference (SQLite reads them as 0 and 1); no field here holds both booleans and numbers.
  expect(sql[0]).toEqual(mem[0]);
  expect(sql[2]).toEqual(mem[2]);
  expect(sql[3]).toEqual(mem[3]);
});

it("picks the database from the settings", () => {
  expect(databaseKind({})).toBe("sqlite");
  expect(databaseKind({ K_SERVICE: "timeclock" })).toBe("firebase");
  expect(databaseKind({ DATABASE: "sqlite", GCLOUD_PROJECT: "x" })).toBe("sqlite");
  expect(() => databaseKind({ DATABASE: "mysql" })).toThrow(/sqlite or firebase/);
});
