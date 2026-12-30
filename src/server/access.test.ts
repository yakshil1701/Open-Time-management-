import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { DB } from "./db/client.ts";
import { correctPunch, Forbidden, fromUrl, inFilter, insertPunch, listEmployees, listPunches, queryId, type Actor } from "./access.ts";
import { query } from "../lib/format.ts";
import { verifyChain } from "./chain.ts";
import { hashPassword, pinHmac, verifyPassword } from "./secrets.ts";
import { emptyDb, tamper } from "./test-db.ts";

let db: DB;
const day = { from: 0, to: Date.UTC(2100, 0) };

// Two organizations; Maria and Devon at A, Zoe at B.
const A = "prop-a", B = "prop-b";
const maria = "emp-maria", devon = "emp-devon", zoe = "emp-zoe";
const managerA: Actor = { kind: "user", userId: "user-a", propertyId: A, role: "manager" };
const managerB: Actor = { kind: "user", userId: "user-b", propertyId: B, role: "manager" };
const asMaria: Actor = { kind: "employee", employeeId: maria, propertyId: A };

const punch = async (employeeId: string, propertyId: string, at: number, type: "in" | "out" = "in") =>
  (await insertPunch(db, { id: randomUUID(), propertyId, employeeId, type, at, source: "kiosk" })).punch;

beforeEach(async () => {
  db = emptyDb();
  await db.transaction(async (tx) => {
    await tx.insert("properties", { id: A, name: "A", timezone: "America/New_York" });
    await tx.insert("properties", { id: B, name: "B", timezone: "America/Chicago" });
    await tx.insert("employees", { id: maria, propertyId: A, firstName: "Maria", lastName: "Lopez", pinHmac: pinHmac("1001") });
    await tx.insert("employees", { id: devon, propertyId: A, firstName: "Devon", lastName: "Price", pinHmac: pinHmac("1002") });
    await tx.insert("employees", { id: zoe, propertyId: B, firstName: "Zoe", lastName: "Hart", pinHmac: pinHmac("1001") }); // same PIN, other organization: allowed
    await tx.insert("users", { id: "user-a", propertyId: A, email: "a@test", name: "Manager A", role: "manager", passwordHash: "x" });
    await tx.insert("users", { id: "user-b", propertyId: B, email: "b@test", name: "Manager B", role: "manager", passwordHash: "x" });
  });
});

describe("filters on manager screens (location, person, worker type)", () => {
  const known = [{ id: "north" }, { id: "south" }, { id: "west" }];
  it("reads one value, repeated values or none from the address, keeping only known ids", () => {
    expect(fromUrl("south", known)).toEqual(["south"]); // an old one-value link
    expect(fromUrl(["west", "north", "north", "mars"], known)).toEqual(["north", "west"]); // list order, once each, unknown dropped
    expect(fromUrl(undefined, known)).toEqual([]);
    expect(fromUrl("", known)).toEqual([]);
    expect(query({ from: "2026-11-01", location: ["north", "south"], type: [], person: null })).toBe("from=2026-11-01&location=north&location=south");
  });
  it("queries by exactly one, filters the rest; nothing ticked is everyone", () => {
    expect([queryId(["north"]), queryId("north"), queryId(["north", "south"]), queryId([]), queryId(null)]).toEqual(["north", "north", null, null, null]);
    expect([inFilter([], "north"), inFilter(null, null), inFilter(["north", "south"], "south"), inFilter(["north"], "south"), inFilter(["north"], null)]).toEqual([true, true, true, false, false]);
  });
  it("lists several locations' people", async () => {
    await db.transaction(async (tx) => { await tx.update("employees", maria, { locationId: "north" }); await tx.update("employees", devon, { locationId: "south" }); });
    const ids = async (c: string | string[]) => (await listEmployees(db, managerA, c)).map((e) => e.id).sort();
    expect([await ids("north"), await ids(["south"]), await ids(["north", "south"]), await ids([])]).toEqual([[maria], [devon], [devon, maria], [devon, maria]]);
  });
});

