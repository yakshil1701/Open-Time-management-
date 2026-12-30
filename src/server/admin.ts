// Setup and admin: first run, departments & jobs, worker types, people, PINs, spreadsheet import, kiosks, settings, accounts.
// Managers run day-to-day admin; only the owner changes pay rules, worker types and who has access. Everything is audited.
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { z } from "zod";
import { ConstraintError, type Conn, type Tx } from "./db/client.ts";
import type { Employee, EmployeeRole, WorkerType } from "./db/schema.ts";
import { asUser, Forbidden, getProperty, inFilter, levelOf, need, SHARED_ADMIN, queryId, SECTIONS, seesType, writeAudit, type Access, type Actor, type Filter } from "./access.ts";
import { hashPassword, isValidPin, newToken, pinHmac, sha256, verifyPassword } from "./secrets.ts";
import { endSessions, LOCK_MS, MAX_FAILS } from "./auth.ts";
import { employeeState } from "./kiosk.ts";
import { parseCsv } from "../lib/csv.ts";
import { COLUMNS, columnOf, type Column } from "../lib/import-columns.ts";
import { settingsSchema } from "../lib/settings.ts";

type User = Actor & { kind: "user" };
export class Invalid extends Error {} // a message for the person filling in the form

const cleanName = (raw: string, what: string) => {
  const n = raw.trim().replace(/\s+/g, " ");
  if (!n || n.length > 60) throw new Invalid(`Enter a ${what} (up to 60 characters).`);
  return n;
};
const byName = <T extends { name: string }>(a: T, b: T) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

// ---------- First run ----------

export const needsSetup = async (db: Conn) => !(await db.first("properties"));

const validTimezone = (tz: string) => {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return tz.includes("/"); } catch { return false; }
};
const password = (p: string) => {
  if (p.length < 10) throw new Invalid("Use a password of at least 10 characters.");
  return p;
};
const email = (e: string) => {
  const v = e.trim().toLowerCase();
  if (!z.email().safeParse(v).success) throw new Invalid("Enter a valid email address.");
  return v;
};

// The worker type every organization starts with. More (security guards, contractors...) are added in Settings.
export const FIRST_WORKER_TYPE = { name: "Employee", idLabel: "Employee ID", defaultWeeklyLimitMinutes: 40 * 60, portalAccess: true, inPayExport: true };

export async function firstRunSetup(db: Conn, input: { name: string; timezone: string; ownerName: string; email: string; password: string }) {
  if (!(await needsSetup(db))) throw new Forbidden("This organization is already set up.");
  const name = cleanName(input.name, "organization name");
  if (!validTimezone(input.timezone)) throw new Invalid("Pick the time zone.");
  const ownerName = cleanName(input.ownerName, "name");
  const ownerEmail = email(input.email), hash = hashPassword(password(input.password));
  const propertyId = randomUUID();
  await db.transaction(async (tx) => {
    // Checked again inside the transaction, and the marker below can only be created once, so two first runs can't both win.
    if (await tx.first("properties")) throw new Forbidden("This organization is already set up.");
    await tx.insert("jobRuns", { id: "setup", lastAt: Date.now(), ok: true, detail: propertyId });
    await tx.insert("properties", { id: propertyId, name, timezone: input.timezone });
    await tx.insert("users", { id: randomUUID(), propertyId, email: ownerEmail, name: ownerName, role: "owner", passwordHash: hash });
    await tx.insert("workerTypes", { id: randomUUID(), propertyId, ...FIRST_WORKER_TYPE });
    await writeAudit(tx, { kind: "system", propertyId }, "setup", propertyId, { name, timezone: input.timezone, owner: ownerEmail });
  }).catch((e) => { throw e instanceof ConstraintError && /jobRuns/.test(e.message) ? new Forbidden("This organization is already set up.") : e; });
  return propertyId;
}

// ---------- Departments and jobs ----------

export async function listDepartments(db: Conn, actor: Actor) {
  const u = asUser(actor);
  const jobs = await db.find("roles", { eq: { propertyId: u.propertyId }, orderBy: [["name", "asc"]] });
  return (await db.find("departments", { eq: { propertyId: u.propertyId }, orderBy: [["name", "asc"]] }))
    .map((d) => ({ ...d, jobs: jobs.filter((j) => j.departmentId === d.id) }));
}

export async function addDepartment(db: Conn, actor: Actor, raw: string) {
  const u = need(actor, "departments", 2), name = cleanName(raw, "department name");
  return db.transaction(async (tx) => {
    const taken = (await tx.find("departments", { eq: { propertyId: u.propertyId } })).some((d) => d.name.toLowerCase() === name.toLowerCase());
    if (taken) throw new Invalid(`There's already a department called ${name}.`);
    const id = randomUUID();
    await tx.insert("departments", { id, propertyId: u.propertyId, name });
    await writeAudit(tx, u, "department.add", id, { name });
    return id;
  });
}

export async function addJob(db: Conn, actor: Actor, departmentId: string, raw: string) {
  const u = need(actor, "departments", 2), name = cleanName(raw, "job name");
  return db.transaction(async (tx) => {
    const dept = await tx.get("departments", departmentId);
    if (!dept || dept.propertyId !== u.propertyId) throw new Forbidden("Department not found");
    const taken = (await tx.find("roles", { eq: { propertyId: u.propertyId } })).some((r) => r.name.toLowerCase() === name.toLowerCase());
    if (taken) throw new Invalid(`There's already a job called ${name}.`);
    const id = randomUUID();
    await tx.insert("roles", { id, propertyId: u.propertyId, departmentId, name });
    await writeAudit(tx, u, "job.add", id, { name, department: dept.name });
    return id;
  });
}

export async function updateDepartment(db: Conn, actor: Actor, id: string, change: { name?: string; active?: boolean }) {
  const u = need(actor, "departments", 2);
  await db.transaction(async (tx) => {
    const d = await tx.get("departments", id);
    if (!d || d.propertyId !== u.propertyId) throw new Forbidden("Department not found");
    const next = { name: change.name === undefined ? d.name : cleanName(change.name, "department name"), active: change.active ?? d.active };
    await tx.update("departments", id, next);
    await writeAudit(tx, u, "department.update", id, { from: { name: d.name, active: d.active }, to: next });
  });
}

export async function updateJob(db: Conn, actor: Actor, id: string, change: { name?: string; active?: boolean }) {
  const u = need(actor, "departments", 2);
  await db.transaction(async (tx) => {
    const r = await tx.get("roles", id);
    if (!r || r.propertyId !== u.propertyId) throw new Forbidden("Job not found");
    const next = { name: change.name === undefined ? r.name : cleanName(change.name, "job name"), active: change.active ?? r.active };
    await tx.update("roles", id, next);
    await writeAudit(tx, u, "job.update", id, { from: { name: r.name, active: r.active }, to: next });
  });
}

