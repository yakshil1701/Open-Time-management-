import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DB } from "./db/client.ts";
import { seededDb } from "./test-db.ts";
import { deviceForToken, identify, kioskPunch, kioskTypes, onlineShiftOf, portalClock, portalPunch, savePhoto, type Device } from "./kiosk.ts";
import { DEMO, EMPLOYEE_TYPE } from "./seed.ts";
import { correctPunch, Forbidden, insertPunch, type Actor } from "./access.ts";
import { whosWorking } from "./timesheets.ts";

process.env.PHOTOS_PATH = mkdtempSync(join(tmpdir(), "kiosk-photos-"));
const NOW = Date.parse("2026-11-10T13:00:00Z"); // 8 AM in the organization, the day after the seed data ends
const JAMES = "1003", MARIA = "1001";
const JPEG = "data:image/jpeg;base64," + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString("base64");

let db: DB, device: Device;
beforeEach(async () => {
  db = await seededDb();
  device = (await deviceForToken(db, DEMO.kioskToken, NOW))!;
});

const login = async (pin: string, now = NOW) => {
  const r = await identify(db, device, pin, now);
  if (!r.ok) throw new Error(r.error);
  return r;
};
const tap = async (pin: string, type: "in" | "out" | "break_start" | "break_end", extra = {}, now = NOW) =>
  await kioskPunch(db, device, { id: randomUUID(), type, ticket: (await login(pin, now)).ticket, offline: false, ...extra }, now);

describe("devices", () => {
  it("only accepts registered, unrevoked devices", async () => {
    expect(await deviceForToken(db, "not-a-real-token")).toBeNull();
    expect(await deviceForToken(db, undefined)).toBeNull();
    await db.update("kioskDevices", device.id, { revokedAt: NOW });
    expect(await deviceForToken(db, DEMO.kioskToken)).toBeNull();
  });
});

describe("PIN entry", () => {
  it("greets the employee and offers only valid next steps", async () => {
    const r = await login(JAMES);
    expect(r).toMatchObject({ employee: { firstName: "James" }, state: "out", actions: ["in"] });
    expect(r.roles).toEqual([{ id: "role-front-desk-agent", name: "Front desk agent" }]);
  });

  it("locks the kiosk for 2 minutes after 5 wrong PINs, even for a right PIN", async () => {
    for (let i = 4; i >= 1; i--) expect(await identify(db, device, "9999", NOW)).toMatchObject({ error: "wrong_pin", attemptsLeft: i });
    expect(await identify(db, device, "9999", NOW)).toMatchObject({ error: "locked" });
    expect(await identify(db, device, JAMES, NOW + 60_000)).toMatchObject({ error: "locked" });
    expect(await identify(db, device, JAMES, NOW + 121_000)).toMatchObject({ ok: true });
  });

  it("resets the wrong-PIN count after a right PIN", async () => {
    await identify(db, device, "9999", NOW);
    await login(JAMES);
    expect(await identify(db, device, "9999", NOW)).toMatchObject({ attemptsLeft: 4 });
  });

  it("rejects malformed PINs as wrong, without crashing", async () => {
    expect(await identify(db, device, "12", NOW)).toMatchObject({ error: "wrong_pin" });
  });

  it("shows a tile per worker type that's on, and a PIN only works under its own tile", async () => {
    await db.insert("workerTypes", { id: "type-guard", propertyId: device.propertyId, name: "Security guard", active: true, createdAt: NOW });
    await db.insert("workerTypes", { id: "type-old", propertyId: device.propertyId, name: "Contractor", active: false, createdAt: NOW });
    expect((await kioskTypes(db, device.propertyId)).map((t) => t.name)).toEqual(["Employee", "Security guard"]);
    expect(await identify(db, device, JAMES, NOW, EMPLOYEE_TYPE)).toMatchObject({ ok: true });
    expect(await identify(db, device, JAMES, NOW, "type-guard")).toMatchObject({ error: "wrong_pin", attemptsLeft: 4 }); // says nothing about whose PIN it is
  });
});

