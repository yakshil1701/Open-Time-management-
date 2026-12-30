import { TEMPLATES } from "./access.ts";
import { randomInt } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DB } from "./db/client.ts";
import { Forbidden, getProperty, insertPunch, type Actor } from "./access.ts";
import {
  addDepartment, addJob, addKiosk, listLocations, listEmployeesAdmin, saveLocation, addUser, createEmployee, deleteEmployee, firstRunSetup, getEmployee, importEmployees, Invalid, isWeakPin,
  changePassword, listDepartments, needsSetup, newSetupCode, redeemSetupCode, removeDepartment, removeJob, resetPassword, resetPin, restoreEmployee, revokeKiosk, saveEmployee, setJobs, setUserActive, updateEmployee, updateJob, updateSettings,
} from "./admin.ts";
import { deviceForToken, identify } from "./kiosk.ts";
import { login } from "./auth.ts";
import { sha256 } from "./secrets.ts";
import { emptyDb, seededDb } from "./test-db.ts";
import { DEMO } from "./seed.ts";

// The real randomInt, except where a test picks the number.
vi.mock("node:crypto", async (original) => { const real = await original<typeof import("node:crypto")>(); return { ...real, randomInt: vi.fn(real.randomInt) }; });

const P = "demo";
const DEMO_OWNER = DEMO.owner.email, OWNER_PW = DEMO.owner.password;
const manager: Actor = { kind: "user", userId: "user-jordan-kim", propertyId: P, role: "manager" };
const owner: Actor = { kind: "user", userId: "user-alex-morgan", propertyId: P, role: "owner" };
const FD = "role-front-desk-agent", BAR = "role-server", DOWNTOWN = "location-downtown";
const pinWorks = async (db: DB, pin: string) => identify(db, (await deviceForToken(db, "demo-kiosk-token-staff-entrance"))!, pin);

let db: DB;
beforeEach(async () => { db = await seededDb(); });

describe("first run", () => {
  it("creates the organization and owner on an empty system, once", async () => {
    const empty = emptyDb();
    expect(await needsSetup(empty)).toBe(true);
    await expect((async () => await firstRunSetup(empty, { name: "Bayside Hotel", timezone: "Mars/Olympus", ownerName: "Sam", email: "sam@bayside.test", password: "long-enough-pw" }))()).rejects.toThrow(Invalid);
    await expect((async () => await firstRunSetup(empty, { name: "Bayside Hotel", timezone: "America/Chicago", ownerName: "Sam", email: "sam@bayside.test", password: "short" }))()).rejects.toThrow(/10 characters/);
    await firstRunSetup(empty, { name: "Bayside Hotel", timezone: "America/Chicago", ownerName: "Sam Lee", email: "Sam@Bayside.test", password: "long-enough-pw" });
    expect(await needsSetup(empty)).toBe(false);
    expect((await login(empty, "sam@bayside.test", "long-enough-pw")).ok).toBe(true);
    await expect((async () => await firstRunSetup(empty, { name: "Again", timezone: "America/Chicago", ownerName: "X", email: "x@x.test", password: "long-enough-pw" }))()).rejects.toThrow(Forbidden);
  });
});

describe("removing departments and jobs", () => {
  const names = async () => (await listDepartments(db, manager)).map((d) => ({ name: d.name, active: d.active, jobs: d.jobs.filter((j) => j.active).map((j) => j.name) }));

  it("deletes ones nobody used", async () => {
    const id = await addDepartment(db, manager, "Bookstore");
    await addJob(db, manager, id, "Cashier");
    expect(await removeDepartment(db, manager, id)).toBe(true);
    expect((await names()).some((d) => d.name === "Bookstore")).toBe(false);
    await addDepartment(db, manager, "Bookstore"); // the name is free again
  });

  it("starts with one department, Hotel Staff", async () => {
    expect((await names()).map((d) => d.name)).toEqual(["Hotel Staff"]);
  });

  it("refuses while a person still has the job, and changes nothing", async () => {
    await expect((async () => await removeJob(db, manager, "role-barista"))()).rejects.toThrow(/Devon Price, Tom Becker still have the job/);
    await expect((async () => await removeDepartment(db, manager, "dept-hotel-staff"))()).rejects.toThrow(Invalid);
    expect((await names())).toEqual([expect.objectContaining({ name: "Hotel Staff", active: true, jobs: expect.arrayContaining(["Barista", "Server"]) })]);
  });

  it("only hides ones that past hours used", async () => {
    for (const e of ["emp-devon-price", "emp-tom-becker"]) await setJobs(db, manager, e, [{ roleId: "role-server", rateCents: 1500 }]);
    expect(await removeJob(db, manager, "role-barista")).toBe(false);
    expect((await names())[0].jobs).not.toContain("Barista");
  });

  it("stays inside the manager's own organization", async () => {
    await expect((async () => await removeJob(db, { ...manager, propertyId: "elsewhere" }, "role-server"))()).rejects.toThrow(Forbidden);
  });
});