// Removing something nobody ever used deletes it. If past hours used it, it's only hidden, so the records keep its name.
async function removeJobTx(tx: Tx, u: User, id: string) {
  const job = await tx.get("roles", id);
  if (!job || job.propertyId !== u.propertyId) throw new Forbidden("Job not found");
  const holders: Employee[] = [];
  for (const link of await tx.find("employeeRoles", { eq: { roleId: id } })) {
    const e = await tx.get("employees", link.employeeId);
    if (e) holders.push(e);
  }
  const current = holders.filter((h) => h.active).map((h) => `${h.firstName} ${h.lastName}`);
  if (current.length) throw new Invalid(`${current.join(", ")} still ${current.length === 1 ? "has" : "have"} the job ${job.name}. Give them another job first.`);
  const used = holders.length > 0 || !!(await tx.first("punches", { eq: { roleId: id } })) || !!(await tx.first("scheduledShifts", { eq: { roleId: id } }));
  if (used) await tx.update("roles", id, { active: false });
  else await tx.remove("roles", id);
  await writeAudit(tx, u, "job.remove", id, { name: job.name, deleted: !used });
  return !used;
}

export async function removeJob(db: Conn, actor: Actor, id: string) {
  const u = need(actor, "departments", 3);
  return db.transaction((tx) => removeJobTx(tx, u, id));
}

export async function removeDepartment(db: Conn, actor: Actor, id: string) {
  const u = need(actor, "departments", 3);
  return db.transaction(async (tx) => {
    const d = await tx.get("departments", id);
    if (!d || d.propertyId !== u.propertyId) throw new Forbidden("Department not found");
    let unused = true;
    for (const j of await tx.find("roles", { eq: { departmentId: id } })) if (!(await removeJobTx(tx, u, j.id))) unused = false;
    if (unused) await tx.remove("departments", id);
    else await tx.update("departments", id, { active: false });
    await writeAudit(tx, u, "department.remove", id, { name: d.name, deleted: unused });
    return unused;
  });
}

// ---------- Worker types (owner only) ----------

// Employee, Security guard, Contractor... any kind of person who uses the clock. Managers see the list; the owner
// changes it. A type someone has is only hidden when removed, so their records keep its name.
export async function listWorkerTypes(db: Conn, actor: Actor) {
  if (actor.kind !== "user" && actor.kind !== "employee") throw new Forbidden();
  return (await db.find("workerTypes", { eq: { propertyId: actor.propertyId } })).filter((t) => actor.kind !== "user" || seesType(actor, t.id)).sort(byName);
}

const workerTypeInput = z.object({
  name: z.string().trim().min(1, "Enter a name, like Security guard.").max(60, "Keep the name under 60 characters."),
  idLabel: z.string().trim().max(30, "Keep the ID name under 30 characters.").nullish().transform((v) => v || "ID"),
  defaultWeeklyLimitMinutes: z.number("Enter the usual weekly hour limit.").int().min(60, "The weekly limit is between 1 and 60 hours.").max(60 * 60, "The weekly limit is between 1 and 60 hours."),
  portalAccess: z.boolean().default(true),
  inPayExport: z.boolean().default(true),
  external: z.boolean().default(false),
  active: z.boolean().optional(),
});
export type WorkerTypeInput = z.input<typeof workerTypeInput>;

// applyLimit: when the usual weekly limit changes, the active people of this type who had the old usual limit get the new one
// (a limit set by hand for someone stays). Each is logged like an edit of that person.
export async function saveWorkerType(db: Conn, actor: Actor, id: string | null, input: WorkerTypeInput, applyLimit = false) {
  const u = need(actor, "settings", 2);
  const p = workerTypeInput.safeParse(input);
  if (!p.success) throw new Invalid(p.error.issues[0].message);
  if (id && !seesType(u, id)) throw new Forbidden("Worker type not found"); // not one they look after
  return db.transaction(async (tx) => {
    const all = await tx.find("workerTypes", { eq: { propertyId: u.propertyId } });
    const before = id ? all.find((t) => t.id === id) : null;
    if (id && !before) throw new Forbidden("Worker type not found");
    if (all.some((t) => t.id !== id && t.name.toLowerCase() === p.data.name.toLowerCase())) throw new Invalid(`There's already a worker type called ${p.data.name}.`);
    const active = p.data.active ?? before?.active ?? true;
    if (before?.active && !active && !all.some((t) => t.id !== id && t.active)) throw new Invalid("Keep at least one worker type turned on.");
    // External people only clock in and out, so they never get the portal or the payroll file.
    const row = { ...p.data, ...(p.data.external && { portalAccess: false, inPayExport: false }), active };
    const typeId = id ?? randomUUID();
    const was = before && { name: before.name, idLabel: before.idLabel, defaultWeeklyLimitMinutes: before.defaultWeeklyLimitMinutes, portalAccess: before.portalAccess, inPayExport: before.inPayExport, external: !!before.external, active: before.active };
    if (was && (Object.keys(row) as (keyof typeof row)[]).every((k) => was[k] === row[k])) return typeId; // unchanged: nothing to save or log
    if (before) await tx.update("workerTypes", typeId, row);
    else await tx.insert("workerTypes", { id: typeId, propertyId: u.propertyId, ...row });
    await writeAudit(tx, u, before ? "worker_type.update" : "worker_type.add", typeId, before ? { from: was, to: row } : row);
    const [from, to] = [before?.defaultWeeklyLimitMinutes, row.defaultWeeklyLimitMinutes];
    if (applyLimit && before && from !== to) for (const e of await tx.find("employees", { eq: { workerTypeId: typeId } })) {
      if (!e.active || e.weeklyLimitMinutes !== from) continue;
      await tx.update("employees", e.id, { weeklyLimitMinutes: to });
      await writeAudit(tx, u, "employee.update", e.id, { weeklyLimitMinutes: [from, to], because: `${row.name}'s usual weekly limit changed` });
    }
    return typeId;
  });
}

// Deleted if nobody ever had it; otherwise turned off (it leaves the lists for new people, existing people keep it).
export async function removeWorkerType(db: Conn, actor: Actor, id: string) {
  const u = need(actor, "settings", 3);
  return db.transaction(async (tx) => {
    const all = await tx.find("workerTypes", { eq: { propertyId: u.propertyId } });
    const t = all.find((x) => x.id === id);
    if (!t) throw new Forbidden("Worker type not found");
    if (t.active && !all.some((x) => x.id !== id && x.active)) throw new Invalid("Keep at least one worker type turned on.");
    const holders = await tx.find("employees", { eq: { workerTypeId: id } });
    const current = holders.filter((e) => e.active);
    if (current.length) throw new Invalid(`${current.length} ${current.length === 1 ? "person is" : "people are"} still ${t.name}. Change their worker type first.`);
    const used = holders.length > 0;
    if (used) await tx.update("workerTypes", id, { active: false });
    else await tx.remove("workerTypes", id);
    await writeAudit(tx, u, "worker_type.remove", id, { name: t.name, deleted: !used });
    return !used;
  });
}

// The type a new person gets when none is picked: the oldest active one (Employee in a new organization).
async function defaultWorkerType(tx: Conn, propertyId: string) {
  return (await tx.find("workerTypes", { eq: { propertyId, active: true } })).sort((a, b) => a.createdAt - b.createdAt)[0] ?? null;
}

// A type from this organization's list, turned on. Organizations set up before worker types existed may have none: then null is fine.
async function checkWorkerType(tx: Conn, propertyId: string, workerTypeId: string | null, keep?: string | null): Promise<WorkerType | null> {
  if (!workerTypeId) {
    const fallback = await defaultWorkerType(tx, propertyId);
    return fallback;
  }
  const t = await tx.get("workerTypes", workerTypeId);
  if (!t || t.propertyId !== propertyId) throw new Invalid("Pick a worker type from the list.");
  if (!t.active && t.id !== keep) throw new Invalid(`${t.name} is turned off. Pick another worker type.`);
  return t;
}

