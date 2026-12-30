// The planned schedule: managers edit it, each worker sees only their own. Saved = visible to the worker.
import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import { z } from "zod";
import type { Conn, Tx } from "./db/client.ts";
import type { ScheduledShift } from "./db/schema.ts";
import { checkSees, filterIds, Forbidden, getProperty, inFilter, listPunches, need, queryId, writeAudit, type Actor, type Filter } from "./access.ts";
import { checkLocation, Invalid, listLocations, listEmployeesAdmin } from "./admin.ts";
import { MUST_FIX, toEngine } from "./timesheets.ts";
import { portalClock } from "./kiosk.ts";
import { bucketTotal, computeTimesheet, plannedMinutes, plusDays, rangeFor, stepRange, validDate, weekStart } from "../lib/hours.ts";
import { localClock, localDate, localToUtc } from "../lib/time.ts";
import { day, hm } from "../lib/format.ts";

const MAX_SHIFT_MS = 16 * 3600_000; // longer is a typo, like 5 PM to 4 PM
const midnight = (date: string, tz: string) => DateTime.fromISO(date, { zone: tz }).toMillis();

// Names for the shifts' jobs and locations.
async function labels(db: Conn, propertyId: string) {
  const [roles, locations] = await Promise.all([db.find("roles", { eq: { propertyId } }), db.find("locations", { eq: { propertyId } })]);
  return { job: new Map(roles.map((r) => [r.id, r.name])), location: new Map(locations.map((c) => [c.id, c.name])) };
}

// What the schedule page shows: a week (a row per person) or a month (a calendar), for some locations or all, some people or
// all, some worker types or all. A person can work at any location. With locations picked: their shifts, for their own people and
// anyone working there. Hours against the weekly limit always count every location.
export async function scheduleView(db: Conn, actor: Actor, q: { by: "week" | "month"; date: string; locationId?: Filter; personId?: Filter; workerTypeId?: Filter }) {
  const u = need(actor, "schedule", 1), { timezone, settings } = await getProperty(db, u.propertyId), startDay = settings.workweekStartDay;
  const r = rangeFor(q.by, validDate(q.date, localDate(Date.now(), timezone)), startDay);
  // A month is shown as whole weeks, like a wall calendar.
  const first = q.by === "week" ? r.start : weekStart(r.start, startDay), last = q.by === "week" ? r.end : plusDays(weekStart(r.end, startDay), 6);
  const days: string[] = [];
  for (let d = first; d <= last; d = plusDays(d, 1)) days.push(d);
  const names = await labels(db, u.propertyId);
  const shifts = (await db.find("scheduledShifts", { eq: { propertyId: u.propertyId },
    where: [["startAt", ">=", midnight(first, timezone)], ["startAt", "<", midnight(plusDays(last, 1), timezone)]], orderBy: [["startAt", "asc"]] }))
    .filter((s) => names.job.has(s.roleId))
    .map((s) => ({ id: s.id, employeeId: s.employeeId, roleId: s.roleId, job: names.job.get(s.roleId)!, locationId: s.locationId, location: s.locationId ? names.location.get(s.locationId) ?? null : null,
      startAt: s.startAt, endAt: s.endAt, note: s.note, online: !!s.online, date: localDate(s.startAt, timezone), start: localClock(s.startAt, timezone), end: localClock(s.endAt, timezone) }));
  const locationList = await listLocations(db, u);
  const everyone = (await listEmployeesAdmin(db, u)).filter((e) => !e.external); // external people aren't scheduled
  const here = (s: { locationId: string | null }) => inFilter(q.locationId, s.locationId);
  const people = everyone.filter((e) => inFilter(q.personId, e.id) && inFilter(q.workerTypeId, e.workerTypeId)).map((e) => {
    const all = shifts.filter((s) => s.employeeId === e.id), minutes = plannedMinutes(all.filter((s) => s.date >= r.start && s.date <= r.end));
    return { id: e.id, name: `${e.firstName} ${e.lastName}`, active: e.active, email: e.email, locationId: e.locationId, location: e.location, workerTypeId: e.workerTypeId, workerType: e.workerType,
      jobs: e.jobs.map((j) => ({ id: j.roleId, name: j.name })), shifts: all.filter(here), minutes, limit: e.weeklyLimitMinutes, over: q.by === "week" && minutes > e.weeklyLimitMinutes };
  }).filter((s) => (s.active && here(s)) || s.shifts.length);
  const location = locationList.find((c) => c.id === queryId(q.locationId)); // one location picked: new shifts default to it
  return {
    by: q.by, timezone, startDay, ...r, days, people, locations: locationList, locationId: location?.id ?? null,
    // Anyone can be added to any location's schedule, so the shift dialog lists every active person with a job.
    choices: everyone.filter((e) => e.active && e.jobs.length && inFilter(q.workerTypeId, e.workerTypeId))
      .map((e) => ({ id: e.id, name: `${e.firstName} ${e.lastName}`, locationId: e.locationId, location: e.location, workerType: e.workerType, jobs: e.jobs.map((j) => ({ id: j.roleId, name: j.name })) })),
    // Every job the organization has had, in id order: a job's color is its place here, so it's the same on every page (grid.tsx).
    jobs: [...names.job].sort(([a], [b]) => a.localeCompare(b)).map(([id, name]) => ({ id, name })),
    previous: stepRange(q.by, r.start, -1), next: stepRange(q.by, r.start, 1),
  };
}
export type ScheduleView = Awaited<ReturnType<typeof scheduleView>>;