describe("punching", () => {
  it("clocks in with the server's time, then offers only clock out", async () => {
    const r = await tap(JAMES, "in", { photo: JPEG }, NOW);
    expect(r).toMatchObject({ ok: true, type: "in", at: NOW, employee: { firstName: "James" }, roleName: "Front desk agent" });
    expect(await login(JAMES, NOW + 60_000)).toMatchObject({ state: "in", since: NOW, actions: ["out"] });
    const saved = (await db.first("punches", { eq: { at: NOW } }))!;
    expect(saved).toMatchObject({ offline: false, deviceId: device.id, roleId: "role-front-desk-agent" });
    expect(existsSync(join(process.env.PHOTOS_PATH!, saved.photo!))).toBe(true);
  });

  it("blocks clocking in twice", async () => {
    await tap(JAMES, "in");
    expect(await tap(JAMES, "in", {}, NOW + 60_000)).toMatchObject({ ok: false, error: "not_allowed", state: "in" });
  });

  it("has no Break button, but someone on a break from before can end it", async () => {
    await tap(JAMES, "in");
    expect(await tap(JAMES, "break_start", {}, NOW + 3600_000)).toMatchObject({ ok: false, error: "not_allowed" });
    const james = (await db.first("punches", { eq: { at: NOW } }))!.employeeId;
    await insertPunch(db, { id: randomUUID(), propertyId: device.propertyId, employeeId: james, type: "break_start", at: NOW + 3600_000, source: "kiosk" });
    expect(await login(JAMES, NOW + 3601_000)).toMatchObject({ state: "break", actions: ["break_end"] });
    expect(await tap(JAMES, "out", {}, NOW + 3602_000)).toMatchObject({ error: "not_allowed" });
    await tap(JAMES, "break_end", {}, NOW + 5400_000);
    expect(await tap(JAMES, "out", {}, NOW + 9 * 3600_000)).toMatchObject({ ok: true, type: "out" });
    expect(await login(JAMES, NOW + 9 * 3600_000 + 1000)).toMatchObject({ state: "out" });
  });

  it("makes people with two jobs pick one when clocking in", async () => {
    expect(await tap(MARIA, "in")).toMatchObject({ ok: false, error: "pick_role" });
    expect(await tap(MARIA, "in", { roleId: "role-server" })).toMatchObject({ ok: true, roleName: "Server" });
  });

  it("ignores a resent punch", async () => {
    const id = randomUUID(), ticket = (await login(JAMES)).ticket;
    await kioskPunch(db, device, { id, type: "in", ticket, offline: false }, NOW);
    expect(await kioskPunch(db, device, { id, type: "in", ticket, offline: false }, NOW + 5000)).toMatchObject({ ok: true, duplicate: true });
    expect((await db.find("punches", { eq: { id: id } }))).toHaveLength(1);
  });

  it("refuses an expired or forged ticket", async () => {
    const { ticket } = await login(JAMES);
    expect(await kioskPunch(db, device, { id: randomUUID(), type: "in", ticket, offline: false }, NOW + 6 * 60_000)).toMatchObject({ error: "expired" }); // tickets last 5 minutes
    const forged = ticket.replace("emp-james-carter", "emp-maria-lopez");
    expect(await kioskPunch(db, device, { id: randomUUID(), type: "in", ticket: forged, offline: false }, NOW)).toMatchObject({ error: "expired" });
  });
});

describe("offline punches", () => {
  it("stores them at the kiosk's time, flagged offline", async () => {
    const deviceAt = NOW - 20 * 60_000;
    const r = await kioskPunch(db, device, { id: randomUUID(), type: "in", pin: JAMES, offline: true, deviceAt }, NOW);
    expect(r).toMatchObject({ ok: true, at: deviceAt, employee: { firstName: "James" } });
    expect((await db.first("punches", { eq: { at: deviceAt } }))).toMatchObject({ offline: true, deviceAt, receivedAt: NOW });
  });

  it("never trusts a kiosk clock that runs ahead", async () => {
    const r = await kioskPunch(db, device, { id: randomUUID(), type: "in", pin: JAMES, offline: true, deviceAt: NOW + 3600_000 }, NOW);
    expect(r).toMatchObject({ at: NOW });
  });

  it("logs a wrong offline PIN for the manager instead of dropping it", async () => {
    const id = randomUUID();
    expect(await kioskPunch(db, device, { id, type: "in", pin: "9999", offline: true, deviceAt: NOW, photo: JPEG }, NOW)).toMatchObject({ error: "rejected" });
    expect((await db.first("auditLog", { eq: { entityId: id } }))).toMatchObject({ action: "kiosk.offline_punch_rejected" });
  });
});

describe("photos", () => {
  it("only saves real JPEGs", async () => {
    expect(await savePhoto(randomUUID(), "data:image/png;base64,AAAA", NOW)).toBeNull();
    expect(await savePhoto(randomUUID(), "data:image/jpeg;base64,AAAA", NOW)).toBeNull();
    expect(await savePhoto(randomUUID(), JPEG, NOW)).toMatch(/^2026\/11\/.+\.jpg$/);
  });
});

