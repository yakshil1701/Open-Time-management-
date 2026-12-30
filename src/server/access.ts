// The security boundary. Every read and write of data goes through here, scoped to the actor's property and role.
// Browsers can't reach the database at all (for Firestore, see firestore.rules), so this server code is the only way in.
import { randomUUID } from "node:crypto";
import type { Conn, DB, Insert, Row, Tx } from "./db/client.ts";
import type { Employee, Punch } from "./db/schema.ts";
import { parseSettings } from "../lib/settings.ts";
import { clock, dateTime } from "../lib/format.ts";
import { buildShifts, type Shift } from "../lib/hours.ts";

import { FULL, LEVELS, SECTIONS, TEMPLATES, type Access, type Section } from "../lib/access-levels.ts";
export { FULL, LEVELS, SECTIONS, TEMPLATES, type Access, type Section };

// Optional (SHARED_ADMIN_EMAIL): a Google account several people share. Always Full everywhere, can't be changed or turned off
// in the app, and its saves name who made them. Not set = there is no such account.
export const SHARED_ADMIN = process.env.SHARED_ADMIN_EMAIL?.trim().toLowerCase() || null;

export type Actor =
  // access and types are filled in at sign-in. Accounts from before per-section access have neither: owners get Full,
  // managers what managers could always do (the Manager template). types null = every worker type.
  // onBehalfOf: the name typed on the shared admin account, written to the audit log.
  | { kind: "user"; userId: string; propertyId: string; role: "owner" | "manager"; access?: Access; types?: string[] | null; shared?: boolean; onBehalfOf?: string | null }
  | { kind: "employee"; employeeId: string; propertyId: string } // identified by PIN at the kiosk
  | { kind: "kiosk"; deviceId: string; propertyId: string }
  | { kind: "system"; propertyId: string };

export class Forbidden extends Error {}
export type User = Actor & { kind: "user" };
// Any signed-in staff member, or Forbidden.
export const asUser = (a: Actor): User => { if (a.kind !== "user") throw new Forbidden(); return a; };
export const levelOf = (u: User, s: Section) => (u.access ?? (u.role === "owner" ? FULL : TEMPLATES.Manager))[s] ?? 0;
// Staff with at least `level` in `section`, or Forbidden.
export function need(a: Actor, section: Section, level: 1 | 2 | 3): User {
  const u = asUser(a);
  if (levelOf(u, section) < level) throw new Forbidden(`You need ${LEVELS[level]} access to ${SECTIONS[section]} for this.`);
  return u;
}
// Whether they may see people of this worker type. Scoped staff never see people with no type.
export const seesType = (u: User, workerTypeId: string | null) => !u.types || (!!workerTypeId && u.types.includes(workerTypeId));
export function checkSees(u: User, e: { workerTypeId: string | null } | null | undefined): asserts e {
  if (!e || !seesType(u, e.workerTypeId)) throw new Forbidden("Person not found");
}
export async function getProperty(db: Conn, id: string) {
  const p = await db.get("properties", id);
  if (!p) throw new Error(`Unknown property ${id}`);
  return { ...p, settings: parseSettings(p.settings) };
}

// The name on the sign-in pages, before anyone has signed in.
export const organizationName = async (db: Conn) => (await db.first("properties"))?.name ?? "";

const actorLabel = (a: Actor) =>
  a.kind === "user" ? `user:${a.userId}` : a.kind === "employee" ? `employee:${a.employeeId}` : a.kind === "kiosk" ? `kiosk:${a.deviceId}` : "system";

// Inside a transaction, part of it; otherwise its own. Chained, so audit writes happen one at a time.
export async function writeAudit(db: Conn, actor: Actor, action: string, entityId: string | null, details: unknown = null) {
  // Every change writes here, so this is where the shared admin account is made to say who is at the keyboard.
  if (actor.kind === "user" && actor.shared && !actor.onBehalfOf) throw new Forbidden("Say who is making this change first (top of the page).");
  const about = details && typeof details === "object" && typeof (details as { employeeId?: unknown }).employeeId === "string"
    ? (details as { employeeId: string }).employeeId : null;
  await db.transaction((tx) => tx.insert("auditLog", {
    id: randomUUID(), propertyId: actor.propertyId, actor: actorLabel(actor), action, entityId, details, employeeId: about, at: Date.now(),
    ...(actor.kind === "user" && actor.onBehalfOf && { onBehalfOf: actor.onBehalfOf }),
  }));
}