// ---------- PINs ----------

// Repeated digits (1111) and straight runs (1234, 9876) are the first things anyone tries.
export function isWeakPin(pin: string) {
  const d = [...pin].map(Number);
  const run = (step: number) => d.every((x, i) => i === 0 || x === (d[i - 1] + step + 10) % 10);
  return run(0) || run(1) || run(-1);
}

async function pinTaken(tx: Conn, propertyId: string, pin: string, exceptId?: string) {
  const row = await tx.first("employees", { eq: { propertyId, pinHmac: pinHmac(pin) } });
  return !!row && row.id !== exceptId;
}

// A PIN the manager chose (checked), or a random unused one.
async function choosePin(tx: Conn, propertyId: string, wanted?: string | null, exceptId?: string, avoid = new Set<string>()) {
  if (wanted) {
    if (!isValidPin(wanted)) throw new Invalid("A PIN is 4 to 6 digits.");
    if (isWeakPin(wanted)) throw new Invalid("That PIN is too easy to guess. Avoid repeated digits and runs like 1234.");
    if (avoid.has(wanted) || (await pinTaken(tx, propertyId, wanted, exceptId))) throw new Invalid("Someone else already uses that PIN. Pick another.");
    return wanted;
  }
  for (let i = 0; i < 500; i++) {
    const len = i < 400 ? 4 : 5; // 4 digits unless they're running out
    const pin = String(randomInt(0, 10 ** len)).padStart(len, "0");
    if (!isWeakPin(pin) && !avoid.has(pin) && !(await pinTaken(tx, propertyId, pin))) return pin; // not even their own: a reset has to change it
  }
  throw new Error("Couldn't find a free PIN.");
}

// ---------- People (employees) ----------

const person = z.object({
  firstName: z.string().trim().min(1, "Enter a first name.").max(60),
  lastName: z.string().trim().min(1, "Enter a last name.").max(60),
  payrollId: z.string().trim().max(30).nullish().transform((v) => v || null),
  phone: z.string().trim().max(30).nullish().transform((v) => v || null),
  email: z.string().trim().toLowerCase().max(200).nullish().transform((v) => v || null)
    .refine((v) => !v || z.email().safeParse(v).success, "Enter a valid email address."),
  locationId: z.string().max(100).nullish().transform((v) => v || null),
  workerTypeId: z.string().max(100).nullish().transform((v) => v || null), // empty: the default type
  // Empty: the worker type's usual limit for someone new, or what they had for someone existing.
  weeklyLimitMinutes: z.number("Enter the weekly hour limit.").int().min(60, "The weekly limit is between 1 and 60 hours.").max(60 * 60, "The weekly limit is between 1 and 60 hours.").optional(),
});
export type Person = z.input<typeof person>;
export type Job = { roleId: string; rateCents: number; isPrimary?: boolean };

function parsePerson(input: Person) {
  const p = person.safeParse(input);
  if (!p.success) throw new Invalid(p.error.issues[0].message);
  return p.data;
}

async function checkPayrollId(tx: Conn, propertyId: string, payrollId: string | null, exceptId?: string) {
  if (!payrollId) return;
  const other = await tx.first("employees", { eq: { propertyId, payrollId } });
  if (other && other.id !== exceptId) throw new Invalid(`ID ${payrollId} already belongs to ${other.firstName} ${other.lastName}.`);
}

// One email, one person: sign-in finds people by email, staff and workers alike.
async function checkEmail(tx: Conn, mail: string | null, exceptId?: string) {
  if (!mail) return;
  const other = (await tx.first("employees", { eq: { email: mail } })) ?? (await tx.first("users", { eq: { email: mail } }));
  if (other && other.id !== exceptId) throw new Invalid(`${mail} already belongs to someone else.`);
}

// Once an organization has locations, every person belongs to one of them.
export async function checkLocation(tx: Conn, propertyId: string, locationId: string | null) {
  const list = await tx.find("locations", { eq: { propertyId } });
  if (!list.length && !locationId) return;
  if (!locationId) throw new Invalid("Pick a location.");
  if (!list.some((c) => c.id === locationId)) throw new Invalid("Pick a location from the list.");
}

// held: jobs the person has already. They may keep one that's since been turned off (its rate is still what payroll uses), but
// a turned-off job can't be given to anyone new.
async function checkJobs(tx: Conn, propertyId: string, jobs: Job[], held = new Set<string>()) {
  if (!jobs.length) throw new Invalid("Give them at least one job.");
  if (new Set(jobs.map((j) => j.roleId)).size !== jobs.length) throw new Invalid("The same job is listed twice.");
  const valid = new Set((await tx.find("roles", { eq: { propertyId } })).filter((r) => r.active || held.has(r.id)).map((r) => r.id));
  for (const j of jobs) {
    if (!valid.has(j.roleId)) throw new Invalid("Pick a job from the list.");
    if (!Number.isInteger(j.rateCents) || j.rateCents < 0 || j.rateCents > 100_000) throw new Invalid("Enter a pay rate between $0 and $1,000 an hour.");
  }
  const primary = jobs.findIndex((j) => j.isPrimary);
  return jobs.map((j, i) => ({ roleId: j.roleId, rateCents: j.rateCents, isPrimary: i === (primary < 0 ? 0 : primary) }));
}

const jobNames = async (tx: Conn, propertyId: string, jobs: { roleId: string; rateCents: number; isPrimary?: boolean }[]) => {
  const names = new Map((await tx.find("roles", { eq: { propertyId } })).map((r) => [r.id, r.name]));
  return jobs.map((j) => ({ job: names.get(j.roleId), rateCents: j.rateCents, primary: !!j.isPrimary }));
};

async function insertEmployee(tx: Tx, u: User, p: ReturnType<typeof parsePerson>, jobs: Job[], wantedPin?: string | null, avoidPins?: Set<string>) {
  await checkPayrollId(tx, u.propertyId, p.payrollId);
  await checkEmail(tx, p.email);
  await checkLocation(tx, u.propertyId, p.locationId);
  const type = await checkWorkerType(tx, u.propertyId, p.workerTypeId);
  if (!seesType(u, type?.id ?? null)) throw new Invalid("Pick a worker type you look after.");
  const checked = await checkJobs(tx, u.propertyId, jobs);
  const pin = await choosePin(tx, u.propertyId, wantedPin, undefined, avoidPins);
  const id = randomUUID();
  const weeklyLimitMinutes = p.weeklyLimitMinutes ?? type?.defaultWeeklyLimitMinutes ?? 40 * 60;
  await tx.insert("employees", { id, propertyId: u.propertyId, ...p, workerTypeId: type?.id ?? null, weeklyLimitMinutes, pinHmac: pinHmac(pin) });
  for (const j of checked) await tx.insert("employeeRoles", { id: `${id}_${j.roleId}`, propertyId: u.propertyId, employeeId: id, ...j });
  await writeAudit(tx, u, "employee.add", id, { name: `${p.firstName} ${p.lastName}`, payrollId: p.payrollId, email: p.email, workerType: type?.name ?? null, jobs: await jobNames(tx, u.propertyId, checked) });
  return { id, pin };
}

