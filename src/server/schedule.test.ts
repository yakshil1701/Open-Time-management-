import { beforeEach, describe, expect, it } from "vitest";
import { DateTime } from "luxon";
import type { DB } from "./db/client.ts";
import { Forbidden, type Actor } from "./access.ts";
import { deleteEmployee, Invalid, setJobs } from "./admin.ts";
import { copyWeek, deleteShift, saveShift, scheduleView, personPortal } from "./schedule.ts";
import { seededDb } from "./test-db.ts";

const TZ = "America/New_York";
const ms = (iso: string) => DateTime.fromISO(iso, { zone: TZ }).toMillis();
const NOW = ms("2026-11-11T08:00"); // a Wednesday; weeks run Sunday to Saturday
const P = "demo", MARIA = "emp-maria-lopez", ANA = "emp-ana-ruiz", LIB = "role-front-desk-agent", AIDE = "role-room-attendant";
const manager: Actor = { kind: "user", userId: "user-jordan-kim", propertyId: P, role: "manager" };
const maria: Actor = { kind: "employee", employeeId: MARIA, propertyId: P };
const ana: Actor = { kind: "employee", employeeId: ANA, propertyId: P };
const shift = { employeeId: MARIA, roleId: LIB, date: "2026-11-18", start: "09:00", end: "13:00" };

let db: DB;
beforeEach(async () => { db = await seededDb(); });
const all = async () => db.find("scheduledShifts", { orderBy: [["startAt", "asc"]] }); // in time order
const week = async (date: string) => await scheduleView(db, manager, { by: "week", date });
const row = async (date: string, id = MARIA) => (await week(date)).people.find((s) => s.id === id)!;

