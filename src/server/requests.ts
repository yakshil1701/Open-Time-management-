// Workers' own hours (on the kiosk) and their correction requests (from the kiosk or the employee portal), which managers resolve.
import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import type { Conn } from "./db/client.ts";
import { REQUEST_KINDS } from "./db/schema.ts";
import { asUser, checkSees, Forbidden, getProperty, levelOf, listPunches, need, seesType, writeAudit, type Actor } from "./access.ts";
import { Invalid } from "./admin.ts";
import { MUST_FIX, toEngine } from "./timesheets.ts";
import { computeTimesheet, plusDays, rangeFor } from "../lib/hours.ts";
import { localDate } from "../lib/time.ts";

type RequestKind = (typeof REQUEST_KINDS)[number];
type Employee = Actor & { kind: "employee" };

const asEmployee = (a: Actor): Employee => { if (a.kind !== "employee") throw new Forbidden(); return a; };

// This or last week: which days can be asked about (last week up to today).
async function periods(db: Conn, propertyId: string, now: number) {
  const { timezone, settings } = await getProperty(db, propertyId);
  const today = localDate(now, timezone);
  const current = rangeFor("week", today, settings.workweekStartDay);
  const previous = rangeFor("week", plusDays(current.start, -1), settings.workweekStartDay);
  return { timezone, settings, today, current, previous };
}

// What the worker sees on the kiosk: their shifts and totals, nothing about anyone else.
export async function employeeHours(db: Conn, actor: Actor, which: "current" | "previous", now = Date.now()) {
  const me = asEmployee(actor);
  const { timezone, settings, today, current, previous } = await periods(db, me.propertyId, now);
  const period = which === "current" ? current : previous;
  const from = DateTime.fromISO(period.start, { zone: timezone }).minus({ days: 1 }).toMillis();
  const to = DateTime.fromISO(period.end, { zone: timezone }).plus({ days: 2 }).toMillis();
  const sheet = computeTimesheet((await listPunches(db, me, { employeeId: me.employeeId, from, to })).map(toEngine),
    { settings, timezone, now, from: period.start, to: period.end });
  const roleNames = new Map((await db.find("roles", { eq: { propertyId: me.propertyId } })).map((r) => [r.id, r.name]));

  const last = period.end < today ? period.end : today;
  const dates: string[] = [];
  for (let d = DateTime.fromISO(period.start); d.toISODate()! <= last; d = d.plus({ days: 1 })) dates.push(d.toISODate()!);

  const requests = (await db.find("correctionRequests", { eq: { employeeId: me.employeeId }, where: [["workDate", ">=", period.start], ["workDate", "<=", period.end]] }))
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((r) => ({ workDate: r.workDate, kind: r.kind, status: r.status, resolution: r.resolution }));

  return {
    period, timezone, totals: sheet.totals, dates,
    days: sheet.shifts.map((s) => ({
      workday: s.workday, role: roleNames.get(s.roleId ?? "") ?? "", inAt: s.inAt, outAt: s.outAt, paidMinutes: s.paidMinutes,
      unpaidBreakMinutes: s.breaks.filter((b) => !b.paid).reduce((m, b) => m + b.minutes, 0),
      status: s.open ? "open" : s.flags.some((f) => MUST_FIX.includes(f)) ? "pending" : "ok",
      edited: s.flags.includes("edited"),
    })),
    requests,
  };
}

// The employee portal's request form: the days they can ask about (newest first), and their requests for those days.
export async function portalRequests(db: Conn, actor: Actor, now = Date.now()) {
  const me = asEmployee(actor);
  const { today, previous } = await periods(db, me.propertyId, now);
  const dates: string[] = [];
  for (let d = today; d >= previous.start; d = plusDays(d, -1)) dates.push(d);
  const requests = (await db.find("correctionRequests", { eq: { employeeId: me.employeeId }, where: [["workDate", ">=", previous.start], ["workDate", "<=", today]] }))
    .sort((a, b) => b.createdAt - a.createdAt).map((r) => ({ id: r.id, workDate: r.workDate, kind: r.kind, status: r.status, resolution: r.resolution }));
  return { dates, requests };
}

