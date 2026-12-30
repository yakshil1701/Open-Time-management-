import { beforeEach, describe, expect, it } from "vitest";
import { DateTime } from "luxon";
import type { DB } from "./db/client.ts";
import { seededDb } from "./test-db.ts";
import { addPunch, correctPunch, Forbidden, insertPunch, type Actor } from "./access.ts";
import { rangeView } from "./timesheets.ts";
import { login, logout, sessionActor } from "./auth.ts";
import { DEMO } from "./seed.ts";

const TZ = "America/New_York";
const ms = (iso: string) => DateTime.fromISO(iso, { zone: TZ }).toMillis();
const NOW = ms("2026-11-11T08:00");
const P = "demo";
const manager: Actor = { kind: "user", userId: "user-jordan-kim", propertyId: P, role: "manager" };

let db: DB;
beforeEach(async () => { db = await seededDb(); });

describe("timesheets between two dates", () => {
  it("lists shifts to review for two weeks, the ones that pay nothing first", async () => {
    const week1 = await rangeView(db, manager, { from: "2026-10-25", to: "2026-10-31" }, NOW), week2 = await rangeView(db, manager, { from: "2026-11-01", to: "2026-11-07" }, NOW);
    expect(week1.range).toEqual({ start: "2026-10-25", end: "2026-10-31" });
    expect(week2.rows).toHaveLength(15);
    expect(week1.mustFix + week2.mustFix).toBe(2);
    expect(week2.review.map((r) => `${r.name.split(" ")[0]} ${r.shift.flags.join(",")}`).slice(0, 2).sort())
      .toEqual(["Devon missing_out", "Samuel auto_clock_out"]);
    expect(week1.review.length + week2.review.length).toBe(4); // + long shift, offline. No meal-break flags any more.
  });

  it("a month counts its overtime by whole weeks, and a day shows just that day", async () => {
    const month = await rangeView(db, manager, { from: "2026-11-01", to: "2026-11-30" }, NOW);
    expect(month.range).toEqual({ start: "2026-11-01", end: "2026-11-30" });
    const maria = month.rows.find((r) => r.employee.firstName === "Maria")!;
    expect(maria.sheet.totals.overtime).toBeGreaterThan(0); // 41h 35m in the week of Nov 1
    const day = await rangeView(db, manager, { from: "2026-11-04", to: "2026-11-04", personId: "emp-maria-lopez" }, NOW);
    expect(day.rows.map((r) => r.employee.firstName)).toEqual(["Maria"]);
    expect(day.rows[0].sheet.shifts.map((s) => s.workday)).toEqual(["2026-11-04"]);
  });

  it("reads any two dates: this week by default, the wrong way round is swapped, at most a year", async () => {
    const range = async (from: unknown, to: unknown) => (await rangeView(db, manager, { from, to }, NOW)).range;
    expect(await range(undefined, "nonsense")).toEqual({ start: "2026-11-08", end: "2026-11-14" }); // the week of Nov 11
    expect(await range("2026-11-09", "2026-11-03")).toEqual({ start: "2026-11-03", end: "2026-11-09" });
    expect(await range("2026-01-01", "2030-01-01")).toEqual({ start: "2026-01-01", end: "2027-01-01" }); // 366 days
    const odd = await rangeView(db, manager, { from: "2026-10-30", to: "2026-11-02", personId: "emp-tom-becker" }, NOW);
    expect(odd.rows[0].sheet.shifts.map((s) => s.workday)).toEqual(["2026-10-30", "2026-11-02"]); // Fri and Mon across two weeks, nothing outside the dates
  });

  it("filters by location", async () => {
    const downtown = await rangeView(db, manager, { from: "2026-11-01", to: "2026-11-07", locationId: "location-downtown" }, NOW);
    const riverside = await rangeView(db, manager, { from: "2026-11-01", to: "2026-11-07", locationId: "location-riverside" }, NOW);
    expect(downtown.rows).toHaveLength(8);
    expect(riverside.rows).toHaveLength(7);
    expect(new Set(downtown.rows.map((r) => r.location))).toEqual(new Set(["Downtown"]));
  });

  it("keeps corrected originals in the history", async () => {
    const maria = (await rangeView(db, manager, { from: "2026-11-01", to: "2026-11-07" }, NOW)).rows.find((r) => r.employee.firstName === "Maria")!;
    const fix = maria.history.find((p) => p.source === "manager")!;
    expect(maria.history.find((p) => p.id === fix.replacesId)).toMatchObject({ at: ms("2026-11-04T15:01") });
  });
});