export const REPEAT = ["none", "weekly", "biweekly"] as const;
const shiftInput = z.object({
  id: z.string().nullish().transform((v) => v || null),
  // One person, or several for a new shift: each gets the same shift.
  employeeId: z.preprocess((v) => filterIds(v as Filter), z.array(z.string().max(100)).min(1, "Pick a person.").max(500)),
  roleId: z.string().max(100).default(""),
  roles: z.record(z.string().max(100), z.string().max(100)).default({}), // several people: each one's job, by person id
  date: z.iso.date("Pick a date."),
  start: z.string().regex(/^\d{2}:\d{2}$/, "Enter a start time."),
  end: z.string().regex(/^\d{2}:\d{2}$/, "Enter an end time."),
  locationId: z.string().max(100).nullish().transform((v) => v || null), // empty: the person's own location
  note: z.string().trim().max(200).nullish().transform((v) => v || null),
  repeat: z.enum(REPEAT).default("none"),
  until: z.iso.date("Pick the last date to repeat until.").nullish().or(z.literal("")).transform((v) => v || null),
  online: z.boolean().default(false), // worked from home: the person clocks in and out on the portal (portalPunch, kiosk.ts)
});

const MAX_REPEAT_DAYS = 366;
const MAX_AT_ONCE = 200; // shifts saved in one go (people x repeat dates)

// The dates a repeating shift falls on, counted from the first one.
function repeatDates(date: string, repeat: (typeof REPEAT)[number], until: string | null) {
  if (repeat === "none") return [date];
  if (!until) throw new Invalid("Pick the last date to repeat until.");
  if (until < date) throw new Invalid("The repeat ends before the first shift. Pick a later date.");
  if (until > plusDays(date, MAX_REPEAT_DAYS)) throw new Invalid("A shift can repeat for up to a year.");
  const step = repeat === "weekly" ? 7 : 14, out: string[] = [];
  for (let d = date; d <= until; d = plusDays(d, step)) out.push(d);
  return out;
}

// Wall-clock times on a date to exact instants. An end at or before the start is the next morning.
function instants(date: string, start: string, end: string, tz: string) {
  const at = (d: string, t: string) => {
    const r = localToUtc(d, t, tz);
    if (r.ok) return r.at;
    if (r.error === "ambiguous") return r.options[0]; // a plan, so the first 1:30 AM will do; the punch decides what's paid
    throw new Invalid(r.error === "gap" ? `The clocks skip ${t} on ${day(d)}. Pick another time.` : "Enter a valid date and time.");
  };
  const startAt = at(date, start), endAt = at(end <= start ? plusDays(date, 1) : date, end);
  if (endAt - startAt > MAX_SHIFT_MS) throw new Invalid("That shift is longer than 16 hours. Check the start and end times.");
  return { startAt, endAt };
}

// Another shift of theirs overlapping this one. Shifts are at most 16 hours, so one that overlaps starts less than 16 hours
// before this one ends (one range filter, which is all a Firestore query allows; the end is checked here).
const clash = async (tx: Tx, employeeId: string, s: { startAt: number; endAt: number }, exceptId: string | null) =>
  (await tx.find("scheduledShifts", { eq: { employeeId }, where: [["startAt", ">", s.startAt - MAX_SHIFT_MS], ["startAt", "<", s.endAt]] }))
    .find((o) => o.endAt > s.startAt && o.id !== exceptId);

async function canWork(tx: Tx, propertyId: string, employeeId: string, roleId: string) {
  const [e, role, link] = await Promise.all([tx.get("employees", employeeId), tx.get("roles", roleId), tx.get("employeeRoles", `${employeeId}_${roleId}`)]);
  if (!e || e.propertyId !== propertyId || !e.active || !role || role.propertyId !== propertyId || !role.active || !link) return false;
  return !e.workerTypeId || !(await tx.get("workerTypes", e.workerTypeId))?.external; // external people aren't scheduled
}