export type PunchInput = Pick<Punch, "id" | "propertyId" | "employeeId" | "type" | "at" | "source"> &
  Partial<Pick<Punch, "roleId" | "deviceAt" | "offline" | "deviceId" | "photo" | "replacesId" | "voided" | "reason" | "editedBy" | "receivedAt" | "onlineEnd">>;

// Idempotent on id: a punch synced twice from an offline kiosk is stored once.
async function insertPunchTx(tx: Tx, input: PunchInput) {
  const existing = await tx.get("punches", input.id);
  if (existing) return { punch: existing, duplicate: true };
  const punch = await tx.insert("punches", { receivedAt: Date.now(), ...input } as Insert<"punches">);
  return { punch, duplicate: false };
}

export const insertPunch = (db: Conn, input: PunchInput) => db.transaction((tx) => insertPunchTx(tx, input));

const DAY = 24 * 3600_000;
const complete = (s: Shift) => s.inAt !== null && s.outAt !== null;

// Someone's punches in the two days around some times, and how they pair into shifts (exact times, no rounding).
async function punchesAround(tx: Tx, propertyId: string, employeeId: string, times: number[], now: number) {
  const { settings, timezone } = await getProperty(tx, propertyId);
  const near = await tx.find("punches", punchRange(propertyId, Math.min(...times) - 2 * DAY, Math.max(...times) + 2 * DAY, employeeId));
  const punches = await effectivePunches(tx, propertyId, near, employeeId);
  return { punches, timezone, pair: (list: typeof punches) => buildShifts(list, { ...settings, roundingMinutes: 0 }, timezone, now) };
}

// A correction never edits the original: it adds a row that replaces it (new time, or voided). Punches pair up by time, so a
// new time that would pull a complete shift apart (its own or another) is refused.
export async function correctPunch(db: Conn, by: Actor, input: { punchId: string; at?: number; voided?: boolean; reason: string }) {
  const actor = need(by, "timesheets", 2);
  const reason = input.reason.trim();
  if (!reason) throw new Error("A reason is required");
  if (!input.voided && input.at === undefined) throw new Error("Give a new time or remove the punch");

  return db.transaction(async (tx) => {
    const original = await tx.get("punches", input.punchId);
    if (!original || original.propertyId !== actor.propertyId) throw new Forbidden("Punch not found");
    checkSees(actor, await tx.get("employees", original.employeeId));
    if (original.voided) throw new Error("This punch was removed and can't be corrected");
    if (await tx.first("punches", { eq: { replacesId: original.id } }))
      throw new Error("This punch was already corrected. Correct the latest version instead.");

    if (!input.voided) {
      const { punches, timezone, pair } = await punchesAround(tx, original.propertyId, original.employeeId, [original.at, input.at!], input.at!);
      const after = pair(punches.map((p) => (p.id === original.id ? { ...p, at: input.at!, source: "manager" as const } : p)));
      const broken = pair(punches).filter(complete).find((s) => !after.some((a) => complete(a) && s.punches.every((p) => a.punches.some((x) => x.id === p.id))));
      if (broken) throw new Error(`That time would pull apart the shift from ${dateTime(broken.inAt!, timezone)} to ${dateTime(broken.outAt!, timezone)}. A clock-in has to come before its clock-out, with no other shift's punch in between. `
        + "To move a whole shift later, change its clock-out first.");
    }

    const { punch } = await insertPunchTx(tx, {
      id: randomUUID(), propertyId: original.propertyId, employeeId: original.employeeId, roleId: original.roleId,
      type: original.type, at: input.voided ? original.at : input.at!, source: "manager",
      replacesId: original.id, voided: !!input.voided, reason, editedBy: actor.userId,
    });
    await writeAudit(tx, actor, "punch.correct", punch.id, { replaces: original.id, from: original.at, to: punch.at, voided: punch.voided, reason });
    return punch;
  });
}