// Returns the PIN once, to hand to the person. It can't be shown again (only its keyed hash is kept).
export async function createEmployee(db: Conn, actor: Actor, input: Person, jobs: Job[], pin?: string | null) {
  const u = need(actor, "people", 2), p = parsePerson(input);
  if (!p.locationId) throw new Invalid("Pick a location.");
  return db.transaction((tx) => insertEmployee(tx, u, p, jobs, pin));
}

async function ownEmployee(tx: Conn, u: User, id: string) {
  const e = await tx.get("employees", id);
  if (!e || e.propertyId !== u.propertyId || !seesType(u, e.workerTypeId)) throw new Forbidden("Person not found");
  return e;
}

export async function getEmployee(db: Conn, actor: Actor, id: string) {
  const u = need(actor, "people", 1);
  const { pinHmac: _, ...e } = await ownEmployee(db, u, id);
  const roles = new Map((await db.find("roles", { eq: { propertyId: u.propertyId } })).map((r) => [r.id, r.name]));
  const jobs = (await db.find("employeeRoles", { eq: { employeeId: id } }))
    .map((l) => ({ roleId: l.roleId, rateCents: l.rateCents, isPrimary: l.isPrimary, name: roles.get(l.roleId) ?? "" }))
    .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
  return { ...e, jobs };
}

// Everyone's jobs with names and departments, in one go.
export async function jobsByEmployee(db: Conn, propertyId: string) {
  const [links, roles, departments] = await Promise.all([
    db.find("employeeRoles", { eq: { propertyId } }), db.find("roles", { eq: { propertyId } }), db.find("departments", { eq: { propertyId } }),
  ]);
  const role = new Map(roles.map((r) => [r.id, r])), dept = new Map(departments.map((d) => [d.id, d.name]));
  return links.flatMap((l: EmployeeRole) => {
    const r = role.get(l.roleId);
    return r ? [{ employeeId: l.employeeId, roleId: r.id, name: r.name, department: dept.get(r.departmentId) ?? "", rateCents: l.rateCents, isPrimary: l.isPrimary }] : [];
  }).sort(byName);
}

// locationId narrows the list to some locations (the location filter on manager screens), workerTypeId to some kinds of worker.
export async function listEmployeesAdmin(db: Conn, actor: Actor, locationId?: Filter, workerTypeId?: Filter) {
  const u = asUser(actor), location = queryId(locationId), type = queryId(workerTypeId);
  const locationNames = new Map((await db.find("locations", { eq: { propertyId: u.propertyId } })).map((c) => [c.id, c.name]));
  const types = new Map((await db.find("workerTypes", { eq: { propertyId: u.propertyId } })).map((t) => [t.id, t]));
  const jobs = await jobsByEmployee(db, u.propertyId);
  return (await db.find("employees", { eq: { propertyId: u.propertyId, ...(location && { locationId: location }), ...(type && { workerTypeId: type }) }, orderBy: [["lastName", "asc"], ["firstName", "asc"]] }))
    .filter((e) => seesType(u, e.workerTypeId) && inFilter(locationId, e.locationId) && inFilter(workerTypeId, e.workerTypeId))
    .map((e) => ({
      id: e.id, firstName: e.firstName, lastName: e.lastName, payrollId: e.payrollId, email: e.email, weeklyLimitMinutes: e.weeklyLimitMinutes, active: e.active, locationId: e.locationId,
      workerTypeId: e.workerTypeId, workerType: types.get(e.workerTypeId ?? "")?.name ?? "", idLabel: types.get(e.workerTypeId ?? "")?.idLabel ?? "ID",
      external: !!types.get(e.workerTypeId ?? "")?.external,
      location: locationNames.get(e.locationId ?? "") ?? "", jobs: jobs.filter((j) => j.employeeId === e.id).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary)),
    }));
}

export async function updateEmployee(db: Conn, actor: Actor, id: string, input: Person) {
  const u = need(actor, "people", 2), p = parsePerson(input);
  await db.transaction(async (tx) => {
    const before = await ownEmployee(tx, u, id);
    await checkPayrollId(tx, u.propertyId, p.payrollId, id);
    await checkEmail(tx, p.email, id);
    await checkLocation(tx, u.propertyId, p.locationId);
    const type = await checkWorkerType(tx, u.propertyId, p.workerTypeId ?? before.workerTypeId, before.workerTypeId);
    if (!seesType(u, type?.id ?? null)) throw new Invalid("Pick a worker type you look after.");
    const next = { ...p, workerTypeId: type?.id ?? null, weeklyLimitMinutes: p.weeklyLimitMinutes ?? before.weeklyLimitMinutes };
    const changes = Object.fromEntries((Object.keys(next) as (keyof typeof next)[]).filter((k) => before[k] !== next[k]).map((k) => [k, [before[k], next[k]]]));
    if (!Object.keys(changes).length) return; // nothing to save or log
    await tx.update("employees", id, next);
    if (before.email !== next.email) await endSessions(tx, { employeeId: id }); // the old account is signed out
    await writeAudit(tx, u, "employee.update", id, changes);
  });
}

export async function setJobs(db: Conn, actor: Actor, id: string, jobs: Job[]) {
  const u = need(actor, "people", 2);
  await db.transaction(async (tx) => {
    await ownEmployee(tx, u, id);
    const before = await tx.find("employeeRoles", { eq: { employeeId: id } });
    const checked = await checkJobs(tx, u.propertyId, jobs, new Set(before.map((b) => b.roleId)));
    const key = (js: { roleId: string; rateCents: number; isPrimary?: boolean }[]) => js.map((j) => `${j.roleId}:${j.rateCents}:${!!j.isPrimary}`).sort().join();
    if (key(before) === key(checked)) return; // unchanged: nothing to save or log
    for (const b of before) await tx.remove("employeeRoles", b.id);
    for (const j of checked) await tx.insert("employeeRoles", { id: `${id}_${j.roleId}`, propertyId: u.propertyId, employeeId: id, ...j });
    await writeAudit(tx, u, "employee.jobs", id, { from: await jobNames(tx, u.propertyId, before), to: await jobNames(tx, u.propertyId, checked) });
  });
}

// The Edit page's one Save: details, then jobs and pay, all or nothing (each logged as on its own).
export async function saveEmployee(db: Conn, actor: Actor, id: string, input: Person, jobs: Job[]) {
  await db.transaction(async (tx) => { await updateEmployee(tx, actor, id, input); await setJobs(tx, actor, id, jobs); });
}

export async function resetPin(db: Conn, actor: Actor, id: string, wanted?: string | null) {
  const u = need(actor, "people", 2);
  return db.transaction(async (tx) => {
    await ownEmployee(tx, u, id);
    const pin = await choosePin(tx, u.propertyId, wanted, id);
    await tx.update("employees", id, { pinHmac: pinHmac(pin) });
    await writeAudit(tx, u, "employee.pin_reset", id); // never the PIN itself
    return pin;
  });
}