// Add a shift (optionally repeating every week or every 2 weeks) for one person or several, or change
// one. Every person is checked as if added alone. All or nothing. Returns how many were saved.
export async function saveShift(db: Conn, actor: Actor, raw: z.input<typeof shiftInput>, now = Date.now()) {
  const u = need(actor, "schedule", 2), parsed = shiftInput.safeParse(raw);
  if (!parsed.success) throw new Invalid(parsed.error.issues[0].message);
  const s = parsed.data, ids = [...new Set(s.employeeId)], { timezone, settings } = await getProperty(db, u.propertyId);
  return db.transaction(async (tx) => {
    const found = s.id ? await tx.get("scheduledShifts", s.id) : null;
    const before = found && found.propertyId === u.propertyId ? found : null;
    if (s.id && !before) throw new Invalid("Someone else deleted this shift. Reload the page.");
    if (before && (ids.length > 1 || before.employeeId !== ids[0])) throw new Invalid("A shift can't move to another person. Delete it and add a new one.");
    const dates = before ? [s.date] : repeatDates(s.date, s.repeat, s.until);
    // One transaction holds them all; past a few hundred it gets slow and big. ponytail: split it up if organizations ever need more.
    if (ids.length * dates.length > MAX_AT_ONCE) throw new Invalid(`That's ${ids.length * dates.length} shifts at once; the most is ${MAX_AT_ONCE}. Pick fewer people or an earlier repeat end.`);
    const people = [];
    for (const employeeId of ids) {
      const emp = await tx.get("employees", employeeId);
      if (emp) checkSees(u, emp); // someone unknown gets canWork's message below
      const who = ids.length > 1 && emp ? `${emp.firstName} ${emp.lastName}` : null; // with several, say which one
      const roleId = s.roles[employeeId] || s.roleId;
      if (!roleId) throw new Invalid(who ? `Pick a job for ${who}.` : "Pick a job.");
      if (!(await canWork(tx, u.propertyId, employeeId, roleId))) throw new Invalid(`${who ?? "This person"} doesn't have that job.`);
      // Their own location by default; several people may not share one, so it's picked for them.
      const locationId = s.locationId ?? (ids.length > 1 ? null : emp?.locationId ?? null);
      await checkLocation(tx, u.propertyId, locationId);
      people.push({ employeeId, who, locationId, roleId });
    }
    for (const { employeeId, who, locationId, roleId } of people) for (const date of dates) {
      const when = instants(date, s.start, s.end, timezone);
      // The automatic clock-out limit must not close a clock-in before the shift ends.
      if (s.online && when.endAt - when.startAt > settings.autoClockOutMinutes * 60_000)
        throw new Invalid(`An online shift can be at most ${hm(settings.autoClockOutMinutes)} long (the automatic clock-out limit in Settings).`);
      if (await clash(tx, employeeId, when, s.id)) throw new Invalid(`${who ? `${who} already has` : "They already have"} a shift at that time on ${day(date)}. Nothing was saved.`);
      const row = { employeeId, roleId, locationId, ...when, note: s.note, online: s.online, updatedBy: u.userId, updatedAt: now };
      const id = before?.id ?? randomUUID();
      if (before) await tx.update("scheduledShifts", id, row);
      else await tx.insert("scheduledShifts", { id, propertyId: u.propertyId, ...row });
      await writeAudit(tx, u, before ? "schedule.update" : "schedule.add", id, {
        ...(before && { from: { roleId: before.roleId, locationId: before.locationId, startAt: before.startAt, endAt: before.endAt, online: !!before.online } }),
        employeeId, roleId, locationId, ...when, online: s.online, ...(dates.length > 1 && { repeat: s.repeat }) });
    }
    return dates.length * people.length;
  });
}

export async function deleteShift(db: Conn, actor: Actor, id: string) {
  const u = need(actor, "schedule", 2);
  await db.transaction(async (tx) => {
    const s = await tx.get("scheduledShifts", id);
    if (!s || s.propertyId !== u.propertyId) return; // already gone: that's what was asked for
    checkSees(u, await tx.get("employees", s.employeeId));
    await tx.remove("scheduledShifts", id);
    await writeAudit(tx, u, "schedule.delete", id, { employeeId: s.employeeId, roleId: s.roleId, locationId: s.locationId, startAt: s.startAt, endAt: s.endAt });
  });
}

