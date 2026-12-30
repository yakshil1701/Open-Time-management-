import { beforeEach, describe, expect, it } from "vitest";
import type { DB } from "./db/client.ts";
import { Forbidden, insertPunch, SHARED_ADMIN, writeAudit, TEMPLATES, type Actor } from "./access.ts";
import { addDepartment, addUser, listEmployeesAdmin, listUsers, saveWorkerType, setAccess, setUserActive, updateSettings, getEmployee } from "./admin.ts";
import { emailLogin, sessionActor } from "./auth.ts";
import { scheduleView } from "./schedule.ts";
import { maySeePhoto } from "./timesheets.ts";
import { seededDb } from "./test-db.ts";
import { EMPLOYEE_TYPE } from "./seed.ts";

const P = "demo";
const owner: Actor = { kind: "user", userId: "user-alex-morgan", propertyId: P, role: "owner" };
const manager: Actor = { kind: "user", userId: "user-jordan-kim", propertyId: P, role: "manager" };
const none = { now: 0, schedule: 0, timesheets: 0, requests: 0, people: 0, departments: 0, kiosks: 0, settings: 0, staff: 0 };

let db: DB;
beforeEach(async () => { db = await seededDb(); });

describe("staff access", () => {
  it("accounts from before keep what they could do: owners everything, managers all but settings and staff", async () => {
    await expect(updateSettings(db, manager, { name: "x", timezone: "America/New_York", settings: {} })).rejects.toThrow(Forbidden);
    await expect(listUsers(db, manager)).rejects.toThrow(/Staff access/);
    expect(await addDepartment(db, manager, "Gym")).toBeTruthy();
    expect((await listUsers(db, owner)).find((u) => u.id === "user-jordan-kim")!.access).toEqual(TEMPLATES.Manager);
  });

  it("a level per section: Read sees, Edit changes; nobody grants more than they have or changes their own", async () => {
    const id = await addUser(db, owner, { name: "Viv", email: "viv@demo.test", access: { ...none, schedule: 1, staff: 2 }, workerTypes: null });
    const viv = (await sessionActor(db, (await emailLogin(db, "viv@demo.test"))!.token))!.actor;
    expect((await scheduleView(db, viv, { by: "week", date: "2026-11-18" })).people.length).toBeGreaterThan(0);
    await expect(addDepartment(db, viv, "Gym")).rejects.toThrow(/Departments and jobs/);
    await expect(addUser(db, viv, { name: "Z", email: "z@demo.test", access: { ...none, settings: 1 }, workerTypes: null })).rejects.toThrow(/more access to Settings than you have/);
    await expect(setAccess(db, viv, id, { access: none, workerTypes: null })).rejects.toThrow(/your own access/);
    await expect(setAccess(db, viv, "user-jordan-kim", { access: none, workerTypes: null })).rejects.toThrow(/more access to/); // he has more than Viv
    await setAccess(db, owner, id, { access: { ...none, schedule: 2 }, workerTypes: null });
    expect((await db.first("auditLog", { eq: { action: "user.access" } }))!.details).toMatchObject({ to: { access: { schedule: 2 } } });
  });

  it("scoped to worker types: lists, schedule and single people", async () => {
    const guard = await saveWorkerType(db, owner, null, { name: "Security guard", defaultWeeklyLimitMinutes: 40 * 60 });
    await addUser(db, owner, { name: "Lee", email: "lee@demo.test", access: TEMPLATES["Security lead"], workerTypes: [guard] });
    const lee = (await sessionActor(db, (await emailLogin(db, "lee@demo.test"))!.token))!.actor;
    expect(await listEmployeesAdmin(db, lee)).toEqual([]); // only people so far
    expect((await scheduleView(db, lee, { by: "week", date: "2026-11-18" })).people).toEqual([]);
    const someone = (await listEmployeesAdmin(db, owner)).find((e) => e.workerTypeId === EMPLOYEE_TYPE)!;
    await expect(getEmployee(db, lee, someone.id)).rejects.toThrow(Forbidden);
    await expect(addUser(db, lee, { name: "Q", email: "q@demo.test", access: none, workerTypes: null })).rejects.toThrow(/Staff access/);
  });

  it("photos open only for those who can see them on a page", async () => {
    const guard = await saveWorkerType(db, owner, null, { name: "Security guard", defaultWeeklyLimitMinutes: 40 * 60 });
    const NOW = Date.parse("2027-03-01T15:00:00Z"), HOUR = 3600_000, employeeId = "emp-samuel-okafor"; // an employee, off shift
    const punch = async (id: string, type: "in" | "out", at: number) => {
      const photo = `2027/03/${id}.jpg`;
      await insertPunch(db, { id, propertyId: P, employeeId, type, at, source: "kiosk", receivedAt: at, photo });
      return photo;
    };
    const user = (access: Partial<typeof none>, types?: string[]): Actor => ({ kind: "user", userId: "u", propertyId: P, role: "manager", access: { ...none, ...access }, types });
    const see = (a: Actor, photo: string) => maySeePhoto(db, a, photo, NOW);

    const clockIn = await punch("photo-in", "in", NOW - 3 * HOUR);
    expect(await see(manager, clockIn)).toBe(true);
    expect(await see(user({ timesheets: 1 }, [EMPLOYEE_TYPE]), clockIn)).toBe(true);
    expect(await see(user({ timesheets: 1, now: 1 }, [guard]), clockIn)).toBe(false); // not their worker type
    expect(await see(user({ schedule: 3, people: 3 }), clockIn)).toBe(false); // no Timesheets, no Who's working now
    expect(await see({ ...user({ timesheets: 3 }), propertyId: "other" } as Actor, clockIn)).toBe(false);
    expect(await see({ kind: "employee", employeeId, propertyId: P }, clockIn)).toBe(false);
    expect(await see(manager, "2027/02/photo-in.jpg")).toBe(false); // not that punch's photo

    // Who's working now shows the clock-in photo while they're on shift, and no longer.
    expect(await see(user({ now: 1 }), clockIn)).toBe(true);
    const clockOut = await punch("photo-out", "out", NOW - HOUR);
    for (const photo of [clockIn, clockOut]) expect(await see(user({ now: 1 }), photo)).toBe(false);
    expect(await see(user({ timesheets: 1 }), clockOut)).toBe(true);

    // A rejected offline punch has no known person, so no worker type.
    await writeAudit(db, { kind: "kiosk", deviceId: "k", propertyId: P }, "kiosk.offline_punch_rejected", "photo-rejected", {});
    expect(await see(user({ timesheets: 1 }), "2027/03/photo-rejected.jpg")).toBe(true);
    expect(await see(user({ timesheets: 1 }, [EMPLOYEE_TYPE]), "2027/03/photo-rejected.jpg")).toBe(false);
  });

  it("the shared admin account: made on first Google sign-in, full access, can't be changed, names who saves", async () => {
    const token = (await emailLogin(db, SHARED_ADMIN!))!.token;
    const desk = (await sessionActor(db, token))!.actor;
    await expect(addDepartment(db, desk, "Gym")).rejects.toThrow(/who is making this change/i);
    const named = (await sessionActor(db, token, Date.now(), "Pat Doe"))!.actor;
    await addDepartment(db, named, "Gym");
    expect((await db.first("auditLog", { eq: { action: "department.add" } }))!.onBehalfOf).toBe("Pat Doe");
    const deskId = (await db.first("users", { eq: { email: SHARED_ADMIN! } }))!.id;
    await expect(setUserActive(db, owner, deskId, false)).rejects.toThrow(/shared admin/);
    await expect(setAccess(db, owner, deskId, { access: none, workerTypes: null })).rejects.toThrow(/shared admin/);
  });
});