describe("planning", () => {
  it("saves a future shift, shows it on the week and logs it", async () => {
    await saveShift(db, manager, { ...shift, note: "Opening" }, NOW);
    expect(await row("2026-11-20")).toMatchObject({ minutes: 240, over: false, shifts: [{ date: "2026-11-18", start: "09:00", end: "13:00", job: "Front desk agent", note: "Opening", startAt: ms("2026-11-18T09:00") }] });
    expect(await week("2026-11-20")).toMatchObject({ start: "2026-11-15", end: "2026-11-21", previous: "2026-11-08", next: "2026-11-22" });
    expect((await db.find("auditLog", { eq: { action: "schedule.add" } }))).toHaveLength(1);
  });

  it("changes and deletes a shift", async () => {
    await saveShift(db, manager, shift, NOW);
    const { id } = (await all())[0];
    await saveShift(db, manager, { ...shift, id, end: "14:30" }, NOW + 1);
    expect(await all()).toEqual([expect.objectContaining({ id, endAt: ms("2026-11-18T14:30"), updatedAt: NOW + 1 })]);
    await expect((async () => saveShift(db, manager, { ...shift, id, employeeId: ANA, roleId: AIDE }, NOW))()).rejects.toThrow(/another person/);
    await deleteShift(db, manager, id);
    await deleteShift(db, manager, id); // twice is fine
    expect(await all()).toEqual([]);
    expect((await db.first("auditLog", { eq: { action: "schedule.delete" } }))!.details).toMatchObject({ employeeId: MARIA, locationId: "location-downtown" });
    await expect((async () => saveShift(db, manager, { ...shift, id }, NOW))()).rejects.toThrow(/deleted/);
  });

  it("repeats weekly at the same clock time, across the clock change", async () => {
    await saveShift(db, manager, { ...shift, date: "2026-10-28", repeat: "weekly", until: "2026-11-11" }, NOW); // clocks go back on Nov 1
    expect((await all()).map((s) => s.startAt)).toEqual(["2026-10-28T09:00", "2026-11-04T09:00", "2026-11-11T09:00"].map(ms));
  });

  it("an end before the start is the next morning", async () => {
    await saveShift(db, manager, { ...shift, start: "22:00", end: "02:00" }, NOW);
    expect((await all())[0]).toMatchObject({ startAt: ms("2026-11-18T22:00"), endAt: ms("2026-11-19T02:00") });
    expect((await row("2026-11-18")).shifts[0].date).toBe("2026-11-18"); // belongs to the day it starts
  });

  it("refuses overlaps, and saves nothing when one week of a repeat clashes", async () => {
    await saveShift(db, manager, { ...shift, date: "2026-11-25" }, NOW);
    await expect((async () => saveShift(db, manager, { ...shift, start: "12:00", end: "15:00", repeat: "weekly", until: "2026-11-25" }, NOW))()).rejects.toThrow(/Wed, Nov 25/);
    expect(await all()).toHaveLength(1);
    await saveShift(db, manager, { ...shift, date: "2026-11-25", start: "13:00", end: "15:00" }, NOW); // back to back is fine
    await saveShift(db, manager, { ...shift, employeeId: ANA, roleId: AIDE, date: "2026-11-25" }, NOW); // so is someone else
    expect(await all()).toHaveLength(3);
  });

  it.each([
    ["a job they don't have", { roleId: AIDE }, /doesn't have that job/],
    ["an unknown person", { employeeId: "nobody" }, /doesn't have that job/],
    ["a bad date", { date: "2026-02-30" }, /date/i],
    ["a missing time", { start: "" }, /start time/],
    ["the same start and end", { end: "09:00" }, /16 hours/],
    ["a typo of a day", { start: "17:00", end: "16:00" }, /16 hours/],
    ["a repeat with no end", { repeat: "weekly" }, /last date/],
    ["a repeat that ends before it starts", { repeat: "weekly", until: "2026-11-11" }, /ends before/],
    ["a repeat longer than a year", { repeat: "weekly", until: "2027-11-20" }, /up to a year/],
    ["an unknown repeat", { repeat: "daily" }, /Invalid option/],
    ["a skipped clock time", { date: "2027-03-14", start: "02:30", end: "06:00" }, /clocks skip/],
  ])("refuses %s", async (_, change, message) => {
    await expect((async () => saveShift(db, manager, { ...shift, ...change } as typeof shift, NOW))()).rejects.toThrow(message);
    expect(await all()).toEqual([]);
  });

  it("adds one shift each for several people, checked one by one, all or nothing", async () => {
    const PRIYA = "emp-priya-shah", both = { ...shift, employeeId: [MARIA, PRIYA] };
    await expect(saveShift(db, manager, both, NOW)).rejects.toThrow("Pick a location."); // not each one's own: picked for all
    await expect(saveShift(db, manager, { ...both, employeeId: [MARIA, ANA], locationId: "location-downtown" }, NOW)).rejects.toThrow("Ana Ruiz doesn't have that job.");
    await saveShift(db, manager, { ...shift, employeeId: PRIYA, date: "2026-11-25" }, NOW);
    await expect(saveShift(db, manager, { ...both, locationId: "location-downtown", repeat: "weekly", until: "2026-11-25" }, NOW))
      .rejects.toThrow("Priya Shah already has a shift at that time on Wed, Nov 25. Nothing was saved.");
    expect(await all()).toHaveLength(1); // Maria's two weeks weren't saved either
    expect(await saveShift(db, manager, { ...both, employeeId: [MARIA, PRIYA, MARIA], locationId: "location-riverside", online: true }, NOW)).toBe(2);
    expect((await all()).filter((x) => x.startAt === ms("2026-11-18T09:00")).map((x) => [x.employeeId, x.locationId, x.online]).sort())
      .toEqual([[MARIA, "location-riverside", true], [PRIYA, "location-riverside", true]]);
    expect(await db.find("auditLog", { eq: { action: "schedule.add" } })).toHaveLength(3);
    const { id } = (await all()).find((x) => x.employeeId === MARIA)!;
    await expect(saveShift(db, manager, { ...both, id, locationId: "location-downtown" }, NOW)).rejects.toThrow(/another person/); // editing stays one person
  });

  it("gives each of several people their own job, all or nothing", async () => {
    const mixed = { ...shift, roleId: "", employeeId: [MARIA, ANA], locationId: "location-downtown" };
    await expect(saveShift(db, manager, { ...mixed, roles: { [MARIA]: LIB, [ANA]: LIB } }, NOW)).rejects.toThrow("Ana Ruiz doesn't have that job.");
    await expect(saveShift(db, manager, { ...mixed, roles: { [MARIA]: LIB } }, NOW)).rejects.toThrow("Pick a job for Ana Ruiz.");
    expect(await all()).toEqual([]); // nothing saved, Maria's included
    expect(await saveShift(db, manager, { ...mixed, roles: { [MARIA]: "role-server", [ANA]: AIDE }, online: true }, NOW)).toBe(2);
    expect((await all()).map((x) => [x.employeeId, x.roleId, x.online]).sort()).toEqual([[ANA, AIDE, true], [MARIA, "role-server", true]]);
    expect((await db.find("auditLog", { eq: { action: "schedule.add" } })).map((a) => (a.details as { roleId: string }).roleId).sort()).toEqual([AIDE, "role-server"]);
  });

  it("keeps online shifts inside the automatic clock-out limit, and saves at most 200 shifts at once", async () => {
    const p = (await db.get("properties", "demo"))!;
    await db.update("properties", "demo", { settings: { ...(p.settings as object), autoClockOutMinutes: 8 * 60 } });
    await expect(saveShift(db, manager, { ...shift, start: "09:00", end: "17:01", online: true }, NOW)).rejects.toThrow("An online shift can be at most 8h 00m long");
    await saveShift(db, manager, { ...shift, start: "09:00", end: "17:00", online: true }, NOW); // exactly the limit
    const many = (await scheduleView(db, manager, { by: "week", date: "2026-11-18" })).choices.filter((c) => c.jobs.some((j) => j.id === LIB)).map((c) => c.id);
    expect(many.length).toBeGreaterThan(3);
    await expect(saveShift(db, manager, { ...shift, employeeId: many.slice(0, 4), locationId: "location-downtown", date: "2026-12-02", repeat: "weekly", until: "2027-12-01" }, NOW))
      .rejects.toThrow("That's 212 shifts at once; the most is 200.");
  });

  it("warns over the weekly limit but still saves", async () => {
    await saveShift(db, manager, { ...shift, start: "08:00", end: "20:00" }, NOW);
    expect((await row("2026-11-18")).over).toBe(false);
    await saveShift(db, manager, { ...shift, date: "2026-11-19", start: "08:00", end: "16:01" }, NOW);
    expect(await row("2026-11-18")).toMatchObject({ minutes: 1201, limit: 1200, over: true });
  });

  it("copies a week to the next and skips what doesn't fit", async () => {
    await saveShift(db, manager, shift, NOW);
    await saveShift(db, manager, { ...shift, date: "2026-11-19" }, NOW);
    await saveShift(db, manager, { ...shift, employeeId: ANA, roleId: AIDE }, NOW);
    await saveShift(db, manager, { ...shift, date: "2026-11-26", start: "10:00", end: "11:00" }, NOW); // clashes with the copy of Nov 19
    await setJobs(db, manager, ANA, [{ roleId: LIB, rateCents: 1500 }]); // Ana no longer has that job
    expect(await copyWeek(db, manager, "2026-11-18", NOW)).toEqual({ copied: 1, skipped: 2 });
    expect((await row("2026-11-25")).shifts.map((s) => s.date)).toEqual(["2026-11-25", "2026-11-26"]);
  });

  it("repeats every 2 weeks from the first date, across the clock change", async () => {
    const dates = async () => (await all()).map((s) => DateTime.fromMillis(s.startAt, { zone: TZ }).toISODate()).sort();
    expect(await saveShift(db, manager, { ...shift, date: "2027-02-26", repeat: "biweekly", until: "2027-03-31" }, NOW)).toBe(3);
    expect(await dates()).toEqual(["2027-02-26", "2027-03-12", "2027-03-26"]);
    expect((await db.find("auditLog", { eq: { action: "schedule.add" } })).sort((a, b) => a.seq - b.seq).at(-1)!.details).toMatchObject({ repeat: "biweekly" });
  });

  it("needs a location for a shift", async () => {
    await db.update("employees", MARIA, { locationId: null });
    await expect((async () => saveShift(db, manager, shift, NOW))()).rejects.toThrow("Pick a location.");
    expect(await all()).toEqual([]);
  });

  it("puts a shift at any location: the person's own by default", async () => {
    await saveShift(db, manager, shift, NOW); // Maria is at Downtown
    expect((await all())[0].locationId).toBe("location-downtown");
    expect(await saveShift(db, manager, { ...shift, locationId: "location-riverside", date: "2027-01-08", repeat: "biweekly", until: "2027-01-22" }, NOW)).toBe(2);
    expect((await all()).filter((s) => s.locationId === "location-riverside")).toHaveLength(2);
    await expect((async () => saveShift(db, manager, { ...shift, date: "2026-11-19", locationId: "location-mars" }, NOW))()).rejects.toThrow("Pick a location from the list.");

    // Riverside's schedule shows Maria (a Downtown person) for her Riverside shifts only; her hours count both locations.
    const riverside = async (date: string) => await scheduleView(db, manager, { by: "week", date, locationId: "location-riverside" });
    expect((await riverside("2026-11-18")).people.map((s) => s.name)).not.toContain("Maria Lopez");
    const jan = (await riverside("2027-01-08")).people.find((s) => s.id === MARIA)!;
    expect(jan.shifts.map((s) => [s.date, s.location])).toEqual([["2027-01-08", "Riverside"]]);
    await saveShift(db, manager, { ...shift, date: "2027-01-06" }, NOW); // a Downtown shift the same week
    expect((await riverside("2027-01-08")).people.find((s) => s.id === MARIA)).toMatchObject({ minutes: 480, shifts: [{ date: "2027-01-08" }] });
    expect((await riverside("2027-01-08")).choices.map((c) => c.name)).toContain("Maria Lopez"); // anyone can be added here

    // Moving a shift to the other location is logged; copying a week keeps each shift's location.
    const one = (await all()).find((s) => s.locationId === "location-downtown")!;
    await saveShift(db, manager, { ...shift, id: one.id, locationId: "location-riverside" }, NOW);
    expect((await db.first("auditLog", { eq: { action: "schedule.update" } }))!.details).toMatchObject({ locationId: "location-riverside", from: { locationId: "location-downtown" } });
    await copyWeek(db, manager, "2027-01-08", NOW);
    expect((await all()).filter((s) => DateTime.fromMillis(s.startAt, { zone: TZ }).toISODate() === "2027-01-15")[0].locationId).toBe("location-riverside");
  });

  it("shows a month as whole weeks, and filters by location and person", async () => {
    await saveShift(db, manager, { ...shift, date: "2026-11-30" }, NOW);
    await saveShift(db, manager, { ...shift, employeeId: "emp-samuel-okafor", roleId: "role-night-auditor", date: "2026-11-30" }, NOW);
    const nov = await scheduleView(db, manager, { by: "month", date: "2026-11-11" });
    expect([nov.start, nov.end, nov.days[0], nov.days.at(-1), nov.previous, nov.next]).toEqual(["2026-11-01", "2026-11-30", "2026-11-01", "2026-12-05", "2026-10-01", "2026-12-01"]);
    expect(nov.people.flatMap((s) => s.shifts)).toHaveLength(2);
    const downtown = await scheduleView(db, manager, { by: "month", date: "2026-11-11", locationId: "location-downtown" });
    expect(downtown.people.flatMap((s) => s.shifts).map((s) => s.employeeId)).toEqual([MARIA]);
    expect((await scheduleView(db, manager, { by: "week", date: "2026-11-30", personId: "emp-samuel-okafor" })).people.map((s) => s.name)).toEqual(["Samuel Okafor"]);
  });

  it("is for managers, and stays inside their organization", async () => {
    await saveShift(db, manager, shift, NOW);
    const other: Actor = { ...manager, propertyId: "elsewhere" };
    for (const who of [maria, { kind: "kiosk", deviceId: "x", propertyId: P } as Actor]) {
      await expect((async () => saveShift(db, who, shift, NOW))()).rejects.toThrow(Forbidden);
      await expect((async () => deleteShift(db, who, (await all())[0].id))()).rejects.toThrow(Forbidden);
      await expect((async () => scheduleView(db, who, { by: "week", date: "2026-11-18" }))()).rejects.toThrow(Forbidden);
      await expect((async () => copyWeek(db, who, "2026-11-18", NOW))()).rejects.toThrow(Forbidden);
    }
    await deleteShift(db, other, (await all())[0].id); // finds nothing of theirs to delete
    expect(await all()).toHaveLength(1);
  });

  it("deleting a person removes their upcoming shifts and keeps past ones", async () => {
    await saveShift(db, manager, { ...shift, date: "2026-11-10" }, NOW);
    await saveShift(db, manager, shift, NOW);
    await deleteEmployee(db, manager, MARIA, NOW);
    expect((await all()).map((s) => s.startAt)).toEqual([ms("2026-11-10T09:00")]);
    await expect((async () => saveShift(db, manager, shift, NOW))()).rejects.toThrow(Invalid);
  });
});

describe("the employee portal", () => {
  it("has a clock only for today's online shifts, overnight ones too", async () => {
    await saveShift(db, manager, { ...shift, date: "2026-11-10", start: "22:00", end: "02:00", online: true }, NOW);
    await saveShift(db, manager, { ...shift, date: "2026-11-11", start: "09:00", end: "10:00" }, NOW); // in person: kiosk only
    expect((await personPortal(db, maria, {}, ms("2026-11-11T01:00"))).online).toMatchObject([{ canIn: true, online: true, startAt: ms("2026-11-10T22:00") }]);
    expect((await personPortal(db, maria, {}, ms("2026-11-11T03:00"))).online).toEqual([]); // over, and they never clocked in
  });

  it("shows this week by default, and only the person's own shifts", async () => {
    await saveShift(db, manager, { ...shift, date: "2026-11-06" }, NOW); // last week
    await saveShift(db, manager, { ...shift, date: "2026-11-09" }, NOW);
    await saveShift(db, manager, shift, NOW + 5); // next week
    await saveShift(db, manager, { ...shift, employeeId: ANA, roleId: AIDE, date: "2026-11-12" }, NOW);
    const p = await personPortal(db, maria, {}, NOW);
    expect([p.by, p.start, p.end, p.current, p.planned]).toEqual(["week", "2026-11-08", "2026-11-14", true, 240]);
    expect(p.shifts.map((s) => [s.date, s.over])).toEqual([["2026-11-09", true]]);
    expect(p.nextShift).toMatchObject({ startAt: ms("2026-11-18T09:00"), job: "Front desk agent", location: "Downtown", date: "2026-11-18" });
    expect(p.shifts[0].location).toBe("Downtown");
    expect((await personPortal(db, ana, {}, NOW)).nextShift).toMatchObject({ startAt: ms("2026-11-12T09:00") });
    expect(JSON.stringify(p)).not.toMatch(/rate|1950|pin|Ana/i); // no pay, no one else
  });

  it("shows a whole month, and any week or month asked for", async () => {
    for (const date of ["2026-11-06", "2026-11-09", "2026-11-18", "2026-12-02"]) await saveShift(db, manager, { ...shift, date }, NOW);
    const month = await personPortal(db, maria, { by: "month" }, NOW);
    expect([month.start, month.end, month.previous, month.next]).toEqual(["2026-11-01", "2026-11-30", "2026-10-01", "2026-12-01"]);
    expect(month.shifts.map((s) => s.date)).toEqual(["2026-11-06", "2026-11-09", "2026-11-18"]);
    expect((await personPortal(db, maria, { by: "week", date: "2026-11-30" }, NOW)).shifts.map((s) => s.date)).toEqual(["2026-12-02"]);
    expect((await personPortal(db, maria, { by: "week", date: "nonsense" }, NOW)).start).toBe("2026-11-08");
  });

  it("follows every change, deletions included", async () => {
    expect(await personPortal(db, maria, {}, NOW)).toMatchObject({ nextShift: null, shifts: [], updatedAt: null });
    await saveShift(db, manager, shift, NOW + 5);
    expect((await personPortal(db, maria, {}, NOW)).updatedAt).toBe(NOW + 5);
    await deleteShift(db, manager, (await all())[0].id);
    expect((await personPortal(db, maria, {}, NOW)).nextShift).toBeNull();
    expect((await personPortal(db, maria, {}, NOW)).updatedAt).toBeGreaterThan(0);
    expect((await personPortal(db, ana, {}, NOW)).updatedAt).toBeNull(); // not Ana's change
  });

  it("totals the hours worked in the week or month, leaving out shifts that still need fixing", async () => {
    expect(await personPortal(db, maria, {}, ms("2026-11-07T12:00"))).toMatchObject({ limit: 1200, worked: { minutes: 41 * 60 + 35, waiting: 0 } });
    const devon: Actor = { kind: "employee", employeeId: "emp-devon-price", propertyId: P };
    expect((await personPortal(db, devon, { by: "week", date: "2026-11-05" }, NOW)).worked.waiting).toBe(1);
    const nov = (await personPortal(db, maria, { by: "month", date: "2026-11-01" }, NOW)).worked.minutes;
    const oct = (await personPortal(db, maria, { by: "month", date: "2026-10-01" }, NOW)).worked.minutes;
    expect(nov).toBeGreaterThan(41 * 60 + 35);
    expect(oct).toBeGreaterThan(0);
  });

  it("is only for people", async () => {
    await expect((async () => personPortal(db, manager, {}, NOW))()).rejects.toThrow(Forbidden);
    await expect((async () => personPortal(db, { ...maria, propertyId: "elsewhere" }, {}, NOW))()).rejects.toThrow();
  });
});