// Added by mistake (nothing recorded yet): really deleted. Otherwise access ends now and they leave every list,
// but their hours stay: time records are never deleted. Returns true when nothing is left.
export async function deleteEmployee(db: Conn, actor: Actor, id: string, now = Date.now()) {
  const u = need(actor, "people", 3);
  return db.transaction(async (tx) => {
    const e = await ownEmployee(tx, u, id);
    if (!e.active) throw new Invalid("This person was already deleted.");
    if ((await employeeState(tx, u.propertyId, id, now)).state !== "out") throw new Invalid(`${e.firstName} is clocked in right now. Clock them out first.`);
    const recorded = !!(await tx.first("punches", { eq: { employeeId: id } })) || !!(await tx.first("correctionRequests", { eq: { employeeId: id } }))
      || !!(await tx.first("alerts", { eq: { employeeId: id } }));
    await endSessions(tx, { employeeId: id }); // signed out everywhere
    for (const s of await tx.find("scheduledShifts", { eq: { employeeId: id } })) if (!recorded || s.startAt > now) await tx.remove("scheduledShifts", s.id);
    if (recorded) await tx.update("employees", id, { active: false, deactivatedAt: now, email: null });
    else {
      for (const l of await tx.find("employeeRoles", { eq: { employeeId: id } })) await tx.remove("employeeRoles", l.id);
      await tx.remove("employees", id);
    }
    await writeAudit(tx, u, "employee.delete", id, { name: `${e.firstName} ${e.lastName}`, keptHours: recorded });
    return !recorded;
  });
}

// Their PIN works again. Their email was cleared, so a manager adds it again to give portal access.
export async function restoreEmployee(db: Conn, actor: Actor, id: string) {
  const u = need(actor, "people", 2);
  await db.transaction(async (tx) => {
    await ownEmployee(tx, u, id);
    await tx.update("employees", id, { active: true, deactivatedAt: null });
    await writeAudit(tx, u, "employee.restore", id);
  });
}

// ---------- Import from a spreadsheet ----------

const REQUIRED: Column[] = ["first_name", "last_name", "employee_id", "job", "rate"];

// The PIN someone imported gets: their phone's last 4 digits. Null if it has fewer (an extension doesn't count).
const phonePin = (phone: string | null) => phone?.replace(/\s*(x|ext).*$/i, "").replace(/\D/g, "").match(/\d{4}$/)?.[0] ?? null;

type ImportLine = { line: number; firstName: string; lastName: string; payrollId: string; location: string; email: string; phone: string; job: string; rate: string; errors: string[] };
// Picked on the page, for everyone in a file that has no such column. A column with an empty cell is still a problem to fix.
export type ImportDefaults = { location?: string; job?: string; rate?: string };
// Where the PIN came from. "random" with a phone: its last 4 digits were taken or too easy to guess.
type Imported = { name: string; payrollId: string; pin: string; from: "file" | "phone" | "random"; phone: boolean };

// One row per person per job (two jobs = two rows with the same employee_id). Nothing is saved
// unless every row is valid; `commit: false` only checks, for the preview. An optional "type" column picks the
// worker type by name (empty: the default type). `text` is CSV; an Excel file is turned into it by the page (lib/xlsx-read.ts).
export async function importEmployees(db: Conn, actor: Actor, text: string, commit: boolean, defaults: ImportDefaults = {}) {
  const u = need(actor, "people", 2);
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Invalid("The file has no people in it. The first row should be the column names.");
  const header = rows[0].map(columnOf);
  const given = (c: Column) => defaults[c as keyof ImportDefaults]?.trim() ?? "";
  const missing = REQUIRED.filter((c) => !header.includes(c) && !given(c));
  if (missing.length) throw new Invalid(`Still missing: ${missing.map((c) => COLUMNS[c]).join(", ")}.`);
  const col = (r: string[], name: Column) => (header.includes(name) ? (r[header.indexOf(name)] ?? "").trim() : given(name));

  const jobs = new Map((await db.find("roles", { eq: { propertyId: u.propertyId, active: true } })).map((r) => [r.name.toLowerCase(), r]));
  const jobList = [...jobs.values()].map((r) => r.name).join(", ");
  const locationList = await db.find("locations", { eq: { propertyId: u.propertyId } });
  const locationByName = new Map(locationList.map((c) => [c.name.toLowerCase(), c]));
  const typeList = (await db.find("workerTypes", { eq: { propertyId: u.propertyId, active: true } }));
  const typeByName = new Map(typeList.map((t) => [t.name.toLowerCase(), t]));
  const existing = new Set((await db.find("employees", { eq: { propertyId: u.propertyId } })).map((e) => e.payrollId));

  const people = new Map<string, { firstName: string; lastName: string; locationId: string | null; workerTypeId: string | null; phone: string | null; email: string | null; weeklyLimitMinutes: number | undefined; pin: string | null; jobs: Job[]; lines: ImportLine[] }>();
  const pinsInFile = new Map<string, string>(), emailsInFile = new Map<string, string>();
  const lines: ImportLine[] = [];
  for (const [i, r] of rows.slice(1).entries()) {
    const l: ImportLine = { line: i + 2, firstName: col(r, "first_name"), lastName: col(r, "last_name"), payrollId: col(r, "employee_id"), location: col(r, "location"), email: col(r, "email"), phone: col(r, "phone"), job: col(r, "job"), rate: col(r, "rate"), errors: [] };
    const phone = col(r, "phone") || null, pin = col(r, "pin") || null, mail = col(r, "email").toLowerCase() || null, weekly = col(r, "weekly_hours");
    for (const c of REQUIRED) if (!col(r, c)) l.errors.push(`${COLUMNS[c]} is empty`);
    const locationName = col(r, "location"), location = locationByName.get(locationName.toLowerCase());
    if (locationList.length && !locationName) l.errors.push(`location is empty (locations: ${locationList.map((c) => c.name).join(", ")})`);
    else if (locationName && !location) l.errors.push(`no location called "${locationName}" (locations: ${locationList.map((c) => c.name).join(", ") || "none yet"})`);
    const typeName = col(r, "type"), type = typeByName.get(typeName.toLowerCase());
    if (typeName && !type) l.errors.push(`no worker type called "${typeName}" (types: ${typeList.map((t) => t.name).join(", ") || "none yet"})`);
    const role = jobs.get(l.job.toLowerCase());
    if (l.job && !role) l.errors.push(`no job called "${l.job}" (jobs: ${jobList || "none yet"})`);
    const rate = /^\$?\d{1,4}(\.\d{1,2})?$/.test(l.rate) ? Math.round(Number(l.rate.replace("$", "")) * 100) : null;
    if (l.rate && rate === null) l.errors.push(`rate "${l.rate}" isn't a dollar amount like 18.50`);
    if (l.payrollId && existing.has(l.payrollId)) l.errors.push(`ID ${l.payrollId} already exists`);
    if (weekly && !(Number(weekly) >= 1 && Number(weekly) <= 60)) l.errors.push(`weekly hours "${weekly}" isn't a number from 1 to 60`);
    if (mail) {
      if (!z.email().safeParse(mail).success) l.errors.push(`"${mail}" isn't an email address`);
      else if ((emailsInFile.get(mail) ?? l.payrollId) !== l.payrollId) l.errors.push(`${mail} is on two people`);
      else { emailsInFile.set(mail, l.payrollId); try { await checkEmail(db, mail); } catch (e) { l.errors.push((e as Error).message); } }
    }
    if (pin) {
      if (!isValidPin(pin)) l.errors.push("PIN must be 4 to 6 digits");
      else if (isWeakPin(pin)) l.errors.push("PIN is too easy to guess");
      else if ((await pinTaken(db, u.propertyId, pin)) || (pinsInFile.has(pin) && pinsInFile.get(pin) !== l.payrollId)) l.errors.push("PIN is already used");
      else pinsInFile.set(pin, l.payrollId);
    }
    if (l.payrollId) {
      const p = people.get(l.payrollId) ?? { firstName: l.firstName, lastName: l.lastName, locationId: location?.id ?? null, workerTypeId: type?.id ?? null, phone, pin, email: mail, weeklyLimitMinutes: weekly ? Math.round(Number(weekly) * 60) : undefined, jobs: [], lines: [] };
      if (p.firstName !== l.firstName || p.lastName !== l.lastName) l.errors.push(`ID ${l.payrollId} has a different name on another row`);
      if (location && p.locationId !== location.id) l.errors.push(`ID ${l.payrollId} has a different location on another row`);
      if (type && p.workerTypeId !== type.id) l.errors.push(`ID ${l.payrollId} has a different worker type on another row`);
      if (role && p.jobs.some((j) => j.roleId === role.id)) l.errors.push(`${role.name} is listed twice for this person`);
      if (role && rate !== null) p.jobs.push({ roleId: role.id, rateCents: rate, isPrimary: p.jobs.length === 0 });
      p.pin ??= pin;
      p.email ??= mail;
      p.phone ??= phone;
      p.lines.push(l);
      people.set(l.payrollId, p);
    }
    lines.push(l);
  }

  const ok = lines.every((l) => l.errors.length === 0);
  if (!commit || !ok) return { ok, lines, count: people.size, created: [] as Imported[] };

  // After every PIN in the file is known, so those win. The kiosk tells people apart by PIN alone: a taken one can't be given twice.
  const fromPhone = new Set<string>();
  for (const [id, p] of people) {
    const pin = p.pin ? null : phonePin(p.phone);
    if (!pin || isWeakPin(pin) || pinsInFile.has(pin) || (await pinTaken(db, u.propertyId, pin))) continue;
    pinsInFile.set(pin, id);
    fromPhone.add(id);
    p.pin = pin;
  }

  const created = await db.transaction(async (tx) => {
    // PINs chosen in this import: queries in a transaction don't see its own new people yet, so they're tracked here.
    const used = new Set([...people.values()].map((p) => p.pin).filter((p): p is string => !!p));
    const out: Imported[] = [];
    for (const [payrollId, p] of people) {
      const others = new Set([...used].filter((x) => x !== p.pin));
      const { pin } = await insertEmployee(tx, u, parsePerson({ firstName: p.firstName, lastName: p.lastName, payrollId, locationId: p.locationId, workerTypeId: p.workerTypeId, phone: p.phone, email: p.email, weeklyLimitMinutes: p.weeklyLimitMinutes }), p.jobs, p.pin, others);
      used.add(pin);
      out.push({ name: `${p.firstName} ${p.lastName}`, payrollId, pin, from: fromPhone.has(payrollId) ? "phone" : p.pin ? "file" : "random", phone: !!p.phone });
    }
    await writeAudit(tx, u, "employee.import", null, { count: out.length });
    return out;
  });
  return { ok, lines, count: created.length, created };
}

