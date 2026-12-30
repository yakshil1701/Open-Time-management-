import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import type { DB } from "./db/client.ts";
import { Forbidden, getProperty, insertPunch, type Actor } from "./access.ts";
import { createEmployee, deleteEmployee, firstRunSetup, importEmployees, Invalid, listLocations, listEmployeesAdmin, listWorkerTypes, onUsualLimit, removeWorkerType, saveSettingsPage, saveWorkerType, typeFields, updateEmployee } from "./admin.ts";
import { emailLogin, personSession } from "./auth.ts";
import { payrollExcel, payrollReport } from "./payroll.ts";
import { groupByType } from "../lib/format.ts";
import { sheetRows } from "../lib/unzip.ts";
import { rangeView } from "./timesheets.ts";
import { saveShift, scheduleView } from "./schedule.ts";
import { emptyDb, seededDb } from "./test-db.ts";
import { EMPLOYEE_TYPE } from "./seed.ts";

const P = "demo", DOWNTOWN = "location-downtown", LIB = "role-front-desk-agent";
const owner: Actor = { kind: "user", userId: "user-alex-morgan", propertyId: P, role: "owner" };
const manager: Actor = { kind: "user", userId: "user-jordan-kim", propertyId: P, role: "manager" };
const ms = (iso: string) => DateTime.fromISO(iso, { zone: "America/New_York" }).toMillis();
const guardInput = { name: "Security guard", idLabel: "Employee ID", defaultWeeklyLimitMinutes: 40 * 60, portalAccess: false, inPayExport: true };

let db: DB;
beforeEach(async () => { db = await seededDb(); });

// A guard with an email, a job and one shift in November.
async function addGuard(typeId: string) {
  const { id } = await createEmployee(db, manager, { locationId: DOWNTOWN, firstName: "Gus", lastName: "Ward", payrollId: "G-1", email: "gus@gmail.com", workerTypeId: typeId }, [{ roleId: LIB, rateCents: 2000 }]);
  for (const [type, at] of [["in", "2026-11-03T08:00"], ["out", "2026-11-03T16:00"]] as const)
    await insertPunch(db, { id: randomUUID(), propertyId: P, employeeId: id, type, at: ms(at), source: "kiosk", roleId: LIB });
  return id;
}