// Copy a week (the shifts at some locations, or all) to the next one at the same clock times. Shifts that don't fit (a clash, a person or job that's gone) are skipped.
export async function copyWeek(db: Conn, actor: Actor, anyDate: string, now = Date.now(), locationId?: Filter) {
  const u = need(actor, "schedule", 2), week = await scheduleView(db, u, { by: "week", date: anyDate, locationId }); // only the people they see
  const all = week.people.flatMap((s) => s.shifts);
  return db.transaction(async (tx) => {
    let copied = 0;
    for (const s of all) {
      let when;
      try { when = instants(plusDays(s.date, 7), s.start, s.end, week.timezone); } catch { continue; }
      if (!(await canWork(tx, u.propertyId, s.employeeId, s.roleId)) || (await clash(tx, s.employeeId, when, null))) continue;
      await tx.insert("scheduledShifts", { id: randomUUID(), propertyId: u.propertyId, employeeId: s.employeeId, roleId: s.roleId, locationId: s.locationId, ...when, note: s.note, online: s.online, updatedBy: u.userId, updatedAt: now });
      copied++;
    }
    if (copied) await writeAudit(tx, u, "schedule.copy_week", week.next, { from: week.start, copied, skipped: all.length - copied });
    return { copied, skipped: all.length - copied };
  });
}

// Everything the worker portal shows, for one week or month (this week by default): their own shifts and their own hours worked.
export async function personPortal(db: Conn, actor: Actor, q: { by?: "week" | "month"; date?: string } = {}, now = Date.now()) {
  if (actor.kind !== "employee") throw new Forbidden();
  const me = { propertyId: actor.propertyId, employeeId: actor.employeeId };
  const { settings, timezone: tz, name: organization } = await getProperty(db, actor.propertyId);
  const today = localDate(now, tz), by = q.by ?? "week";
  const r = rangeFor(by, validDate(q.date, today), settings.workweekStartDay);
  const person = await db.get("employees", actor.employeeId);
  if (!person || person.propertyId !== actor.propertyId) throw new Forbidden();

  const names = await labels(db, actor.propertyId);
  const shown = (s: ScheduledShift) => ({ id: s.id, job: names.job.get(s.roleId) ?? "", location: s.locationId ? names.location.get(s.locationId) ?? null : null, startAt: s.startAt, endAt: s.endAt, note: s.note, online: !!s.online });
  const shifts = (await db.find("scheduledShifts", { eq: me, where: [["startAt", ">=", midnight(r.start, tz)], ["startAt", "<", midnight(plusDays(r.end, 1), tz)]], orderBy: [["startAt", "asc"]] }))
    .filter((s) => names.job.has(s.roleId)).map(shown);
  // The next shift that hasn't ended: it started at most 16 hours ago (no two of theirs overlap, so a few are enough to look at).
  const soon = await db.find("scheduledShifts", { eq: me, where: [["startAt", ">", now - MAX_SHIFT_MS]], orderBy: [["startAt", "asc"]], limit: 3 });
  const nextRow = soon.find((s) => s.endAt > now && names.job.has(s.roleId));
  const next = nextRow ? shown(nextRow) : null;
  // Today's online shifts, and yesterday's still going overnight (at most 16 hours long): Clock in and out are on this page.
  const recent = await db.find("scheduledShifts", { eq: me, where: [["startAt", ">=", Math.min(midnight(today, tz), now - MAX_SHIFT_MS)], ["startAt", "<", midnight(plusDays(today, 1), tz)]], orderBy: [["startAt", "asc"]] });
  const online = (await portalClock(db, actor, recent.filter((s) => names.job.has(s.roleId)), today, tz, now)).map(({ shift, ...c }) => ({ ...c, ...shown(shift) }));

  // Hours worked in the range: whole weeks plus a day each side, so overnight shifts pair up.
  const worked = computeTimesheet((await listPunches(db, actor, { employeeId: actor.employeeId,
    from: midnight(plusDays(weekStart(r.start, settings.workweekStartDay), -1), tz), to: midnight(plusDays(weekStart(r.end, settings.workweekStartDay), 8), tz) })).map(toEngine),
  { settings, timezone: tz, now, from: r.start, to: r.end });
  // The newest change to their schedule, deleted shifts included (those only live on in the audit log).
  const lastEdit = await db.first("scheduledShifts", { eq: me, orderBy: [["updatedAt", "desc"]] });
  const lastDelete = await db.first("auditLog", { eq: { propertyId: actor.propertyId, action: "schedule.delete", employeeId: actor.employeeId }, orderBy: [["at", "desc"]] });
  return {
    organization, timezone: tz, today, limit: person.weeklyLimitMinutes, by, ...r, current: r.start <= today && today <= r.end,
    previous: stepRange(by, r.start, -1), next: stepRange(by, r.start, 1),
    nextShift: next && { ...next, date: localDate(next.startAt, tz) }, online,
    shifts: shifts.map((s) => ({ ...s, date: localDate(s.startAt, tz), over: s.endAt <= now })), planned: plannedMinutes(shifts),
    worked: { minutes: bucketTotal(worked.totals), onShift: worked.shifts.some((s) => s.open), waiting: worked.shifts.filter((s) => s.flags.some((f) => MUST_FIX.includes(f))).length },
    updatedAt: Math.max(lastEdit?.updatedAt ?? 0, lastDelete?.at ?? 0) || null,
  };
}