describe("who can see what", () => {
  it("an employee sees only their own record and punches", async () => {
    await punch(maria, A, 1000);
    await punch(devon, A, 2000);
    expect((await listEmployees(db, asMaria)).map((e) => e.id)).toEqual([maria]);
    expect(await listPunches(db, asMaria, { employeeId: maria, ...day })).toHaveLength(1);
    await expect(listPunches(db, asMaria, { employeeId: devon, ...day })).rejects.toThrow(Forbidden);
  });

  it("a manager sees only their own property", async () => {
    await punch(zoe, B, 1000);
    expect((await listEmployees(db, managerA)).map((e) => e.id).sort()).toEqual([devon, maria]);
    expect(await listPunches(db, managerA, { employeeId: zoe, ...day })).toEqual([]);
    expect(await listPunches(db, managerB, { employeeId: zoe, ...day })).toHaveLength(1);
  });

  it("never returns PIN hashes", async () => {
    expect((await listEmployees(db, managerA))[0]).not.toHaveProperty("pinHmac");
  });

  it("kiosks can't list people or punches", async () => {
    const kiosk: Actor = { kind: "kiosk", deviceId: "d", propertyId: A };
    await expect(listEmployees(db, kiosk)).rejects.toThrow(Forbidden);
    await expect(listPunches(db, kiosk, { employeeId: maria, ...day })).rejects.toThrow(Forbidden);
  });
});

describe("punches are permanent", () => {
  it("refuses UPDATE and DELETE in the data layer, whoever asks", async () => {
    const p = await punch(maria, A, 1000);
    await expect(db.update("punches", p.id, { at: 5 })).rejects.toThrow(/append-only/);
    await expect(db.remove("punches", p.id)).rejects.toThrow(/append-only/);
    await expect(db.remove("employees", maria)).rejects.toThrow(/deactivate/);
    await expect(db.update("auditLog", "x", { action: "y" })).rejects.toThrow(/append-only/);
  });

  it("stores an offline punch synced twice only once", async () => {
    const id = randomUUID();
    const first = await insertPunch(db, { id, propertyId: A, employeeId: maria, type: "in", at: 1000, source: "kiosk", offline: true, deviceAt: 1000 });
    const again = await insertPunch(db, { id, propertyId: A, employeeId: maria, type: "in", at: 1000, source: "kiosk", offline: true, deviceAt: 1000 });
    expect(first.duplicate).toBe(false);
    expect(again.duplicate).toBe(true);
    expect(await db.find("punches")).toHaveLength(1);
  });

  it("stores a punch sent twice at the same moment only once", async () => {
    const id = randomUUID(), input = { id, propertyId: A, employeeId: maria, type: "in" as const, at: 1000, source: "kiosk" as const };
    const both = await Promise.all([insertPunch(db, input), insertPunch(db, input)]);
    expect(both.map((r) => r.duplicate).sort()).toEqual([false, true]);
    expect(await db.find("punches")).toHaveLength(1);
  });

  it("rejects manager or system punches without a reason", async () => {
    await expect(insertPunch(db, { id: randomUUID(), propertyId: A, employeeId: maria, type: "out", at: 1, source: "system" })).rejects.toThrow();
    await expect(insertPunch(db, { id: randomUUID(), propertyId: A, employeeId: maria, type: "out", at: 1, source: "manager", reason: "x" })).rejects.toThrow();
  });
});