describe("corrections, with no approval or locking", () => {
  it("corrects and adds punches on any date, always with a reason in the log", async () => {
    const any = (await db.first("punches", { eq: { employeeId: "emp-james-carter" } }))!;
    await correctPunch(db, manager, { punchId: any.id, at: any.at + 60_000, reason: "Clock was a minute off" });
    await addPunch(db, manager, { employeeId: "emp-devon-price", type: "out", at: ms("2026-11-07T15:30"), reason: "Left at 3:30, confirmed with Devon" });
    expect((await rangeView(db, manager, { from: "2026-11-01", to: "2026-11-07" }, NOW)).mustFix).toBe(1); // Samuel's automatic clock-out is left
    expect((await db.first("auditLog", { eq: { action: "punch.add" } }))!.details).toMatchObject({ reason: "Left at 3:30, confirmed with Devon" });
  });

  it("an added punch joins the shift it belongs to, or says why it can't", async () => {
    const employeeId = "emp-ana-ruiz", at = (t: string) => ms(`2026-12-${t}`);
    const punch = (type: "in" | "out", t: string, source: "kiosk" | "system" = "kiosk") =>
      insertPunch(db, { id: `t-${t}`, propertyId: P, employeeId, type, at: at(t), source, reason: source === "system" ? "Closed automatically" : null });
    const add = (type: "in" | "out", t: string) => addPunch(db, manager, { employeeId, type, at: at(t), reason: "Told me" });
    const shifts = async () => (await rangeView(db, manager, { from: "2026-12-06", to: "2026-12-12", personId: employeeId }, at("12T12:00"))).rows[0].sheet.shifts
      .map((s) => [s.workday, s.punches.map((p) => p.type).join(), s.paidMinutes, s.flags.join()]);

    // The real clock-out takes the place of the automatic one, before or after it.
    await punch("in", "07T09:00"); await punch("out", "08T01:00", "system");
    await add("out", "07T17:00");
    expect(await shifts()).toEqual([["2026-12-07", "in,out", 480, "edited"]]);
    // Forgot to clock in: the clock-in goes in front.
    await punch("out", "08T17:00");
    await add("in", "08T09:00");
    // Overnight.
    await punch("in", "09T18:00");
    await add("out", "10T01:00");
    const three = [["2026-12-07", "in,out", 480, "edited"], ["2026-12-08", "in,out", 480, "edited"], ["2026-12-09", "in,out", 420, "edited"]];
    expect(await shifts()).toEqual(three);
    // Nothing stands alone or splits a complete shift.
    await expect(add("out", "06T17:00")).rejects.toThrow("There's no clock-in in the 24 hours before Dec 6, 5:00 PM.");
    await expect(add("out", "12T09:00")).rejects.toThrow(/no clock-in in the 24 hours/);
    await expect(add("out", "08T16:00")).rejects.toThrow("They already clocked out at 5:00 PM.");
    await expect(add("in", "08T12:00")).rejects.toThrow("They were already clocked in then, 9:00 AM to 5:00 PM.");
    expect(await shifts()).toEqual(three);
    // A whole forgotten shift: clock-in, then clock-out.
    await add("in", "11T09:00"); await add("out", "11T10:00");
    expect((await shifts()).at(-1)).toEqual(["2026-12-11", "in,out", 60, "edited"]);
  });

  it("a clock-in or clock-out added to a shift always joins that shift, or nothing is saved", async () => {
    // A real time card: a clock-out at 9:21 PM with no clock-in, after other shifts that day.
    const employeeId = "emp-ana-ruiz", at = (t: string) => ms(`2026-12-08T${t}`);
    for (const [type, t] of [["in", "16:01"], ["out", "16:02"], ["in", "19:19"], ["out", "21:20"], ["out", "21:51"]] as const)
      await insertPunch(db, { id: `t-${t}`, propertyId: P, employeeId, type, at: at(t), source: "kiosk" });
    const add = (type: "in" | "out", t: string, joins: string) => addPunch(db, manager, { employeeId, type, at: at(t), joins, reason: "Told me" });
    const shifts = async () => (await rangeView(db, manager, { from: "2026-12-08", to: "2026-12-08", personId: employeeId }, ms("2026-12-12T12:00"))).rows[0].sheet.shifts
      .map((s) => s.punches.map((p) => `${p.type} ${DateTime.fromMillis(p.at, { zone: TZ }).toFormat("HH:mm")}`).join(", "));
    const before = await shifts();
    expect(before).toEqual(["in 16:01, out 16:02", "in 19:19, out 21:20", "out 21:51"]);
    // 8:28 AM meant for the 9:51 PM clock-out used to become a shift of its own.
    await expect(add("in", "08:28", "t-21:51")).rejects.toThrow("That clock-in can't go with the clock-out at Dec 8, 9:51 PM: there's another punch in between, at Dec 8, 9:20 PM. Pick a time after that one, or use Fix to remove the punch that's wrong.");
    await expect(add("in", "20:00", "t-21:51")).rejects.toThrow(/another punch in between/);
    await expect(add("in", "21:20", "t-21:51")).rejects.toThrow(/another punch in between/); // the same minute: which came first can't be told
    expect(await shifts()).toEqual(before);
    await add("in", "21:30", "t-21:51");
    expect(await shifts()).toEqual(["in 16:01, out 16:02", "in 19:19, out 21:20", "in 21:30, out 21:51"]);
    await expect(add("in", "21:35", "t-21:51")).rejects.toThrow(/already has its clock-in/);

    // The other way round: a clock-out goes with the clock-in it was added to, never a later one.
    for (const t of ["08:28", "08:40"]) await insertPunch(db, { id: `t-${t}`, propertyId: P, employeeId, type: "in", at: at(t), source: "kiosk" });
    await expect(add("out", "12:00", "t-08:28")).rejects.toThrow("That clock-out can't go with the clock-in at Dec 8, 8:28 AM: there's another punch in between, at Dec 8, 8:40 AM. Pick a time before that one,");
    await add("out", "08:35", "t-08:28"); await add("out", "12:00", "t-08:40");
    expect((await shifts()).slice(0, 2)).toEqual(["in 08:28, out 08:35", "in 08:40, out 12:00"]);
  });

  it("one shift ending the minute the next begins stays two shifts, however they're stored", async () => {
    const employeeId = "emp-ana-ruiz";
    for (const [id, type, t] of [["a", "in", "09:00"], ["b", "in", "12:00"], ["c", "out", "12:00"], ["d", "out", "15:00"]] as const)
      await insertPunch(db, { id, propertyId: P, employeeId, type, at: ms(`2026-12-08T${t}`), source: "kiosk" });
    const s = (await rangeView(db, manager, { from: "2026-12-08", to: "2026-12-08", personId: employeeId }, ms("2026-12-12T12:00"))).rows[0].sheet.shifts;
    expect(s.map((x) => [x.punches.map((p) => p.id).join(), x.paidMinutes])).toEqual([["a,c", 180], ["b,d", 180]]);
  });

  it("fixing a time never pulls a shift apart, its own or another", async () => {
    const employeeId = "emp-ana-ruiz", at = (t: string) => ms(`2026-12-08T${t}`);
    for (const [type, t] of [["in", "09:00"], ["out", "12:00"], ["in", "13:00"], ["out", "17:00"], ["out", "19:00"]] as const)
      await insertPunch(db, { id: `t-${t}`, propertyId: P, employeeId, type, at: at(t), source: "kiosk" });
    const fix = (id: string, t: string) => correctPunch(db, manager, { punchId: `t-${id}`, at: at(t), reason: "Told me" });
    await expect(fix("12:00", "14:00")).rejects.toThrow(/pull apart the shift from Dec 8, 9:00 AM to Dec 8, 12:00 PM/); // past the next clock-in
    await expect(fix("09:00", "12:30")).rejects.toThrow(/pull apart the shift from Dec 8, 9:00 AM/); // after its own clock-out
    await expect(fix("19:00", "15:00")).rejects.toThrow(/pull apart the shift from Dec 8, 1:00 PM/); // into someone's complete shift
    await fix("12:00", "12:30"); await fix("09:00", "08:00");
    const s = (await rangeView(db, manager, { from: "2026-12-08", to: "2026-12-08", personId: employeeId }, ms("2026-12-12T12:00"))).rows[0].sheet.shifts;
    expect(s.map((x) => x.paidMinutes)).toEqual([270, 240, 0]);
  });

  it("an automatic clock-out left beside a real one (added before that was fixed) counts for nothing", async () => {
    for (const [type, t, source] of [["in", "07T09:00", "kiosk"], ["out", "07T17:00", "manager"], ["out", "08T01:00", "system"]] as const)
      await insertPunch(db, { id: `t-${t}`, propertyId: P, employeeId: "emp-ana-ruiz", type, at: ms(`2026-12-${t}`), source, reason: "x", editedBy: source === "manager" ? "user-jordan-kim" : null });
    const v = await rangeView(db, manager, { from: "2026-12-06", to: "2026-12-12", personId: "emp-ana-ruiz" }, ms("2026-12-12T12:00"));
    expect(v.rows[0].sheet.shifts.map((s) => [s.workday, s.paidMinutes])).toEqual([["2026-12-07", 480]]);
    expect(v.mustFix).toBe(0);
  });

  it("adding a punch needs a manager, a reason, and an employee from their organization", async () => {
    const kiosk: Actor = { kind: "kiosk", deviceId: "kiosk-staff-entrance", propertyId: P };
    await expect((async () => addPunch(db, kiosk, { employeeId: "emp-ana-ruiz", type: "in", at: NOW, reason: "x" }))()).rejects.toThrow(Forbidden);
    await expect((async () => addPunch(db, manager, { employeeId: "emp-ana-ruiz", type: "in", at: NOW, reason: " " }))()).rejects.toThrow(/reason/);
    await expect((async () => addPunch(db, { ...manager, propertyId: "elsewhere" }, { employeeId: "emp-ana-ruiz", type: "in", at: NOW, reason: "x" }))()).rejects.toThrow();
  });
});