// ---------- Locations ----------

export async function listLocations(db: Conn, actor: Actor) {
  if (actor.kind !== "user" && actor.kind !== "employee") throw new Forbidden();
  return db.find("locations", { eq: { propertyId: actor.propertyId }, orderBy: [["name", "asc"]] });
}

const locationInput = z.object({
  name: z.string().trim().min(1, "Enter a location name.").max(60),
});

// Owner only.
export async function saveLocation(db: Conn, actor: Actor, id: string | null, input: z.input<typeof locationInput>) {
  const u = need(actor, "settings", 2);
  const p = locationInput.safeParse(input);
  if (!p.success) throw new Invalid(p.error.issues[0].message);
  return db.transaction(async (tx) => {
    const all = await tx.find("locations", { eq: { propertyId: u.propertyId } });
    const before = id ? all.find((c) => c.id === id) : null;
    if (id && !before) throw new Forbidden("Location not found");
    if (all.some((c) => c.id !== id && c.name.toLowerCase() === p.data.name.toLowerCase())) throw new Invalid(`There's already a location called ${p.data.name}.`);
    const locationId = id ?? randomUUID();
    if (before?.name === p.data.name) return locationId; // unchanged
    if (before) await tx.update("locations", locationId, p.data);
    else await tx.insert("locations", { id: locationId, propertyId: u.propertyId, ...p.data });
    await writeAudit(tx, u, before ? "location.update" : "location.add", locationId, before ? { from: { name: before.name }, to: p.data } : p.data);
    return locationId;
  });
}

// ---------- Kiosks ----------

const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L
const SETUP_MS = 30 * 60_000;
const normalizeCode = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, "");
const formatCode = (c: string) => `${c.slice(0, 4)}-${c.slice(4)}`;