describe("online shifts on the employee portal", () => {
  const P = "demo", JAMES_ID = "emp-james-carter", LIB = "role-front-desk-agent", MIN = 60_000;
  const james: Actor = { kind: "employee", employeeId: JAMES_ID, propertyId: P };
  const START = NOW + 60 * MIN, END = START + 4 * 60 * MIN; // 9 AM to 1 PM
  const shift = async (id: string, change: object = {}) => db.insert("scheduledShifts", {
    id, propertyId: P, employeeId: JAMES_ID, roleId: LIB, startAt: START, endAt: END, online: true, updatedBy: "user-jordan-kim", updatedAt: NOW, ...change });
  const punch = (type: "in" | "out", shiftId: string, now: number, who: Actor = james, photo: string | null = null) => portalPunch(db, who, { type, shiftId, photo }, now);
  beforeEach(async () => { await shift("online-1"); });

  it("opens Clock in at the start, and closes it at the end", async () => {
    expect(await punch("in", "online-1", START - 1000)).toMatchObject({ ok: false, error: "closed" }); // 1 s before
    expect(await punch("in", "online-1", END)).toMatchObject({ ok: false, error: "closed" });
    expect(await punch("in", "online-1", START, james, JPEG)).toMatchObject({ ok: true, type: "in", at: START });
    const saved = (await db.get("punches", "portal-in-online-1"))!;
    expect(saved).toMatchObject({ source: "portal", roleId: LIB, employeeId: JAMES_ID, reason: null, deviceId: null });
    expect(existsSync(join(process.env.PHOTOS_PATH!, saved.photo!))).toBe(true);
  });

  it("keeps the photo of a portal clock-in and of its clock-out", async () => {
    await punch("in", "online-1", START, james, JPEG);
    await punch("out", "online-1", END - MIN, james, JPEG);
    for (const id of ["portal-in-online-1", "portal-out-online-1"]) {
      const p = (await db.get("punches", id))!;
      expect(p.photo).toMatch(new RegExp(`/${id}\\.jpg$`));
      expect(existsSync(join(process.env.PHOTOS_PATH!, p.photo!))).toBe(true);
    }
  });

  it("clocks out once, and the kiosk sees the same state", async () => {
    await punch("in", "online-1", START);
    expect(await login(JAMES, START + MIN)).toMatchObject({ state: "in", actions: ["out"] });
    expect(await punch("out", "online-1", END - MIN)).toMatchObject({ ok: true, type: "out", at: END - MIN });
    expect(await punch("out", "online-1", END + MIN)).toMatchObject({ ok: true, duplicate: true });
    expect(await db.find("punches", { eq: { employeeId: JAMES_ID, source: "portal" } })).toHaveLength(2);
  });

  it("a clock-out after the scheduled end is the marked one at the end: online pay never runs past it", async () => {
    await punch("in", "online-1", START);
    expect(await punch("out", "online-1", END + 30 * MIN)).toMatchObject({ ok: true, type: "out", at: END });
    expect(await db.get("punches", "auto-out-portal-in-online-1")).toMatchObject({ source: "system", onlineEnd: true, at: END });
    expect(await punch("out", "online-1", END + 31 * MIN)).toMatchObject({ ok: true, duplicate: true, at: END });
  });

  it("clocks out after a manager corrected the clock-in, or deleted the shift", async () => {
    const manager: Actor = { kind: "user", userId: "user-jordan-kim", propertyId: P, role: "manager" };
    await punch("in", "online-1", START);
    await correctPunch(db, manager, { punchId: "portal-in-online-1", at: START - MIN, reason: "Started early" });
    await db.remove("scheduledShifts", "online-1");
    expect(await portalClock(db, james, [], "2026-11-10", "America/New_York", START + MIN)).toMatchObject([{ canOut: true, shift: { id: "online-1" } }]);
    expect(await punch("out", "online-1", START + 60 * MIN)).toMatchObject({ ok: true, type: "out", at: START + 60 * MIN });
    expect(await login(JAMES, START + 61 * MIN)).toMatchObject({ state: "out" });
  });

  it("keeps the online rules after a manager moves the clock-in to before the start", async () => {
    await punch("in", "online-1", START);
    await correctPunch(db, { kind: "user", userId: "user-jordan-kim", propertyId: P, role: "manager" }, { punchId: "portal-in-online-1", at: START - MIN, reason: "Started a minute early" });
    const corrected = (await db.first("punches", { eq: { replacesId: "portal-in-online-1" } }))!;
    expect(await onlineShiftOf(db, JAMES_ID, corrected.id)).toMatchObject({ id: "online-1" });
    expect(await punch("out", "online-1", END + 30 * MIN)).toMatchObject({ ok: true, type: "out", at: END }); // still capped at the end
  });

  it("never reports a removed clock-in as done", async () => {
    await punch("in", "online-1", START);
    await correctPunch(db, { kind: "user", userId: "user-jordan-kim", propertyId: P, role: "manager" }, { punchId: "portal-in-online-1", voided: true, reason: "Wrong day" });
    expect(await punch("in", "online-1", START + MIN)).toMatchObject({ ok: false, error: "changed" });
  });

  it("shows online clock-ins on Who's working now, rounding or not", async () => {
    const p = (await db.get("properties", P))!;
    await db.update("properties", P, { settings: { ...(p.settings as object), roundingMinutes: 15 } });
    await punch("in", "online-1", START + 4 * MIN, james, JPEG); // rounds to the start
    expect(await whosWorking(db, { kind: "user", userId: "user-jordan-kim", propertyId: P, role: "manager" }, null, START + 5 * MIN))
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: JAMES_ID, online: true, photo: expect.stringMatching(/\.jpg$/) })]));
  });

  it("stores a double tap once, and never clocks in twice", async () => {
    await shift("online-2", { startAt: END + 60 * MIN, endAt: END + 120 * MIN });
    await punch("in", "online-1", START);
    expect(await punch("in", "online-1", START + 1000)).toMatchObject({ ok: true, duplicate: true });
    expect(await punch("in", "online-2", END + 60 * MIN)).toMatchObject({ ok: false, error: "not_allowed" }); // still in from the first
    expect(await db.find("punches", { eq: { employeeId: JAMES_ID, source: "portal" } })).toHaveLength(1);
  });

  it("refuses in-person shifts, other people's shifts, and staff or kiosks", async () => {
    await shift("in-person", { online: false, startAt: END + 60 * MIN, endAt: END + 120 * MIN });
    expect(await punch("in", "in-person", END + 60 * MIN)).toMatchObject({ ok: false, error: "not_online" });
    const { online: _, ...old } = (await db.get("scheduledShifts", "online-1"))!; // saved before online shifts existed
    await db.insert("scheduledShifts", { ...old, id: "old", startAt: END + 180 * MIN, endAt: END + 240 * MIN });
    expect(await punch("in", "old", END + 180 * MIN)).toMatchObject({ ok: false, error: "not_online" });
    const maria: Actor = { kind: "employee", employeeId: "emp-maria-lopez", propertyId: P };
    expect(await punch("in", "online-1", START, maria)).toMatchObject({ ok: false, error: "not_found" });
    await expect(punch("in", "online-1", START, { kind: "user", userId: "user-jordan-kim", propertyId: P, role: "manager" })).rejects.toThrow(Forbidden);
    await expect(punch("in", "online-1", START, { kind: "kiosk", deviceId: device.id, propertyId: P })).rejects.toThrow(Forbidden);
    expect(await db.find("punches", { eq: { employeeId: JAMES_ID, source: "portal" } })).toEqual([]);
  });

  it("only clocks out a clock-in made on the portal for that shift", async () => {
    await tap(JAMES, "in", {}, START); // at the kiosk
    expect(await punch("out", "online-1", START + MIN)).toMatchObject({ ok: false, error: "not_allowed" });
    expect(await punch("in", "online-1", START + MIN)).toMatchObject({ ok: false, error: "not_allowed" });
  });

  it("tells the portal what each of today's online shifts allows", async () => {
    const today = "2026-11-10", tz = "America/New_York", rows = [(await db.get("scheduledShifts", "online-1"))!];
    expect(await portalClock(db, james, rows, today, tz, START - MIN)).toMatchObject([{ canIn: false, canOut: false, early: true }]);
    expect(await portalClock(db, james, rows, today, tz, START)).toMatchObject([{ canIn: true, canOut: false }]);
    expect(await portalClock(db, james, [{ ...rows[0], online: false }], today, tz, START)).toEqual([]); // in person: no clock on the portal
    await punch("in", "online-1", START);
    expect(await portalClock(db, james, rows, today, tz, END + 60 * MIN)).toMatchObject([{ canIn: false, canOut: true, inAt: START, ended: true }]);
  });
});