describe("manager sign-in", () => {
  it("signs in, recognizes the session, and signs out", async () => {
    const r = await login(db, `${DEMO.manager.email.toUpperCase()} `, DEMO.manager.password, NOW);
    expect(r.ok).toBe(true);
    const token = r.ok ? r.token : "";
    expect(await sessionActor(db, token, NOW)).toMatchObject({ name: "Jordan Kim", actor: { role: "manager", propertyId: P } });
    expect(await sessionActor(db, token, NOW + 13 * 3600_000)).toBeNull(); // expired after 12h
    await logout(db, token);
    expect(await sessionActor(db, token, NOW)).toBeNull();
  });

  it("rejects wrong passwords and locks after 5", async () => {
    expect(await login(db, "nobody@x.test", "x", NOW)).toEqual({ ok: false, error: "invalid" });
    for (let i = 0; i < 4; i++) expect(await login(db, DEMO.manager.email, "wrong", NOW)).toEqual({ ok: false, error: "invalid" });
    expect(await login(db, DEMO.manager.email, "wrong", NOW)).toMatchObject({ error: "locked" });
    expect(await login(db, DEMO.manager.email, DEMO.manager.password, NOW + 60_000)).toMatchObject({ error: "locked" });
    expect(await login(db, DEMO.manager.email, DEMO.manager.password, NOW + 16 * 60_000)).toMatchObject({ ok: true });
  });

  it("turns away deactivated users", async () => {
    await db.update("users", "user-jordan-kim", { active: false });
    expect(await login(db, DEMO.manager.email, DEMO.manager.password, NOW)).toEqual({ ok: false, error: "invalid" });
  });
});