async function issueCode(tx: Conn, id: string, now: number) {
  const code = Array.from({ length: 8 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join("");
  await tx.update("kioskDevices", id, { setupCodeHash: sha256(code), setupExpiresAt: now + SETUP_MS });
  return { code: formatCode(code), expiresAt: now + SETUP_MS };
}

export async function listKiosks(db: Conn, actor: Actor, now = Date.now()) {
  const u = need(actor, "kiosks", 1);
  return (await db.find("kioskDevices", { eq: { propertyId: u.propertyId }, orderBy: [["name", "asc"]] }))
    .map((k) => ({ id: k.id, name: k.name, createdAt: k.createdAt, lastSeenAt: k.lastSeenAt, revokedAt: k.revokedAt, setupExpiresAt: k.setupExpiresAt,
      waitingForSetup: !!k.setupExpiresAt && k.setupExpiresAt > now }));
}

// A new kiosk gets a short code to type on the iPad. Its real token is only created when the code is used.
export async function addKiosk(db: Conn, actor: Actor, raw: string, now = Date.now()) {
  const u = need(actor, "kiosks", 2), name = cleanName(raw, "kiosk name");
  const id = randomUUID();
  return db.transaction(async (tx) => {
    await tx.insert("kioskDevices", { id, propertyId: u.propertyId, name, tokenHash: sha256(newToken()) });
    await writeAudit(tx, u, "kiosk.add", id, { name });
    return { id, ...(await issueCode(tx, id, now)) };
  });
}

// For re-pairing (e.g. Safari's data was cleared). The old token stops working once the new code is used.
export async function newSetupCode(db: Conn, actor: Actor, id: string, now = Date.now()) {
  const u = need(actor, "kiosks", 2);
  return db.transaction(async (tx) => {
    const k = await tx.get("kioskDevices", id);
    if (!k || k.propertyId !== u.propertyId || k.revokedAt) throw new Forbidden("Kiosk not found");
    await writeAudit(tx, u, "kiosk.setup_code", id);
    return issueCode(tx, id, now);
  });
}

export async function revokeKiosk(db: Conn, actor: Actor, id: string, now = Date.now()) {
  const u = need(actor, "kiosks", 3);
  await db.transaction(async (tx) => {
    const k = await tx.get("kioskDevices", id);
    if (!k || k.propertyId !== u.propertyId) throw new Forbidden("Kiosk not found");
    await tx.update("kioskDevices", id, { revokedAt: now, setupCodeHash: null, setupExpiresAt: null });
    await writeAudit(tx, u, "kiosk.revoke", id, { name: k.name });
  });
}

// The iPad sends the code; it gets a fresh long-lived token (stored as a cookie). One use only.
export async function redeemSetupCode(db: Conn, code: string, now = Date.now()) {
  const hash = sha256(normalizeCode(code));
  return db.transaction(async (tx) => {
    const k = (await tx.find("kioskDevices", { eq: { setupCodeHash: hash } })).find((d) => (d.setupExpiresAt ?? 0) > now && d.revokedAt === null);
    if (!k) return null;
    const token = newToken();
    await tx.update("kioskDevices", k.id, { tokenHash: sha256(token), setupCodeHash: null, setupExpiresAt: null, failedPins: 0, lockedUntil: null });
    await writeAudit(tx, { kind: "kiosk", deviceId: k.id, propertyId: k.propertyId }, "kiosk.register", k.id, { name: k.name });
    return { token, name: k.name };
  });
}

// ---------- Settings, staff and access ----------

// The Settings page's names for each rule, so an error says which field it's about.
const SETTING_LABELS: Record<string, string> = {
  workweekStartDay: "Week starts on", weeklyOvertimeAfterMinutes: "Weekly overtime after", dailyOvertimeAfterMinutes: "Daily overtime after",
  dailyDoubleTimeAfterMinutes: "Double time after", roundingMinutes: "Round punches to", longShiftMinutes: "Flag shifts longer than",
  alertAfterMinutes: "Alert managers after", autoClockOutMinutes: "Clock out automatically after", photoRetentionDays: "Keep punch photos",
  screensaverAfterSeconds: "Start the screensaver after",
};

export async function updateSettings(db: Conn, actor: Actor, input: { name: string; timezone: string; settings: unknown }) {
  const u = need(actor, "settings", 2);
  const name = cleanName(input.name, "organization name");
  if (!validTimezone(input.timezone)) throw new Invalid("Pick a valid time zone.");
  const parsed = settingsSchema.safeParse(input.settings);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const why = { too_small: issue.code === "too_small" && issue.inclusive ? `must be ${issue.minimum} or more` : "must be more than 0", too_big: "is too large", invalid_type: "enter a number" }[issue.code as string] ?? "pick one from the list";
    throw new Invalid(`${SETTING_LABELS[String(issue.path[0])] ?? "Settings"}: ${why}.`);
  }
  await db.transaction(async (tx) => {
    const before = await getProperty(tx, u.propertyId);
    await tx.update("properties", u.propertyId, { name, timezone: input.timezone, settings: parsed.data });
    const was: Record<string, unknown> = { name: before.name, timezone: before.timezone, ...before.settings };
    const now: Record<string, unknown> = { name, timezone: input.timezone, ...parsed.data };
    const changes = Object.fromEntries(Object.keys(now).filter((k) => JSON.stringify(was[k]) !== JSON.stringify(now[k])).map((k) => [k, [was[k], now[k]]]));
    if (Object.keys(changes).length) await writeAudit(tx, u, "settings.update", u.propertyId, changes);
  });
}

// The Settings page's one Save: locations, worker types and the organization's rules, all or nothing. Each change is checked and
// logged as on its own. `was`: each part as the page showed it. A part left as it was is skipped, so a page opened a while ago
// never undoes someone else's newer change; a part edited here that someone else has changed since is refused.
type Was = Record<string, unknown>;
export type SettingsPage = {
  organization: Parameters<typeof updateSettings>[2] & { was?: Was | null };
  locations: { id: string | null; name: string; was?: string | null }[];
  types: { id: string | null; input: WorkerTypeInput; applyLimit: boolean; was?: Was | null }[];
};
export const typeFields = (t: { name: string; idLabel: string; defaultWeeklyLimitMinutes: number; portalAccess: boolean; inPayExport: boolean; external?: boolean }) =>
  ({ name: t.name, idLabel: t.idLabel, defaultWeeklyLimitMinutes: t.defaultWeeklyLimitMinutes, portalAccess: t.portalAccess, inPayExport: t.inPayExport, external: !!t.external });
const same = (a: Was, b: Was) => Object.keys({ ...a, ...b }).every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
const changedSince = (what: string) => new Invalid(`Someone else changed ${what} since you opened Settings. Reload and try again.`);

export async function saveSettingsPage(db: Conn, actor: Actor, page: SettingsPage) {
  const u = need(actor, "settings", 2);
  await db.transaction(async (tx) => {
    for (const c of page.locations) {
      if (c.id && typeof c.was === "string") {
        if (c.name.trim() === c.was) continue;
        if ((await tx.get("locations", c.id))?.name !== c.was) throw changedSince(c.was);
      }
      await saveLocation(tx, actor, c.id, { name: c.name });
    }
    for (const t of page.types) {
      if (t.id && t.was) {
        const p = workerTypeInput.safeParse(t.input);
        if (p.success && same(typeFields(p.data), t.was)) continue;
        const now = await tx.get("workerTypes", t.id);
        if (now && !same(typeFields(now), t.was)) throw changedSince(String(t.was.name));
      }
      await saveWorkerType(tx, actor, t.id, t.input, t.applyLimit);
    }
    const { was, ...organization } = page.organization;
    if (was) {
      const p = settingsSchema.safeParse(organization.settings);
      const shown = (x: { name: string; timezone: string; settings: unknown }) => ({ name: x.name.trim(), timezone: x.timezone, ...(x.settings as Was) });
      if (p.success && same(shown({ ...organization, settings: p.data }), shown(was as never))) return;
      if (!same(shown(await getProperty(tx, u.propertyId)), shown(was as never))) throw changedSince("the organization's rules");
    }
    await updateSettings(tx, actor, organization);
  });
}

// For each worker type: how many active people have its usual weekly limit, so they'd follow a change to it.
export async function onUsualLimit(db: Conn, actor: Actor) {
  const u = need(actor, "settings", 1);
  const usual = new Map((await db.find("workerTypes", { eq: { propertyId: u.propertyId } })).map((t) => [t.id, t.defaultWeeklyLimitMinutes]));
  const count: Record<string, number> = {};
  for (const e of await db.find("employees", { eq: { propertyId: u.propertyId } })) {
    if (e.active && e.workerTypeId && usual.get(e.workerTypeId) === e.weeklyLimitMinutes) count[e.workerTypeId] = (count[e.workerTypeId] ?? 0) + 1;
  }
  return count;
}

export async function listUsers(db: Conn, actor: Actor) {
  const u = need(actor, "staff", 1);
  return (await db.find("users", { eq: { propertyId: u.propertyId }, orderBy: [["name", "asc"]] }))
    .map((x) => ({ id: x.id, name: x.name, email: x.email, active: x.active, fixed: x.email === SHARED_ADMIN,
      access: effectiveAccess(x), workerTypes: x.email === SHARED_ADMIN ? null : x.workerTypes ?? null }));
}

// What an account can do: its saved levels, or (saved before per-section access) Full for owners, the Manager template otherwise.
const effectiveAccess = (x: { email: string; role: "owner" | "manager"; access?: Access }) =>
  Object.fromEntries(Object.keys(SECTIONS).map((s) => [s, x.email === SHARED_ADMIN ? 3 : levelOf({ kind: "user", userId: "", propertyId: "", role: x.role, access: x.access }, s as keyof typeof SECTIONS)])) as Required<Access>;

export type AccessInput = { access: Access; workerTypes: string[] | null };
// Levels 0 to 3 per section, no higher than the person granting them has, and only worker types they see themselves.
async function checkAccess(tx: Conn, u: User, input: AccessInput) {
  const access = Object.fromEntries(Object.keys(SECTIONS).map((s) => {
    const n = Number(input.access[s as keyof typeof SECTIONS] ?? 0);
    if (!Number.isInteger(n) || n < 0 || n > 3) throw new Invalid("Pick None, Read, Edit or Full for each section.");
    if (n > levelOf(u, s as keyof typeof SECTIONS)) throw new Invalid(`You can't give more access to ${SECTIONS[s as keyof typeof SECTIONS]} than you have.`);
    return [s, n];
  })) as Required<Access>;
  let types = input.workerTypes;
  if (types) {
    const known = new Set((await tx.find("workerTypes", { eq: { propertyId: u.propertyId } })).map((t) => t.id));
    types = [...new Set(types)].filter((t) => known.has(t));
    if (!types.length) throw new Invalid("Pick at least one worker type they look after, or all of them.");
  }
  if (u.types && (!types || types.some((t) => !u.types!.includes(t)))) throw new Invalid("You can only give access to the worker types you look after.");
  return { access, workerTypes: types };
}

// A staff account that may be changed by this person: not the shared admin account, and not their own.
async function otherAccount(tx: Conn, u: User, id: string) {
  const target = await tx.get("users", id);
  if (!target || target.propertyId !== u.propertyId) throw new Forbidden("Account not found");
  if (target.email === SHARED_ADMIN) throw new Invalid("The shared admin account always has full access and can't be changed.");
  if (target.id === u.userId) throw new Invalid("Someone else has to change your own access.");
  return target;
}

export async function addUser(db: Conn, actor: Actor, input: { name: string; email: string; password?: string } & AccessInput) {
  const u = need(actor, "staff", 2);
  // No password: they sign in with Google. The stored hash is of a random secret nobody knows, so password sign-in never works.
  const name = cleanName(input.name, "name"), mail = email(input.email), hash = hashPassword(input.password ? password(input.password) : newToken());
  if (mail === SHARED_ADMIN) throw new Invalid("The shared admin account is built in. It signs in with Google and needs no adding.");
  return db.transaction(async (tx) => {
    await checkEmail(tx, mail);
    const a = await checkAccess(tx, u, input);
    const id = randomUUID();
    await tx.insert("users", { id, propertyId: u.propertyId, email: mail, name, role: "manager", passwordHash: hash, ...a });
    await writeAudit(tx, u, "user.add", id, { name, email: mail, ...a });
    return id;
  });
}

// Changing what someone can see and do. Logged with before and after.
export async function setAccess(db: Conn, actor: Actor, id: string, input: AccessInput) {
  const u = need(actor, "staff", 2);
  await db.transaction(async (tx) => {
    const target = await otherAccount(tx, u, id);
    const a = await checkAccess(tx, u, input);
    // Nobody takes away more than they could have given.
    for (const s of Object.keys(SECTIONS) as (keyof typeof SECTIONS)[])
      if (effectiveAccess(target)[s] > levelOf(u, s) && a.access[s] !== effectiveAccess(target)[s]) throw new Invalid(`They have more access to ${SECTIONS[s]} than you; only someone with that much can change it.`);
    await tx.update("users", id, a);
    await writeAudit(tx, u, "user.access", id, { email: target.email, from: { access: effectiveAccess(target), workerTypes: target.workerTypes ?? null }, to: a });
  });
}

// Your own password. Needs the current one (and wrong guesses count toward the sign-in lockout), so someone using
// a signed-in computer can't take the account over. Signs you out everywhere else.
export async function changePassword(db: Conn, actor: Actor, input: { current: string; next: string; keepToken?: string }, now = Date.now()) {
  if (actor.kind !== "user") throw new Forbidden();
  const next = password(input.next);
  const wrong = await db.transaction(async (tx) => {
    const u = (await tx.get("users", actor.userId))!;
    if (u.lockedUntil && u.lockedUntil > now) throw new Invalid("Too many wrong passwords. Try again in 15 minutes.");
    if (!verifyPassword(input.current, u.passwordHash)) {
      const fails = u.failedLogins + 1, locked = fails >= MAX_FAILS;
      await tx.update("users", u.id, { failedLogins: locked ? 0 : fails, lockedUntil: locked ? now + LOCK_MS : null });
      return true; // thrown after the transaction, so the failed try is still counted
    }
    if (input.current === next) throw new Invalid("Choose a password different from the current one.");
    await tx.update("users", u.id, { passwordHash: hashPassword(next), failedLogins: 0, lockedUntil: null });
    await endSessions(tx, { userId: u.id }, input.keepToken);
    await writeAudit(tx, actor, "user.password_change", u.id, null);
    return false;
  });
  if (wrong) throw new Invalid("That isn't your current password.");
}

// Forgotten password (even the owner's): someone with access to the server (or the Firebase project) runs scripts/reset-password.ts.
// Having that access is the trust boundary. Signs the person out everywhere and lifts a lockout.
export async function resetPassword(db: Conn, emailAddress: string) {
  const temporary = randomBytes(9).toString("base64url"); // 12 characters
  await db.transaction(async (tx) => {
    const u = await tx.first("users", { eq: { email: email(emailAddress) } });
    if (!u) throw new Invalid("No account has that email.");
    if (!u.active) throw new Invalid("That account is turned off. The owner can turn it back on in Staff access.");
    await tx.update("users", u.id, { passwordHash: hashPassword(temporary), failedLogins: 0, lockedUntil: null });
    await endSessions(tx, { userId: u.id });
    await writeAudit(tx, { kind: "system", propertyId: u.propertyId }, "user.password_reset", u.id, { email: u.email, by: "administrator with access to the server" });
  });
  return temporary;
}

// Google sign-in goes by email, so an account's email must be its Google email.
export async function updateUserEmail(db: Conn, actor: Actor, id: string, raw: string) {
  const u = need(actor, "staff", 2), mail = email(raw);
  if (mail === SHARED_ADMIN) throw new Invalid("That's the shared admin account's email.");
  await db.transaction(async (tx) => {
    const target = id === u.userId ? (await tx.get("users", id))! : await otherAccount(tx, u, id);
    if (target.email === SHARED_ADMIN) throw new Invalid("The shared admin account always has full access and can't be changed.");
    if (target.email === mail) return;
    await checkEmail(tx, mail, id);
    await tx.update("users", id, { email: mail });
    if (id !== u.userId) await endSessions(tx, { userId: id });
    await writeAudit(tx, u, "user.email_change", id, { from: target.email, to: mail });
  });
}

export async function setUserActive(db: Conn, actor: Actor, id: string, active: boolean) {
  const u = need(actor, "staff", 2);
  if (id === u.userId) throw new Invalid("You can't turn off your own account.");
  await db.transaction(async (tx) => {
    const target = await otherAccount(tx, u, id);
    await tx.update("users", id, { active });
    if (!active) await endSessions(tx, { userId: id }); // signed out everywhere
    await writeAudit(tx, u, active ? "user.reactivate" : "user.deactivate", id, { email: target.email });
  });
}
