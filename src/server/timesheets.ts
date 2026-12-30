// Timesheets for managers: hours between two dates, and who is working now.
import { DateTime } from "luxon";
import type { Conn } from "./db/client.ts";
import type { Punch as PunchRow } from "./db/schema.ts";
import { effectivePunches, filterIds, getProperty, inFilter, levelOf, listEmployees, need, punchHistoryByEmployee, queryId, seesType, type Actor, type Filter, type Section } from "./access.ts";
import { computeTimesheet, plusDays, rangeFor, validDate, weekStart, type Flag, type Punch, type Timesheet } from "../lib/hours.ts";
import { employeeState, stateFromPunches } from "./kiosk.ts";
import { jobsByEmployee } from "./admin.ts";
import { localDate } from "../lib/time.ts";

// Shifts with these pay 0 until a manager fixes them.
export const MUST_FIX: Flag[] = ["missing_in", "missing_out", "auto_clock_out"];
const REVIEW: Flag[] = [...MUST_FIX, "online_auto_out", "unpaired_break", "long_shift", "offline"];

export const toEngine = (p: PunchRow): Punch => ({ id: p.id, type: p.type, at: p.at, roleId: p.roleId, source: p.source, offline: p.offline, ...(p.onlineEnd && { onlineEnd: true }) });

const requireUser = (actor: Actor, section: Section = "timesheets") => need(actor, section, 1);

// The longest range the Timesheets page and the Excel file cover, in days.
export const MAX_DAYS = 366;
const DAY = 24 * 3600_000;

// Hours for everyone from one date to another: one hours-engine run each. No approval: hours are tracked, and every
// correction is logged with a reason. Shifts with a missing or automatic punch pay 0 until a manager fixes them.
// Dates that aren't real YYYY-MM-DD dates mean this week; dates the wrong way round are swapped; at most MAX_DAYS days.
// locationId, personId and workerTypeId narrow it to some locations, people or kinds of worker (Employee, Security guard...).
export async function rangeView(db: Conn, actor: Actor, q: { from: unknown; to: unknown; locationId?: Filter; personId?: Filter; workerTypeId?: Filter }, now = Date.now()) {
  const user = requireUser(actor);
  const { timezone, settings, name: propertyName } = await getProperty(db, user.propertyId);
  const today = localDate(now, timezone), week = rangeFor("week", today, settings.workweekStartDay);
  let start = validDate(q.from, week.start), end = validDate(q.to, week.end);
  if (end < start) [start, end] = [end, start];
  if (end > plusDays(start, MAX_DAYS - 1)) end = plusDays(start, MAX_DAYS - 1);
  const range = { start, end };

  // Whole weeks (overtime counts by week) plus a day each side so overnight shifts pair up; shifts are then kept by the day they started.
  const from = DateTime.fromISO(weekStart(range.start, settings.workweekStartDay), { zone: timezone }).minus({ days: 1 }).toMillis();
  const to = DateTime.fromISO(weekStart(range.end, settings.workweekStartDay), { zone: timezone }).plus({ days: 8 }).toMillis();

  const [jobs, roles, users, locations, types, punches] = await Promise.all([
    jobsByEmployee(db, user.propertyId),
    db.find("roles", { eq: { propertyId: user.propertyId } }),
    db.find("users", { eq: { propertyId: user.propertyId } }),
    db.find("locations", { eq: { propertyId: user.propertyId } }),
    db.find("workerTypes", { eq: { propertyId: user.propertyId } }),
    punchHistoryByEmployee(db, user, { from, to }),
  ]);
  const roleNames: Record<string, string> = Object.fromEntries(roles.map((r) => [r.id, r.name]));
  const editors = Object.fromEntries(users.map((u) => [u.id, u.name]));
  const locationNames = new Map(locations.map((c) => [c.id, c.name]));
  const typeById = new Map(types.map((t) => [t.id, t]));
  const effectiveIds = new Set((await effectivePunches(db, user.propertyId, [...punches.values()].flat())).map((p) => p.id));

  const rows = (await listEmployees(db, user, q.locationId, q.workerTypeId)).filter((e) => inFilter(q.personId, e.id)).map((e) => {
    const history = punches.get(e.id) ?? [];
    const effective = history.filter((p) => effectiveIds.has(p.id));
    const sheet: Timesheet = computeTimesheet(effective.map(toEngine), { settings, timezone, now, from: range.start, to: range.end });
    const myJobs = jobs.filter((j) => j.employeeId === e.id).map((j) => ({ ...j, role: j.name })).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
    const type = typeById.get(e.workerTypeId ?? "");
    return { employee: e, location: locationNames.get(e.locationId ?? "") ?? "", workerType: type?.name ?? "", idLabel: type?.idLabel ?? "ID", inPayExport: type?.inPayExport ?? true,
      department: myJobs[0]?.department ?? "", jobs: myJobs, sheet, history };
  }).filter((r) => r.employee.active || r.sheet.shifts.length > 0 || filterIds(q.personId).includes(r.employee.id));

  const review = rows.flatMap((r) => r.sheet.shifts
    .filter((sh) => sh.flags.some((f) => REVIEW.includes(f)))
    .map((sh) => ({ employeeId: r.employee.id, name: `${r.employee.firstName} ${r.employee.lastName}`, department: r.department, workerType: r.workerType, shift: sh })))
    .sort((a, b) => Number(b.shift.flags.some((f) => MUST_FIX.includes(f))) - Number(a.shift.flags.some((f) => MUST_FIX.includes(f))));

  // Someone said these hours look wrong.
  const openRequests = await db.count("correctionRequests", { eq: { propertyId: user.propertyId, status: "open" },
    where: [["workDate", ">=", range.start], ["workDate", "<=", range.end]] });

  const type = typeById.get(queryId(q.workerTypeId) ?? "");
  // Shown under a heading per worker type, unless there's one type to show or one person.
  const grouped = types.filter((t) => seesType(user, t.id)).length > 1 && filterIds(q.workerTypeId).length !== 1 && filterIds(q.personId).length !== 1;
  return {
    grouped, propertyName, timezone, settings, today, range, roleNames,
    locationId: filterIds(q.locationId), locationName: filterIds(q.locationId).map((id) => locationNames.get(id)).filter(Boolean).join(" and ") || null,
    personIds: filterIds(q.personId), workerTypeId: filterIds(q.workerTypeId), workerTypeNames: filterIds(q.workerTypeId).flatMap((id) => typeById.get(id)?.name ?? []),
    // What the ID column is called: the picked type's label, or that of the only type there is, else just "ID".
    idLabel: type?.idLabel ?? (types.length === 1 ? types[0].idLabel : "ID"),
    editors, rows, review, openRequests,
    mustFix: review.filter((r) => r.shift.flags.some((f) => MUST_FIX.includes(f))).length,
    photoCutoff: now - settings.photoRetentionDays * DAY, // older photos have been deleted
  };
}
export type RangeView = Awaited<ReturnType<typeof rangeView>>;