describe("departments and jobs", () => {
  it("adds them, refusing duplicates in any capitalization", async () => {
    const spa = await addDepartment(db, manager, "  Spa ");
    await addJob(db, manager, spa, "Massage therapist");
    await expect((async () => await addDepartment(db, manager, "spa"))()).rejects.toThrow(/already a department/);
    await expect((async () => await addJob(db, manager, spa, "SERVER"))()).rejects.toThrow(/already a job/);
  });
});

describe("employees and PINs", () => {
  it("adds someone with a random PIN that works at the kiosk", async () => {
    const { id, pin } = await createEmployee(db, manager, { locationId: DOWNTOWN, firstName: "Zoe", lastName: "Hart", payrollId: "6001" }, [{ roleId: FD, rateCents: 1850 }]);
    expect(pin).toMatch(/^\d{4}$/);
    expect(isWeakPin(pin)).toBe(false);
    expect(await pinWorks(db, pin)).toMatchObject({ ok: true, employee: { firstName: "Zoe" } });
    expect((await getEmployee(db, manager, id)).jobs).toEqual([expect.objectContaining({ roleId: FD, rateCents: 1850, isPrimary: true })]);
    expect(await getEmployee(db, manager, id)).not.toHaveProperty("pinHmac");
  });

  it("refuses weak, taken or malformed PINs", async () => {
    const add = (pin: string) => createEmployee(db, manager, { locationId: DOWNTOWN, firstName: "A", lastName: "B" }, [{ roleId: FD, rateCents: 1000 }], pin);
    for (const weak of ["1111", "1234", "4321", "890123"]) await expect((async () => add(weak))()).rejects.toThrow(/too easy/);
    await expect((async () => add("1003"))()).rejects.toThrow(/already uses that PIN/); // James
    await expect((async () => add("12a4"))()).rejects.toThrow(/4 to 6 digits/);
    expect((await add("2580")).pin).toBe("2580");
  });

  it("refuses a duplicate employee ID, no jobs, or a silly rate", async () => {
    await expect((async () => await createEmployee(db, manager, { locationId: DOWNTOWN, firstName: "A", lastName: "B", payrollId: "5001" }, [{ roleId: FD, rateCents: 1000 }]))()).rejects.toThrow(/already belongs to Maria Lopez/);
    await expect((async () => await createEmployee(db, manager, { locationId: DOWNTOWN, firstName: "A", lastName: "B" }, []))()).rejects.toThrow(/at least one job/);
    await expect((async () => await createEmployee(db, manager, { locationId: DOWNTOWN, firstName: "A", lastName: "B" }, [{ roleId: FD, rateCents: 500_000 }]))()).rejects.toThrow(/pay rate/);
    await expect((async () => await createEmployee(db, manager, { locationId: DOWNTOWN, firstName: " ", lastName: "B" }, [{ roleId: FD, rateCents: 1000 }]))()).rejects.toThrow(/first name/);
  });

  it("changes jobs and rates, and logs the before and after", async () => {
    await setJobs(db, manager, "emp-james-carter", [{ roleId: FD, rateCents: 2000 }, { roleId: BAR, rateCents: 1600, isPrimary: false }]);
    expect((await getEmployee(db, manager, "emp-james-carter")).jobs.map((j) => [j.name, j.rateCents])).toEqual([["Front desk agent", 2000], ["Server", 1600]]);
    const log = (await db.first("auditLog", { eq: { action: "employee.jobs" } }))!;
    expect(log.details).toMatchObject({ from: [{ job: "Front desk agent", rateCents: 1850 }], to: [{ rateCents: 2000 }, { job: "Server" }] });
  });

  it("saves the Edit page's details and jobs together: both logged, or neither saved", async () => {
    const james = { locationId: DOWNTOWN, firstName: "James", lastName: "Carter", weeklyLimitMinutes: 12 * 60 };
    await expect((async () => await saveEmployee(db, manager, "emp-james-carter", { ...james, lastName: "Carver" }, [{ roleId: "role-nope", rateCents: 1000 }]))()).rejects.toThrow(/job from the list/);
    expect(await getEmployee(db, manager, "emp-james-carter")).toMatchObject({ lastName: "Carter" }); // the details weren't saved either
    await saveEmployee(db, manager, "emp-james-carter", { ...james, lastName: "Carver" }, [{ roleId: BAR, rateCents: 1200 }]);
    expect(await getEmployee(db, manager, "emp-james-carter")).toMatchObject({ lastName: "Carver", weeklyLimitMinutes: 720, jobs: [{ roleId: BAR, rateCents: 1200 }] });
    for (const action of ["employee.update", "employee.jobs"]) expect(await db.first("auditLog", { eq: { action, entityId: "emp-james-carter" } })).toBeTruthy();
  });

  it("keeps a turned-off job someone has, never gives one to anyone new, and saves or logs nothing unchanged", async () => {
    await updateJob(db, manager, FD, { active: false }); // James's only job
    const e = await getEmployee(db, manager, "emp-james-carter");
    const details = { firstName: e.firstName, lastName: e.lastName, payrollId: e.payrollId, phone: e.phone, email: e.email, locationId: e.locationId, workerTypeId: e.workerTypeId, weeklyLimitMinutes: e.weeklyLimitMinutes };
    const jobs = e.jobs.map((j) => ({ roleId: j.roleId, rateCents: j.rateCents, isPrimary: j.isPrimary }));
    const logged = async () => (await db.find("auditLog", { eq: { entityId: "emp-james-carter" } })).map((a) => a.action);
    const before = (await logged()).length;
    await saveEmployee(db, manager, e.id, { ...details, phone: "555-0100" }, jobs); // the turned-off job doesn't block it
    expect((await logged()).slice(before)).toEqual(["employee.update"]); // the details; the jobs didn't change
    await saveEmployee(db, manager, e.id, { ...details, phone: "555-0100" }, jobs);
    expect(await logged()).toHaveLength(before + 1); // nothing changed: nothing logged
    expect((await getEmployee(db, manager, e.id)).jobs).toEqual([expect.objectContaining({ roleId: FD, rateCents: 1850 })]);
    await expect((async () => await setJobs(db, manager, "emp-ana-ruiz", [{ roleId: FD, rateCents: 1500 }]))()).rejects.toThrow(/job from the list/);
  });

  it("a reset always gives a different PIN, even when the random pick is the one they have", async () => {
    vi.mocked(randomInt).mockImplementationOnce(() => 1003); // James's PIN
    expect(await resetPin(db, manager, "emp-james-carter")).not.toBe("1003");
    expect(await pinWorks(db, "1003")).toMatchObject({ ok: false });
  });

  it("resets a PIN without ever logging it", async () => {
    const pin = await resetPin(db, manager, "emp-james-carter");
    expect(await pinWorks(db, pin)).toMatchObject({ ok: true, employee: { firstName: "James" } });
    expect(await pinWorks(db, "1003")).toMatchObject({ ok: false });
    // Only what we write: the entry's time and hashes can hold the same 4 digits by chance.
    const { entityId, details } = (await db.first("auditLog", { eq: { action: "employee.pin_reset" } }))!;
    expect(JSON.stringify({ entityId, details })).not.toContain(pin);
  });

  it("gives portal access by email: one email, one person, staff included", async () => {
    const nia = { locationId: DOWNTOWN, firstName: "Nia", lastName: "Cole", email: " Nia.Cole@Gmail.com ", weeklyLimitMinutes: 15 * 60 };
    const { id } = await createEmployee(db, manager, nia, [{ roleId: FD, rateCents: 1500 }]);
    expect(await getEmployee(db, manager, id)).toMatchObject({ email: "nia.cole@gmail.com", weeklyLimitMinutes: 900 });
    await expect((async () => await updateEmployee(db, manager, "emp-ana-ruiz", { locationId: DOWNTOWN, firstName: "Ana", lastName: "Ruiz", email: "nia.cole@gmail.com" }))()).rejects.toThrow(/already belongs/);
    await expect((async () => await updateEmployee(db, manager, "emp-ana-ruiz", { locationId: DOWNTOWN, firstName: "Ana", lastName: "Ruiz", email: DEMO_OWNER }))()).rejects.toThrow(/already belongs/);
    await expect((async () => await updateEmployee(db, manager, "emp-ana-ruiz", { locationId: DOWNTOWN, firstName: "Ana", lastName: "Ruiz", email: "not-an-email" }))()).rejects.toThrow(/valid email/);
    await expect((async () => await updateEmployee(db, manager, "emp-ana-ruiz", { locationId: DOWNTOWN, firstName: "Ana", lastName: "Ruiz", weeklyLimitMinutes: 0 }))()).rejects.toThrow(/between 1 and 60/);
    await expect((async () => await updateEmployee(db, manager, "emp-ana-ruiz", { locationId: DOWNTOWN, firstName: "Ana", lastName: "Ruiz", weeklyLimitMinutes: NaN }))()).rejects.toThrow(/weekly hour limit/);
    await expect((async () => await addUser(db, owner, { name: "X", email: "nia.cole@gmail.com", password: "a-long-password", access: TEMPLATES.Manager, workerTypes: null }))()).rejects.toThrow(/already belongs/);
    await updateEmployee(db, manager, id, { ...nia, lastName: "Coles" }); // keeping their own email is fine
  });

  it("deletes someone added by mistake completely, and frees the email", async () => {
    const input = { locationId: DOWNTOWN, firstName: "Nia", lastName: "Cole", email: "nia@gmail.com" };
    const { id } = await createEmployee(db, manager, input, [{ roleId: FD, rateCents: 1500 }]);
    expect(await deleteEmployee(db, manager, id)).toBe(true);
    await expect((async () => await getEmployee(db, manager, id))()).rejects.toThrow(Forbidden);
    await createEmployee(db, manager, input, [{ roleId: FD, rateCents: 1500 }]);
  });

  it("keeps the hours of a deleted person: no more clocking in, restorable", async () => {
    const hours = async () => (await db.find("punches", { eq: { employeeId: "emp-james-carter" } })).length;
    const before = (await hours());
    expect(before).toBeGreaterThan(0);
    expect(await deleteEmployee(db, manager, "emp-james-carter")).toBe(false);
    expect((await hours())).toBe(before);
    await expect(db.remove("employees", "emp-james-carter")).rejects.toThrow(/deactivate employees/); // the data layer refuses too
    expect(await pinWorks(db, "1003")).toMatchObject({ ok: false, error: "wrong_pin" });
    expect(await getEmployee(db, manager, "emp-james-carter")).toMatchObject({ active: false, email: null });
    await expect((async () => await deleteEmployee(db, manager, "emp-james-carter"))()).rejects.toThrow(/already deleted/);
    await restoreEmployee(db, manager, "emp-james-carter");
    expect(await pinWorks(db, "1003")).toMatchObject({ ok: true });
  });

  it("won't delete someone who is clocked in right now", async () => {
    const now = Date.now();
    await insertPunch(db, { id: crypto.randomUUID(), propertyId: P, employeeId: "emp-ana-ruiz", type: "in", at: now - 3600_000, source: "kiosk" });
    await expect((async () => await deleteEmployee(db, manager, "emp-ana-ruiz", now))()).rejects.toThrow(/clocked in right now/);
  });

  it("only managers delete, and only their own organization's people", async () => {
    await expect((async () => await deleteEmployee(db, { kind: "employee", employeeId: "emp-ana-ruiz", propertyId: P }, "emp-ana-ruiz"))()).rejects.toThrow(Forbidden);
    await expect((async () => await deleteEmployee(db, { ...manager, propertyId: "elsewhere" }, "emp-ana-ruiz"))()).rejects.toThrow(Forbidden);
  });

  it("keeps organizations apart", async () => {
    await expect((async () => await getEmployee(db, { ...manager, propertyId: "elsewhere" }, "emp-james-carter"))()).rejects.toThrow(Forbidden);
  });
});