describe("corrections", () => {
  it("adds a linked row, keeps the original, and logs it", async () => {
    const original = await punch(maria, A, 1000, "out");
    const fixed = await correctPunch(db, managerA, { punchId: original.id, at: 1800, reason: "Forgot to clock out" });
    expect(fixed).toMatchObject({ replacesId: original.id, at: 1800, source: "manager", editedBy: "user-a" });
    expect(await db.find("punches")).toHaveLength(2); // original still stored
    expect((await listPunches(db, managerA, { employeeId: maria, ...day })).map((p) => p.at)).toEqual([1800]);
    expect((await db.find("auditLog")).map((a) => a.action)).toEqual(["punch.correct"]);
  });

  it("a correction that moves a time out of the range still hides the original", async () => {
    const original = await punch(maria, A, 1000, "out");
    await correctPunch(db, managerA, { punchId: original.id, at: 9000, reason: "Wrong day" });
    expect(await listPunches(db, managerA, { employeeId: maria, from: 0, to: 5000 })).toEqual([]);
  });

  it("removing a punch hides it from effective punches", async () => {
    const original = await punch(maria, A, 1000);
    await correctPunch(db, managerA, { punchId: original.id, voided: true, reason: "Duplicate punch" });
    expect(await listPunches(db, managerA, { employeeId: maria, ...day })).toEqual([]);
  });

  it("requires a reason, refuses double corrections and other organizations", async () => {
    const original = await punch(maria, A, 1000);
    await expect(correctPunch(db, managerA, { punchId: original.id, at: 5, reason: "  " })).rejects.toThrow(/reason/);
    await expect(correctPunch(db, managerB, { punchId: original.id, at: 5, reason: "x" })).rejects.toThrow(Forbidden);
    await expect(correctPunch(db, asMaria, { punchId: original.id, at: 5, reason: "x" })).rejects.toThrow(Forbidden);
    await correctPunch(db, managerA, { punchId: original.id, at: 5, reason: "x" });
    await expect(correctPunch(db, managerA, { punchId: original.id, at: 6, reason: "y" })).rejects.toThrow(/already corrected/);
  });

  it("two corrections of the same punch at the same moment: only one is stored", async () => {
    const original = await punch(maria, A, 1000);
    const results = await Promise.allSettled([
      correctPunch(db, managerA, { punchId: original.id, at: 5, reason: "x" }),
      correctPunch(db, managerA, { punchId: original.id, at: 6, reason: "y" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await db.find("punches")).toHaveLength(2);
  });
});

describe("tamper evidence", () => {
  it("detects a punch edited directly in the database", async () => {
    await punch(maria, A, 1000);
    const victim = await punch(maria, A, 2000, "out");
    await punch(maria, A, 3000);
    expect(await verifyChain(db, "punches")).toEqual({ ok: true });

    await tamper(db, "punches", victim.id, { at: 2600 });
    expect(await verifyChain(db, "punches")).toEqual({ ok: false, brokenAt: victim.id });
  });

  it("detects a deleted punch", async () => {
    await punch(maria, A, 1000);
    const victim = await punch(maria, A, 2000);
    const next = await punch(maria, A, 3000);
    await tamper(db, "punches", victim.id, null);
    expect(await verifyChain(db, "punches")).toEqual({ ok: false, brokenAt: next.id });
  });

  it("detects the newest punch deleted", async () => {
    await punch(maria, A, 1000);
    const last = await punch(maria, A, 2000);
    await tamper(db, "punches", last.id, null);
    expect(await verifyChain(db, "punches")).toMatchObject({ ok: false });
  });
});

describe("the data layer keeps the old database's rules", () => {
  it("unique values: a PIN, an email, an employee ID once per organization", async () => {
    await expect(db.insert("employees", { id: "x", propertyId: A, firstName: "X", lastName: "Y", pinHmac: pinHmac("1001") })).rejects.toThrow(/UNIQUE.*pinHmac/);
    await db.update("employees", maria, { email: "m@test", payrollId: "7" });
    await expect(db.insert("employees", { id: "x", propertyId: A, firstName: "X", lastName: "Y", pinHmac: pinHmac("1009"), email: "m@test" })).rejects.toThrow(/UNIQUE.*email/);
    await expect(db.update("employees", devon, { payrollId: "7" })).rejects.toThrow(/UNIQUE.*payrollId/);
    await db.update("employees", maria, { payrollId: null }); // freed up
    await db.update("employees", devon, { payrollId: "7" });
    await expect(db.insert("users", { id: "u", propertyId: A, email: "a@test", name: "Dup", role: "manager", passwordHash: "x" })).rejects.toThrow(/UNIQUE.*email/);
  });

  it("allowed values", async () => {
    await expect(db.insert("users", { id: "u", propertyId: A, email: "c@test", name: "C", role: "admin" as "owner", passwordHash: "x" })).rejects.toThrow(/CHECK/);
    await expect(db.insert("sessions", { id: "s", expiresAt: 1 })).rejects.toThrow(/CHECK/);
    await expect(db.insert("scheduledShifts", { id: "s", propertyId: A, employeeId: maria, roleId: "r", startAt: 5, endAt: 5, updatedBy: "u", updatedAt: 1 })).rejects.toThrow(/CHECK/);
  });

  it("a failed transaction changes nothing", async () => {
    await expect(db.transaction(async (tx) => {
      await tx.update("employees", maria, { firstName: "Changed" });
      throw new Error("stop");
    })).rejects.toThrow("stop");
    expect((await db.get("employees", maria))!.firstName).toBe("Maria");
  });

  it("refuses a transaction started inside another (it wouldn't be part of it)", async () => {
    await expect(db.transaction(() => db.update("employees", maria, { firstName: "X" }))).rejects.toThrow(/inside another transaction/);
  });
});

describe("secrets", () => {
  it("hashes passwords and checks them", () => {
    const stored = hashPassword("correct horse");
    expect(verifyPassword("correct horse", stored)).toBe(true);
    expect(verifyPassword("wrong", stored)).toBe(false);
    expect(verifyPassword("x", "garbage")).toBe(false);
  });

  it("only accepts 4 to 6 digit PINs", () => {
    expect(() => pinHmac("123")).toThrow();
    expect(() => pinHmac("12a4")).toThrow();
    expect(pinHmac("123456")).toMatch(/^[0-9a-f]{64}$/);
  });
});