// Who is clocked in right now, and who is on a break. Uses the same rules as the kiosk (hours engine).
export async function whosWorking(db: Conn, actor: Actor, locationId?: Filter, now = Date.now()) {
  const user = requireUser(actor, "now");
  const { settings, timezone } = await getProperty(db, user.propertyId);
  const typeNames = new Map((await db.find("workerTypes", { eq: { propertyId: user.propertyId } })).map((t) => [t.id, t.name]));
  const roleNames = new Map((await db.find("roles", { eq: { propertyId: user.propertyId } })).map((r) => [r.id, r.name]));
  const recent = await punchHistoryByEmployee(db, user, { from: now - 2 * DAY, to: now + 60_000 });
  const keep = new Set((await effectivePunches(db, user.propertyId, [...recent.values()].flat())).map((p) => p.id));
  return (await listEmployees(db, user, locationId)).filter((e) => e.active).flatMap((e) => {
    const mine = (recent.get(e.id) ?? []).filter((p) => keep.has(p.id));
    const st = stateFromPunches(mine.map(toEngine), settings, timezone, now);
    if (st.state === "out") return [];
    const clockIn = mine.find((p) => p.id === st.inId); // by id: with rounding on, the shift's start isn't the punch's own time
    return [{ id: e.id, name: `${e.firstName} ${e.lastName}`, workerTypeId: e.workerTypeId, workerType: typeNames.get(e.workerTypeId ?? "") ?? "", job: roleNames.get(st.roleId ?? "") ?? "", onBreak: st.state === "break",
      since: st.since!, breakSince: st.breakSince, photo: clockIn?.photo ?? null, offline: !!clockIn?.offline, online: clockIn?.source === "portal",
      minutesIn: (now - st.since!) / 60_000, minutesOnBreak: st.breakSince ? (now - st.breakSince) / 60_000 : null }];
  }).sort((a, b) => a.since - b.since);
}

// Whether this person may open a kiosk photo: the same rules as the pages that show it. Timesheets shows every punch's photo;
// Who's working now shows only the clock-in of someone on shift. Both only for the worker types they look after.
export async function maySeePhoto(db: Conn, actor: Actor, rel: string, now = Date.now()) {
  if (actor.kind !== "user") return false;
  const timesheets = levelOf(actor, "timesheets") > 0;
  const punchId = rel.split("/").at(-1)!.replace(/\.jpg$/, "");
  const punch = await db.get("punches", punchId);
  // A rejected offline punch: nobody knows whose it is, so only for those who see every worker type.
  if (!punch) return timesheets && !actor.types && !!(await db.first("auditLog", { eq: { propertyId: actor.propertyId, action: "kiosk.offline_punch_rejected", entityId: punchId } }));
  if (punch.propertyId !== actor.propertyId || punch.photo !== rel) return false;
  if (!seesType(actor, (await db.get("employees", punch.employeeId))?.workerTypeId ?? null)) return false;
  return timesheets || (levelOf(actor, "now") > 0 && (await employeeState(db, punch.propertyId, punch.employeeId, now)).inId === punch.id);
}