// A punch the employee forgot (e.g. a missing clock-out), added by a manager with a reason. It has to fit the shifts around it:
// a clock-out joins the clock-in before it (taking the place of an automatic clock-out), and nothing splits a complete shift.
// joins: the punch it was added to on the time card. It ends up in that punch's shift, or nothing is saved.
export async function addPunch(db: Conn, by: Actor, input: { employeeId: string; type: Punch["type"]; at: number; roleId?: string | null; joins?: string; reason: string }) {
  const actor = need(by, "timesheets", 2);
  const reason = input.reason.trim();
  if (!reason) throw new Error("A reason is required");
  return db.transaction(async (tx) => {
    const emp = await tx.get("employees", input.employeeId);
    if (!emp || emp.propertyId !== actor.propertyId || !seesType(actor, emp.workerTypeId)) throw new Forbidden("Person not found");
    const { at } = input, { punches, timezone, pair } = await punchesAround(tx, actor.propertyId, emp.id, [at], at);
    const shifts = pair(punches), time = (t: number) => clock(t, timezone);
    if (input.joins) {
      const isIn = input.type === "in", word = isIn ? "clock-in" : "clock-out", other = isIn ? "clock-out" : "clock-in";
      const shift = shifts.find((s) => s.punches.some((p) => p.id === input.joins));
      const target = shift && (isIn ? shift.punches[0] : shift.punches.at(-1)!);
      if (!target || Math.abs(target.at - at) > DAY) throw new Error(`Pick a time within 24 hours of the ${other}.`);
      if (isIn ? shift.inAt !== null : shift.outAt !== null) throw new Error(`That shift already has its ${word}. To change its time, use Fix next to it.`);
      if (isIn ? at >= target.at : at <= target.at) throw new Error(`The ${word} has to be ${isIn ? "before" : "after"} ${dateTime(target.at, timezone)}.`);
      const between = punches.filter((p) => (isIn ? p.at >= at && p.at < target.at : p.at > target.at && p.at <= at)).at(isIn ? -1 : 0);
      if (between) throw new Error(`That ${word} can't go with the ${other} at ${dateTime(target.at, timezone)}: there's another punch in between, at ${dateTime(between.at, timezone)}. `
        + `Pick a time ${isIn ? "after" : "before"} that one, or use Fix to remove the punch that's wrong.`);
    }
    if (input.type === "out") {
      const shift = shifts.filter((s) => s.inAt !== null && s.inAt < at).at(-1);
      if (!shift || at - shift.inAt! > DAY) throw new Error(`There's no clock-in in the 24 hours before ${dateTime(at, timezone)}. Check the date, or add the clock-in first.`);
      const last = shift.punches.at(-1)!;
      if (shift.outAt !== null && last.source === "system") return correctPunch(tx, by, { punchId: last.id, at, reason });
      if (shift.outAt !== null) throw new Error(`They already clocked out at ${time(shift.outAt)}. To change that time, use Fix next to it. If they worked again after it, add that clock-in first.`);
    }
    if (input.type === "in") {
      const shift = shifts.find((s) => s.inAt !== null && s.outAt !== null && s.inAt <= at && at < s.outAt);
      if (shift) throw new Error(`They were already clocked in then, ${time(shift.inAt!)} to ${time(shift.outAt!)}. To change a time, use Fix next to it.`);
    }
    const { punch } = await insertPunchTx(tx, {
      id: randomUUID(), propertyId: actor.propertyId, employeeId: emp.id, roleId: input.roleId ?? null,
      type: input.type, at: input.at, source: "manager", reason, editedBy: actor.userId,
    });
    await writeAudit(tx, actor, "punch.add", punch.id, { employeeId: emp.id, type: punch.type, at: punch.at, reason });
    return punch;
  });
}

const punchRange = (propertyId: string, from: number, to: number, employeeId?: string) => ({
  eq: { propertyId, ...(employeeId && { employeeId }) },
  where: [["at", ">=", from], ["at", "<", to]] as [string, ">=" | "<", number][],
  orderBy: [["at", "asc"]] as ["at", "asc"][],
});