describe("worker types", () => {
  it("a new organization starts with Employee", async () => {
    const empty = emptyDb();
    await firstRunSetup(empty, { name: "Bayside Hotel", timezone: "America/Chicago", ownerName: "Sam Lee", email: "sam@bayside.test", password: "long-enough-pw" });
    const sam = (await empty.first("users"))!;
    const types = await listWorkerTypes(empty, { kind: "user", userId: sam.id, propertyId: sam.propertyId, role: "owner" });
    expect(types).toEqual([expect.objectContaining({ name: "Employee", idLabel: "Employee ID", portalAccess: true, inPayExport: true, active: true })]);
  });

  it("only the owner adds or changes them; names are unique in any capitalization", async () => {
    await expect(saveWorkerType(db, manager, null, guardInput)).rejects.toThrow(Forbidden);
    const id = await saveWorkerType(db, owner, null, guardInput);
    await expect(saveWorkerType(db, owner, null, { ...guardInput, name: "SECURITY GUARD" })).rejects.toThrow(/already a worker type/);
    await expect(saveWorkerType(db, owner, null, { ...guardInput, name: " " })).rejects.toThrow(Invalid);
    await expect(saveWorkerType(db, owner, null, { ...guardInput, name: "Night porter", defaultWeeklyLimitMinutes: 0 })).rejects.toThrow(/between 1 and/);
    await saveWorkerType(db, owner, id, { ...guardInput, name: "Security officer" });
    expect((await listWorkerTypes(db, manager)).map((t) => t.name)).toEqual(["Employee", "Security officer"]);
    expect(await db.first("auditLog", { eq: { action: "worker_type.update" } })).toMatchObject({ details: { from: { name: "Security guard" }, to: { name: "Security officer" } } });
    await expect(saveWorkerType(db, { ...owner, propertyId: "elsewhere" }, id, guardInput)).rejects.toThrow(Forbidden);
  });

  it("new people get the type's usual weekly limit and the default type when none is picked", async () => {
    const guard = await saveWorkerType(db, owner, null, guardInput);
    await addGuard(guard);
    const { id: plain } = await createEmployee(db, manager, { locationId: DOWNTOWN, firstName: "Ivy", lastName: "Moss" }, [{ roleId: LIB, rateCents: 1500 }]);
    const people = await listEmployeesAdmin(db, manager);
    expect(people.find((p) => p.firstName === "Gus")).toMatchObject({ workerType: "Security guard", idLabel: "Employee ID", weeklyLimitMinutes: 2400 });
    expect(people.find((p) => p.id === plain)).toMatchObject({ workerTypeId: EMPLOYEE_TYPE, weeklyLimitMinutes: 1200 });
    await expect(createEmployee(db, manager, { locationId: DOWNTOWN, firstName: "X", lastName: "Y", workerTypeId: "nope" }, [{ roleId: LIB, rateCents: 1500 }])).rejects.toThrow(/worker type from the list/);
  });

  it("filters the people list, timesheets and schedule by type", async () => {
    const guard = await saveWorkerType(db, owner, null, guardInput);
    const gus = await addGuard(guard);
    expect((await listEmployeesAdmin(db, manager, null, guard)).map((p) => p.id)).toEqual([gus]);
    const v = await rangeView(db, manager, { from: "2026-11-01", to: "2026-11-07", workerTypeId: guard }, ms("2026-11-20T12:00"));
    expect(v.rows.map((r) => r.employee.id)).toEqual([gus]);
    expect(v).toMatchObject({ workerTypeNames: ["Security guard"], idLabel: "Employee ID" });
    const week = await scheduleView(db, manager, { by: "week", date: "2026-11-03", workerTypeId: guard });
    expect(week.people.map((s) => s.id)).toEqual([gus]);
    expect(week.choices.map((c) => c.id)).toEqual([gus]);
  });

  it("the Excel file groups everyone by type, each with its own total, and one type or one person as before", async () => {
    const week = { from: "2026-11-01", to: "2026-11-07" };
    expect((await payrollReport(db, manager, week)).grouped).toBe(false); // one type: nothing to tell apart
    const guard = await saveWorkerType(db, owner, null, guardInput), gus = await addGuard(guard);
    const r = await payrollReport(db, manager, week), file = (await payrollExcel(db, manager, { ...week, shifts: "1" })).file;
    const rows = sheetRows(file, 2).slice(6), at = (name: string) => rows.findIndex((row) => row[0] === name);
    expect(rows[0]).toEqual(["Employee"]);
    expect(rows[at("Security guard") + 1].slice(0, 2)).toEqual(["Gus Ward", "G-1"]);
    expect(rows[at("Security guard total")].slice(6, 8)).toEqual([8, 160]);
    expect(at("Security guard")).toBeGreaterThan(at("Employee total"));
    const people = rows[at("Employee total")], total = rows[at("Total")];
    expect((people[6] as number) + 8).toBeCloseTo(total[6] as number, 2);
    expect((people[7] as number) + 160).toBeCloseTo(total[7] as number, 2);
    expect([total[6], total[7]]).toEqual([r.totals.hours, r.totals.pay]);
    const shifts = sheetRows(file, 1);
    expect(shifts[0].slice(0, 4)).toEqual(["Name", "ID", "Worker type", "Location"]);
    expect(shifts.find((s) => s[0] === "Gus Ward")!.slice(0, 3)).toEqual(["Gus Ward", "G-1", "Security guard"]);
    for (const q of [{ type: guard }, { person: gus }]) expect((await payrollReport(db, manager, { ...week, ...q })).grouped).toBe(false);
    // Staff who only look after guards have one type to look at.
    expect((await payrollReport(db, { ...manager, types: [guard] } as Actor, week)).grouped).toBe(false);
  });

  it("groups a list by type name, people without one last", () => {
    const list = ["b", "", "a", "b"].map((workerType, id) => ({ id, workerType }));
    expect(groupByType(list).map((g) => [g.type, g.rows.map((x) => x.id)])).toEqual([["a", [2]], ["b", [0, 3]], ["No worker type", [1]]]);
    expect(groupByType(list, false)).toEqual([{ type: "", rows: list }]);
  });

  it("the payroll file follows the type: its own ID name, and types left out of the export stay out", async () => {
    const guard = await saveWorkerType(db, owner, null, guardInput);
    const gus = await addGuard(guard);
    const filter = { from: "2026-11-01", to: "2026-11-07" };
    const guards = await payrollReport(db, manager, { ...filter, type: guard }, ms("2026-11-20T12:00"));
    expect(guards).toMatchObject({ idLabel: "Employee ID", who: "All security guards", totals: { hours: 8, pay: 160 } });
    expect((await payrollReport(db, manager, filter, ms("2026-11-20T12:00"))).lines.some((l) => l.employeeId === gus)).toBe(true);

    await saveWorkerType(db, owner, guard, { ...guardInput, inPayExport: false });
    const all = await payrollReport(db, manager, filter, ms("2026-11-20T12:00"));
    expect(all.lines.some((l) => l.employeeId === gus)).toBe(false);
    expect(all.idLabel).toBe("ID"); // two types now, so the column is just "ID"
    await expect(payrollReport(db, manager, { ...filter, type: "nope" })).rejects.toThrow(/worker type from the list/);
  });

  it("portal sign-in only for types that allow it, and taking it away signs people out at once", async () => {
    const guard = await saveWorkerType(db, owner, null, guardInput);
    await addGuard(guard);
    expect(await emailLogin(db, "gus@gmail.com")).toBeNull(); // guards have no portal

    await db.update("employees", "emp-maria-lopez", { email: "maria@gmail.com" });
    const maria = (await emailLogin(db, "maria@gmail.com"))!;
    expect(await personSession(db, maria.token)).not.toBeNull();
    const person = (await listWorkerTypes(db, owner)).find((t) => t.id === EMPLOYEE_TYPE)!;
    await saveWorkerType(db, owner, EMPLOYEE_TYPE, { ...person, portalAccess: false });
    expect(await personSession(db, maria.token)).toBeNull();
  });

  it("removing: deleted if never used, hidden if anyone ever had it, refused while someone still has it", async () => {
    const unused = await saveWorkerType(db, owner, null, { ...guardInput, name: "Contractor" });
    expect(await removeWorkerType(db, owner, unused)).toBe(true);
    expect((await listWorkerTypes(db, owner)).map((t) => t.name)).not.toContain("Contractor");

    const guard = await saveWorkerType(db, owner, null, guardInput);
    const gus = await addGuard(guard);
    await expect(removeWorkerType(db, owner, guard)).rejects.toThrow(/still Security guard/);
    await deleteEmployee(db, manager, gus); // he has hours, so he's only deactivated, and still a guard on his records
    expect(await removeWorkerType(db, owner, guard)).toBe(false); // the type is kept, turned off
    expect((await listWorkerTypes(db, owner)).find((t) => t.id === guard)).toMatchObject({ active: false });
    await expect(createEmployee(db, manager, { locationId: DOWNTOWN, firstName: "X", lastName: "Y", workerTypeId: guard }, [{ roleId: LIB, rateCents: 1500 }])).rejects.toThrow(/turned off/);

    await expect(removeWorkerType(db, owner, EMPLOYEE_TYPE)).rejects.toThrow(/at least one/);

    // Nobody left with a type (everyone moved to another): it's deleted.
    const porter = await saveWorkerType(db, owner, null, { ...guardInput, name: "Porter" });
    const { id: pat } = await createEmployee(db, manager, { locationId: DOWNTOWN, firstName: "Pat", lastName: "Long", workerTypeId: porter }, [{ roleId: LIB, rateCents: 1500 }]);
    await updateEmployee(db, manager, pat, { firstName: "Pat", lastName: "Long", locationId: DOWNTOWN, workerTypeId: EMPLOYEE_TYPE });
    expect(await removeWorkerType(db, owner, porter)).toBe(true);
    await expect(removeWorkerType(db, manager, guard)).rejects.toThrow(Forbidden);
  });

  it("keeps at least one type turned on", async () => {
    const person = (await listWorkerTypes(db, owner))[0];
    await expect(saveWorkerType(db, owner, EMPLOYEE_TYPE, { ...person, active: false })).rejects.toThrow(/at least one/);
  });

  it("the CSV import takes an optional type column", async () => {
    await saveWorkerType(db, owner, null, guardInput);
    const csv = "first_name,last_name,id,job,rate,location,type\nGus,Ward,G-9,Front desk agent,20,Downtown,Security guard\nIvy,Moss,7009,Front desk agent,15,Downtown,\nBad,Type,7010,Front desk agent,15,Downtown,Astronaut\n";
    const check = await importEmployees(db, manager, csv, false);
    expect(check.lines.map((l) => l.errors.join())).toEqual(["", "", expect.stringMatching(/no worker type called "Astronaut"/)]);
    const ok = await importEmployees(db, manager, csv.split("\n").slice(0, 3).join("\n"), true);
    expect(ok.count).toBe(2);
    const people = await listEmployeesAdmin(db, manager);
    expect(people.find((p) => p.payrollId === "G-9")).toMatchObject({ workerType: "Security guard", weeklyLimitMinutes: 2400 });
    expect(people.find((p) => p.payrollId === "7009")).toMatchObject({ workerType: "Employee" });
  });

  it("external people only clock in and out: no schedule, no portal, not in the payroll file", async () => {
    const typeId = await saveWorkerType(db, owner, null, { ...guardInput, portalAccess: true, inPayExport: true, external: true });
    expect((await listWorkerTypes(db, owner)).find((t) => t.id === typeId)).toMatchObject({ external: true, portalAccess: false, inPayExport: false });
    const gus = await addGuard(typeId);
    expect((await scheduleView(db, manager, { by: "week", date: "2026-11-03" })).choices.map((c) => c.id)).not.toContain(gus);
    await expect(saveShift(db, manager, { employeeId: gus, roleId: LIB, date: "2026-11-20", start: "09:00", end: "17:00" })).rejects.toThrow(/doesn't have that job/);
    expect(await emailLogin(db, "gus@gmail.com")).toBeNull();
    expect((await rangeView(db, manager, { from: "2026-11-01", to: "2026-11-07" }, ms("2026-11-20T12:00"))).rows.find((r) => r.employee.id === gus)).toMatchObject({ inPayExport: false });
  });
});

describe("the Settings page's one Save", () => {
  it("saves locations, worker types and the rules together, all or nothing, and logs each change", async () => {
    const person = (await listWorkerTypes(db, owner)).find((t) => t.id === EMPLOYEE_TYPE)!;
    const p = await getProperty(db, P);
    const page = {
      organization: { name: p.name, timezone: p.timezone, settings: { ...p.settings, roundingMinutes: 5 } },
      locations: [{ id: DOWNTOWN, name: "Main Street" }, { id: null, name: "Online" }],
      types: [{ id: EMPLOYEE_TYPE, input: { ...person, idLabel: "Staff number" }, applyLimit: false }, { id: null, input: guardInput, applyLimit: false }],
    };
    await expect(saveSettingsPage(db, manager, page)).rejects.toThrow(Forbidden);
    await expect(saveSettingsPage(db, owner, { ...page, locations: [...page.locations, { id: null, name: "riverside" }] })).rejects.toThrow(/already a location/);
    expect((await listLocations(db, owner)).map((c) => c.name)).not.toContain("Main Street"); // nothing was saved
    const logged = async () => (await db.find("auditLog", { eq: { propertyId: P } })).map((a) => a.action).filter((a) => /^(location|worker_type|settings)\./.test(a)).sort();

    await saveSettingsPage(db, owner, page);
    expect((await listLocations(db, owner)).map((c) => c.name)).toEqual(expect.arrayContaining(["Main Street", "Online"]));
    expect((await listWorkerTypes(db, owner)).map((t) => [t.name, t.idLabel])).toEqual(expect.arrayContaining([["Employee", "Staff number"], ["Security guard", "Employee ID"]]));
    expect((await getProperty(db, P)).settings.roundingMinutes).toBe(5);
    expect(await logged()).toEqual(["location.add", "location.update", "settings.update", "worker_type.add", "worker_type.update"]);
    await saveSettingsPage(db, owner, { ...page, locations: [{ id: DOWNTOWN, name: "Main Street" }], types: [page.types[0]] }); // nothing changed
    expect(await logged()).toHaveLength(5);
  });

  it("never undoes someone else's newer change, and refuses to overwrite one", async () => {
    const person = (await listWorkerTypes(db, owner)).find((t) => t.id === EMPLOYEE_TYPE)!, p = await getProperty(db, P);
    // Opened by the owner: how the page showed everything.
    const opened = {
      organization: { name: p.name, timezone: p.timezone, settings: p.settings, was: { name: p.name, timezone: p.timezone, settings: p.settings } },
      locations: [{ id: DOWNTOWN, name: "Downtown", was: "Downtown" }],
      types: [{ id: EMPLOYEE_TYPE, input: person, applyLimit: true, was: typeFields(person) }],
    };
    // Meanwhile someone else changes the type, a location and a rule.
    await saveWorkerType(db, owner, EMPLOYEE_TYPE, { ...person, defaultWeeklyLimitMinutes: 30 * 60 });
    await saveSettingsPage(db, owner, { ...opened, locations: [{ id: DOWNTOWN, name: "Main Street", was: "Downtown" }], types: [],
      organization: { ...opened.organization, settings: { ...p.settings, roundingMinutes: 15 } } });
    // The owner saves their old page untouched but for a new location: nothing of the other person's change is undone.
    await saveSettingsPage(db, owner, { ...opened, locations: [...opened.locations, { id: null, name: "Online", was: null }] });
    expect((await listWorkerTypes(db, owner)).find((t) => t.id === EMPLOYEE_TYPE)!.defaultWeeklyLimitMinutes).toBe(30 * 60);
    expect((await listLocations(db, owner)).map((c) => c.name)).toEqual(expect.arrayContaining(["Main Street", "Online"]));
    expect((await getProperty(db, P)).settings.roundingMinutes).toBe(15);
    // Editing a row (or the rules) someone else has changed since is refused, and nothing is saved.
    const edit = (change: object) => saveSettingsPage(db, owner, { ...opened, locations: [{ id: null, name: "Annex", was: null }], ...change });
    await expect(edit({ types: [{ ...opened.types[0], input: { ...person, idLabel: "Staff number" } }] })).rejects.toThrow("Someone else changed Employee since you opened Settings. Reload and try again.");
    await expect(edit({ locations: [{ id: DOWNTOWN, name: "Old Town", was: "Downtown" }] })).rejects.toThrow(/Someone else changed Downtown/);
    await expect(edit({ organization: { ...opened.organization, settings: { ...p.settings, longShiftMinutes: 600 } } })).rejects.toThrow(/Someone else changed the organization's rules/);
    expect((await listLocations(db, owner)).map((c) => c.name)).not.toContain("Annex");
  });

  it("a manager who looks after some worker types can't change the others", async () => {
    const guard = await saveWorkerType(db, owner, null, guardInput);
    const limited: Actor = { ...owner, userId: "user-limited", types: [guard] }; // full access to Settings, but only guards
    await expect(saveWorkerType(db, limited, EMPLOYEE_TYPE, { name: "Employee", defaultWeeklyLimitMinutes: 10 * 60 }, true)).rejects.toThrow(Forbidden);
    await saveWorkerType(db, limited, guard, { ...guardInput, idLabel: "Badge" });
  });

  it("moves people on a type's usual weekly limit along with it, but not limits set by hand", async () => {
    const person = (await listWorkerTypes(db, owner)).find((t) => t.id === EMPLOYEE_TYPE)!, from = person.defaultWeeklyLimitMinutes;
    const usual = (await db.find("employees", { eq: { workerTypeId: EMPLOYEE_TYPE } })).filter((e) => e.active && e.weeklyLimitMinutes === from);
    expect(usual.length).toBeGreaterThan(2);
    const [byHand, ...rest] = usual;
    await db.update("employees", byHand.id, { weeklyLimitMinutes: from - 60 });
    expect((await onUsualLimit(db, owner))[EMPLOYEE_TYPE]).toBe(rest.length);

    await saveWorkerType(db, owner, EMPLOYEE_TYPE, { ...person, defaultWeeklyLimitMinutes: from + 120 }, true);
    for (const e of rest) expect((await db.get("employees", e.id))!.weeklyLimitMinutes).toBe(from + 120);
    expect((await db.get("employees", byHand.id))!.weeklyLimitMinutes).toBe(from - 60);
    expect(await db.find("auditLog", { eq: { action: "employee.update", entityId: rest[0].id } })).toEqual([expect.objectContaining({ details: expect.objectContaining({ weeklyLimitMinutes: [from, from + 120] }) })]);

    await saveWorkerType(db, owner, EMPLOYEE_TYPE, { ...person, defaultWeeklyLimitMinutes: from + 240 }); // not asked to: nobody moves
    expect((await db.get("employees", rest[0].id))!.weeklyLimitMinutes).toBe(from + 120);
  });
});