// Always for the worker signed in (the kiosk's PIN ticket, or the portal's session): there's no way to name someone else.
// deviceId: the kiosk it came from; null from the employee portal.
export async function createRequest(db: Conn, actor: Actor, input: { workDate: string; kind: string; note?: string | null }, deviceId: string | null, now = Date.now()) {
  const me = asEmployee(actor);
  if (!(REQUEST_KINDS as readonly string[]).includes(input.kind)) throw new Invalid("Pick what's wrong.");
  const note = input.note?.trim().slice(0, 300) || null;
  if (input.kind === "other" && !note) throw new Invalid("Tell your manager what's wrong.");
  const { today, previous } = await periods(db, me.propertyId, now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.workDate) || input.workDate < previous.start || input.workDate > today) {
    throw new Invalid("Pick a day from this week or last week.");
  }
  return db.transaction(async (tx) => {
    const open = await tx.first("correctionRequests", { eq: { employeeId: me.employeeId, workDate: input.workDate, status: "open" } });
    if (open) throw new Invalid("You already asked about this day. Your manager will look at it.");
    const id = randomUUID();
    await tx.insert("correctionRequests", { id, propertyId: me.propertyId, employeeId: me.employeeId, workDate: input.workDate,
      kind: input.kind as RequestKind, note, deviceId });
    await writeAudit(tx, me, "request.create", id, { workDate: input.workDate, kind: input.kind, note });
    return id;
  });
}

export async function listRequests(db: Conn, actor: Actor, status: "open" | "closed") {
  const u = need(actor, "requests", 1);
  const [requests, employees, users, types] = await Promise.all([
    db.find("correctionRequests", { eq: { propertyId: u.propertyId }, orderBy: [["createdAt", "desc"]] }),
    db.find("employees", { eq: { propertyId: u.propertyId } }),
    db.find("users", { eq: { propertyId: u.propertyId } }),
    db.find("workerTypes", { eq: { propertyId: u.propertyId } }),
  ]);
  const typeNames = new Map(types.map((t) => [t.id, t.name]));
  const emp = new Map(employees.map((e) => [e.id, e])), names = new Map(users.map((x) => [x.id, x.name]));
  const rows = requests.flatMap((r) => {
    const e = emp.get(r.employeeId);
    return e && seesType(u, e.workerTypeId) ? [{ id: r.id, employeeId: r.employeeId, firstName: e.firstName, lastName: e.lastName, workerTypeId: e.workerTypeId, workerType: typeNames.get(e.workerTypeId ?? "") ?? "", workDate: r.workDate, kind: r.kind, note: r.note,
      createdAt: r.createdAt, fromPortal: !r.deviceId, status: r.status, resolvedAt: r.resolvedAt, resolution: r.resolution, resolvedBy: r.resolvedBy ? names.get(r.resolvedBy) ?? null : null }] : [];
  });
  return status === "open" ? rows.filter((r) => r.status === "open") : rows.filter((r) => r.status !== "open").slice(0, 30);
}

export async function openRequestCount(db: Conn, actor: Actor, between?: { start: string; end: string }) {
  const u = asUser(actor);
  if (!levelOf(u, "requests")) return 0;
  if (u.types) return (await listRequests(db, u, "open")).filter((r) => !between || (r.workDate >= between.start && r.workDate <= between.end)).length;
  return db.count("correctionRequests", { eq: { propertyId: u.propertyId, status: "open" },
    ...(between && { where: [["workDate", ">=", between.start], ["workDate", "<=", between.end]] }) });
}

// "Fixed" (after correcting the time card) or "dismissed" (nothing to change; a reason is required).
export async function resolveRequest(db: Conn, actor: Actor, id: string, outcome: "resolved" | "dismissed", note: string, now = Date.now()) {
  const u = need(actor, "requests", 2);
  const text = note.trim().slice(0, 300) || null;
  if (outcome === "dismissed" && !text) throw new Invalid("Say why nothing needs changing; they will see it.");
  await db.transaction(async (tx) => {
    const r = await tx.get("correctionRequests", id);
    if (!r || r.propertyId !== u.propertyId) throw new Forbidden("Request not found");
    checkSees(u, await tx.get("employees", r.employeeId));
    if (r.status !== "open") throw new Invalid("This request was already handled.");
    await tx.update("correctionRequests", id, { status: outcome, resolvedBy: u.userId, resolvedAt: now, resolution: text });
    await writeAudit(tx, u, `request.${outcome === "resolved" ? "resolve" : "dismiss"}`, id, { employeeId: r.employeeId, workDate: r.workDate, note: text });
  });
}