// Every punch in the range, including corrected originals and removed ones, for showing history.
export async function listPunchHistory(db: Conn, actor: Actor, q: { employeeId: string; from: number; to: number }) {
  if (actor.kind !== "user" && !(actor.kind === "employee" && actor.employeeId === q.employeeId)) throw new Forbidden();
  return db.find("punches", punchRange(actor.propertyId, q.from, q.to, q.employeeId));
}

// The same for everyone at the organization at once, grouped by person: one query instead of one per person.
export async function punchHistoryByEmployee(db: Conn, actor: Actor, q: { from: number; to: number }) {
  if (actor.kind !== "user" && actor.kind !== "system") throw new Forbidden();
  const out = new Map<string, Punch[]>();
  for (const p of await db.find("punches", punchRange(actor.propertyId, q.from, q.to))) {
    const list = out.get(p.employeeId);
    if (list) list.push(p); else out.set(p.employeeId, [p]);
  }
  return out;
}

// Effective punches only: originals that were corrected, and removed punches, are left out.
// A correction can move a time out of the range, so the replaced ids come from every correction, not just these.
export async function effectivePunches(db: Conn, propertyId: string, history: Punch[], employeeId?: string) {
  if (!history.length) return [];
  const corrections = await db.find("punches", { eq: { propertyId, ...(employeeId && { employeeId }) }, where: [["replacesId", ">", ""]] });
  const replaced = new Set(corrections.map((p) => p.replacesId));
  return history.filter((p) => !p.voided && !replaced.has(p.id));
}

// The location, person and worker type filters on manager screens: none ticked = all, or any number of ids.
// Exactly one goes into the database query, which has an index for it; more are filtered after, in memory (one organization is small).
export type Filter = string | string[] | null | undefined;
export const filterIds = (f: Filter) => [f ?? []].flat().filter(Boolean);
export const queryId = (f: Filter) => { const l = filterIds(f); return l.length === 1 ? l[0] : null; };
export const inFilter = (f: Filter, id: string | null) => { const l = filterIds(f); return !l.length || (!!id && l.includes(id)); };
// A filter from the address bar (?location=a&location=b, or an old one-value link): the known ids asked for, each once, in list order.
export const fromUrl = (raw: unknown, known: { id: string }[]) => { const want = [raw ?? []].flat(); return known.filter((k) => want.includes(k.id)).map((k) => k.id); };

type PublicEmployee = Omit<Employee, "pinHmac">;
const publicEmployee = ({ pinHmac: _, ...e }: Employee): PublicEmployee => e; // never send PIN hashes out

// locationId narrows a manager's list to some locations, workerTypeId to some kinds of worker.
export async function listEmployees(db: Conn, actor: Actor, locationId?: Filter, workerTypeId?: Filter): Promise<PublicEmployee[]> {
  if (actor.kind === "user") {
    const location = queryId(locationId), type = queryId(workerTypeId);
    return (await db.find("employees", { eq: { propertyId: actor.propertyId, ...(location && { locationId: location }), ...(type && { workerTypeId: type }) }, orderBy: [["lastName", "asc"], ["firstName", "asc"]] }))
      .filter((e) => seesType(actor, e.workerTypeId) && inFilter(locationId, e.locationId) && inFilter(workerTypeId, e.workerTypeId)).map(publicEmployee);
  }
  if (actor.kind === "employee") {
    const e = await db.get("employees", actor.employeeId);
    return e && e.propertyId === actor.propertyId ? [publicEmployee(e)] : [];
  }
  throw new Forbidden();
}

export async function listPunches(db: Conn, actor: Actor, q: { employeeId: string; from: number; to: number }) {
  if (actor.kind === "employee" && actor.employeeId !== q.employeeId) throw new Forbidden();
  if (actor.kind === "kiosk") throw new Forbidden(); // managers, the employee themselves, and background jobs (system)
  const history = await db.find("punches", punchRange(actor.propertyId, q.from, q.to, q.employeeId));
  return effectivePunches(db, actor.propertyId, history, q.employeeId);
}

export type { DB, Row };