describe("CSV import", () => {
  const header = "first_name,last_name,employee_id,location,job,rate,phone,pin\n";

  it("previews every problem and saves nothing until the file is clean", async () => {
    const bad = header + [
      "Nia,Cole,7001,Downtown,Front desk agent,18.50,,",
      "Nia,Cole,7001,Downtown,Pool attendant,15,,",       // unknown job
      "Raj,Mehta,5001,Downtown,Cook,abc,,",             // existing ID, bad rate
      "Tess,Moore,7003,Downtown,Cook,15,,1234",         // weak PIN
      ",Bray,7004,Mars,Cook,15,,",                  // missing first name
    ].join("\n");
    const r = await importEmployees(db, manager, bad, true);
    expect(r.ok).toBe(false);
    expect(r.lines.map((l) => [l.line, l.errors.length > 0])).toEqual([[2, false], [3, true], [4, true], [5, true], [6, true]]);
    expect(r.lines[1].errors[0]).toMatch(/no job called "Pool attendant"/);
    expect(r.lines[2].errors).toEqual(expect.arrayContaining([expect.stringMatching(/already exists/), expect.stringMatching(/isn't a dollar amount/)]));
    expect(r.lines[4].errors).toEqual(expect.arrayContaining([expect.stringMatching(/no location called "Mars" \(locations: Downtown, Riverside\)/)]));
    expect(r.created).toEqual([]);
    expect((await db.first("employees", { eq: { payrollId: "7001" } }))).toBeNull();
  });

  it("imports people with one or two jobs and hands back their PINs once", async () => {
    const good = header + ["Nia,Cole,7001,Downtown,Front desk agent,$18.50,555-0101,", "Nia,Cole,7001,downtown,server,16,,", "Tess,Moore,7003,Riverside,Cook,15.25,,2580"].join("\r\n");
    expect(await importEmployees(db, manager, good, false)).toMatchObject({ ok: true, count: 2, created: [] }); // preview only
    const r = await importEmployees(db, manager, good, true);
    expect(r.created.map((c) => [c.name, c.from])).toEqual([["Nia Cole", "phone"], ["Tess Moore", "file"]]);
    expect(await pinWorks(db, r.created[0].pin)).toMatchObject({ ok: true, employee: { firstName: "Nia" }, roles: [{ name: "Front desk agent" }, { name: "Server" }] });
    expect(await pinWorks(db, "2580")).toMatchObject({ ok: true, employee: { firstName: "Tess" } });
    expect((await db.first("employees", { eq: { payrollId: "7003" } }))).toMatchObject({ locationId: "location-riverside" });
  });

  it("takes an organization's own columns, with location, job and pay picked for everyone", async () => {
    const csv = "First Name,Last Name,ID,Emails,Phone Numbers,Shirt size\nAna,Diaz,9001,ana@gmail.com,2125550101,Medium\nBen,Ito,9002,,,\n";
    await expect(importEmployees(db, manager, csv, false)).rejects.toThrow("Still missing: Job, Hourly pay.");
    expect((await importEmployees(db, manager, csv, false, { location: "", job: "Server", rate: "10" })).lines[0].errors.join()).toMatch(/location is empty/);
    const r = await importEmployees(db, manager, csv, true, { location: "Riverside", job: "Server", rate: "10.00" });
    expect(r).toMatchObject({ ok: true, count: 2 });
    const ana = (await db.first("employees", { eq: { payrollId: "9001" } }))!;
    expect(ana).toMatchObject({ firstName: "Ana", lastName: "Diaz", email: "ana@gmail.com", phone: "2125550101", locationId: "location-riverside" });
    expect(await db.find("employeeRoles", { eq: { employeeId: ana.id } })).toMatchObject([{ roleId: "role-server", rateCents: 1000, isPrimary: true }]);
  });

  it("the file's own column wins over what was picked, and its empty cells are still problems", async () => {
    const r = await importEmployees(db, manager, "first name,last name,id,location,job,rate\nAna,Diaz,9001,Downtown,Server,\n", false, { location: "Riverside", job: "Front desk agent", rate: "10" });
    expect(r.lines[0]).toMatchObject({ location: "Downtown", job: "Server", errors: ["Hourly pay is empty"] });
  });

  it("knows a column however its heading is written", async () => {
    for (const [mail, phone] of [["E-mail", "Phone #"], ["EMAIL ADDRESS:", "Mobile"], ["Employee Email", "Cell phones"]]) {
      const r = await importEmployees(db, manager, `FirstName,Last  name,Employee ID,${mail},${phone},Weekly Hours\nAna,Diaz,9001,a@b.co,555,12\n`, false, { location: "Downtown", job: "Server", rate: "10" });
      expect(r).toMatchObject({ ok: true, lines: [{ firstName: "Ana", lastName: "Diaz", payrollId: "9001", email: "a@b.co", phone: "555" }] });
    }
  });

  it("makes the PIN from the phone's last 4 digits, unless it's taken, too easy or in the file", async () => {
    const csv = "First name,Last name,ID,Phone,PIN\n" + ["Ana,A,1,(212) 555-6284,", "Ben,B,2,212-555-6284,", "Cy,C,3,212-555-1111,", "Di,D,4,212-555-1001,", "Ed,E,5,212-555-4826 ext. 12,",
      "Flo,F,6,,", "Gil,G,7,212-555-5193,2947", "Hal,H,8,212-555-2947,"].join("\n");
    const r = await importEmployees(db, manager, csv, true, { location: "Downtown", job: "Server", rate: "10" });
    // Ben has Ana's digits, 1111 is too easy, 1001 is Maria's already, Flo has no phone, Hal's is Gil's own choice.
    expect(r.created.map((c) => c.from)).toEqual(["phone", "random", "random", "random", "phone", "random", "file", "random"]);
    expect([r.created[0].pin, r.created[4].pin, r.created[6].pin]).toEqual(["6284", "4826", "2947"]);
    expect(new Set(r.created.map((c) => c.pin)).size).toBe(8);
    for (const c of r.created) expect(await pinWorks(db, c.pin)).toMatchObject({ ok: true, employee: { firstName: c.name.split(" ")[0] } });
  });

  it("says which columns are missing", async () => {
    await expect((async () => await importEmployees(db, manager, "name,job\nAna,Server\n", false))()).rejects.toThrow("Still missing: First name, Last name, ID, Hourly pay.");
  });

  it("takes emails and weekly limits, and checks them", async () => {
    const h = "first_name,last_name,employee_id,location,email,job,rate,weekly_hours\n";
    const bad = await importEmployees(db, manager, h + ["Nia,Cole,7001,Downtown,nia@gmail.com,Server,15,90", "Omar,Diaz,7002,Downtown,nia@gmail.com,Server,15,", `Tess,Moore,7003,Downtown,${DEMO_OWNER},Server,15,`].join("\n"), true);
    expect(bad.ok).toBe(false);
    expect(bad.lines.map((l) => l.errors.join())).toEqual([expect.stringMatching(/1 to 60/), expect.stringMatching(/two people/), expect.stringMatching(/already belongs/)]);
    expect((await importEmployees(db, manager, h + "Omar,Diaz,7002,,,Server,15,", false)).lines[0].errors.join()).toMatch(/location is empty/);
    const good = await importEmployees(db, manager, h + "Nia,Cole,7001,Downtown,Nia@Gmail.com,Server,15,12", true);
    expect(good.created).toHaveLength(1);
    expect((await db.first("employees", { eq: { payrollId: "7001" } }))).toMatchObject({ email: "nia@gmail.com", weeklyLimitMinutes: 720 });
  });
});

describe("locations", () => {
  it("each person needs a location from the list, and the list filters people", async () => {
    await expect((async () => await createEmployee(db, manager, { firstName: "A", lastName: "B" }, [{ roleId: FD, rateCents: 1000 }]))()).rejects.toThrow("Pick a location.");
    await expect((async () => await createEmployee(db, manager, { locationId: "location-mars", firstName: "A", lastName: "B" }, [{ roleId: FD, rateCents: 1000 }]))()).rejects.toThrow(/from the list/);
    const { id } = await createEmployee(db, manager, { locationId: "location-riverside", firstName: "Zoe", lastName: "Hart" }, [{ roleId: FD, rateCents: 1000 }]);
    expect((await listEmployeesAdmin(db, manager, "location-riverside")).map((e) => e.id)).toContain(id);
    expect((await listEmployeesAdmin(db, manager, DOWNTOWN)).map((e) => e.id)).not.toContain(id);
    expect((await listEmployeesAdmin(db, manager)).find((e) => e.id === id)).toMatchObject({ location: "Riverside" });
  });

  it("only the owner adds or renames a location, and it's logged", async () => {
    expect((await listLocations(db, manager)).map((c) => c.name)).toEqual(["Downtown", "Riverside"]);
    await expect((async () => await saveLocation(db, manager, DOWNTOWN, { name: "Main Street" }))()).rejects.toThrow(Forbidden);
    await saveLocation(db, owner, DOWNTOWN, { name: "Main Street" });
    expect((await db.first("auditLog", { eq: { action: "location.update" } }))!.details).toMatchObject({ from: { name: "Downtown" }, to: { name: "Main Street" } });
    await expect((async () => await saveLocation(db, owner, null, { name: "riverside" }))()).rejects.toThrow(/already a location/);
    await saveLocation(db, owner, null, { name: "Online" });
    expect((await listLocations(db, manager)).map((c) => c.name)).toContain("Online");
  });
});

describe("kiosk setup codes", () => {
  it("registers an iPad with a short one-time code", async () => {
    const { id, code, expiresAt } = await addKiosk(db, manager, "Back office iPad", 1_000);
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(expiresAt).toBe(1_000 + 30 * 60_000);
    expect(await redeemSetupCode(db, "WRONG-CODE", 2_000)).toBeNull();
    const r = await redeemSetupCode(db, code.toLowerCase().replace("-", " "), 2_000)!; // forgiving about case and spaces
    expect((await deviceForToken(db, r!.token))?.id).toBe(id);
    expect(await redeemSetupCode(db, code, 3_000)).toBeNull(); // one use only
  });

  it("expires codes after 30 minutes and ignores revoked kiosks", async () => {
    const { id, code } = await addKiosk(db, manager, "Pool iPad", 0);
    expect(await redeemSetupCode(db, code, 31 * 60_000)).toBeNull();
    const again = await newSetupCode(db, manager, id, 40 * 60_000);
    await revokeKiosk(db, manager, id, 41 * 60_000);
    expect(await redeemSetupCode(db, again.code, 42 * 60_000)).toBeNull();
  });
});

describe("settings and access (owner only)", () => {
  it("lets only the owner change pay rules, validates them, and logs what changed", async () => {
    const input = { name: "Harborview Hotel", timezone: "America/New_York", settings: { ...(await getProperty(db, P)).settings, weeklyOvertimeAfterMinutes: 2400, roundingMinutes: 15 } };
    await expect((async () => await updateSettings(db, manager, input))()).rejects.toThrow(Forbidden);
    await expect((async () => await updateSettings(db, owner, { ...input, settings: { ...input.settings, workweekStartDay: 7 } }))()).rejects.toThrow(Invalid);
    expect(input.settings).toMatchObject({ screensaver: true, screensaverAfterSeconds: 60 }); // on for organizations saved before it existed
    await expect(updateSettings(db, owner, { ...input, settings: { ...input.settings, screensaverAfterSeconds: 5 } })).rejects.toThrow("Start the screensaver after: must be 15 or more.");
    await updateSettings(db, owner, input);
    expect((await getProperty(db, P)).settings.roundingMinutes).toBe(15);
    expect((await db.first("auditLog", { eq: { action: "settings.update" } }))!.details).toEqual({ roundingMinutes: [0, 15] });
    expect((await db.first("properties"))!.settings).toMatchObject({ roundingMinutes: 15 });
  });

  it("lets only the owner add or turn off manager accounts", async () => {
    const input = { name: "Kai Ito", email: "kai@demo.test", password: "a-long-password", access: TEMPLATES.Manager, workerTypes: null };
    await expect((async () => await addUser(db, manager, input))()).rejects.toThrow(Forbidden);
    const id = await addUser(db, owner, input);
    await expect((async () => await addUser(db, owner, input))()).rejects.toThrow(/already belongs to someone else/);
    expect((await login(db, "kai@demo.test", "a-long-password")).ok).toBe(true);
    await setUserActive(db, owner, id, false);
    expect((await login(db, "kai@demo.test", "a-long-password")).ok).toBe(false);
    await expect((async () => await setUserActive(db, owner, "user-alex-morgan", false))()).rejects.toThrow(/your own account/);
    expect((await db.first("users", { eq: { id: id } }))!.active).toBe(false);
  });

  it("lets people change their own password, with the current one, signing out their other computers", async () => {
    const here = await login(db, DEMO_OWNER, OWNER_PW), there = await login(db, DEMO_OWNER, OWNER_PW);
    if (!here.ok || !there.ok) throw new Error("demo sign-in failed");
    await expect((async () => await changePassword(db, owner, { current: OWNER_PW, next: "short" }))()).rejects.toThrow(/at least 10/);
    await changePassword(db, owner, { current: OWNER_PW, next: "a-new-long-password", keepToken: here.token });
    await expect((async () => await changePassword(db, owner, { current: "a-new-long-password", next: "a-new-long-password" }))()).rejects.toThrow(/different/);
    expect((await login(db, DEMO_OWNER, OWNER_PW)).ok).toBe(false);
    expect((await login(db, DEMO_OWNER, "a-new-long-password")).ok).toBe(true);
    const left = (await db.find("sessions", { eq: { userId: "user-alex-morgan" } })).map((r) => r.id);
    expect(left).toContain(sha256(here.token));
    expect(left).not.toContain(sha256(there.token)); // the other computer is signed out
    expect((await db.first("auditLog", { eq: { action: "user.password_change" } }))).toBeTruthy();
  });

  it("counts wrong current passwords toward the lockout", async () => {
    for (let i = 0; i < 4; i++) await expect((async () => await changePassword(db, manager, { current: "guess-" + i, next: "a-new-long-password" }))()).rejects.toThrow(/isn't your current/);
    await expect((async () => await changePassword(db, manager, { current: "guess-5", next: "a-new-long-password" }))()).rejects.toThrow(/isn't your current/);
    await expect((async () => await changePassword(db, manager, { current: DEMO.manager.password, next: "a-new-long-password" }))()).rejects.toThrow(/Too many/);
    expect((await login(db, DEMO.manager.email, DEMO.manager.password)).ok).toBe(false); // locked for sign-in too
  });

  it("resets a forgotten password from the server PC, unlocks the account and logs it", async () => {
    for (let i = 0; i < 5; i++) await login(db, DEMO_OWNER, "wrong-password");
    expect((await login(db, DEMO_OWNER, OWNER_PW)).ok).toBe(false); // locked out
    const temporary = await resetPassword(db, ` ${DEMO_OWNER.toUpperCase()} `);
    expect(temporary).toHaveLength(12);
    expect((await login(db, DEMO_OWNER, OWNER_PW)).ok).toBe(false);
    expect((await login(db, DEMO_OWNER, temporary)).ok).toBe(true);
    expect((await db.first("auditLog", { eq: { action: "user.password_reset" } }))).toMatchObject({ actor: expect.stringMatching(/system/) });
    await expect((async () => await resetPassword(db, "nobody@demo.test"))()).rejects.toThrow(/No account/);
  });
});
