// THE hours engine. Single source of truth for shifts, breaks, overtime and flags.
// Pure: no database, no clock (pass `now`). Times are UTC ms; days and weeks use the property's timezone.
import { DateTime } from "luxon";
import type { Settings } from "./settings.ts";
import { localDate } from "./time.ts";

export type PunchType = "in" | "out" | "break_start" | "break_end";
export type Punch = {
  id: string; type: PunchType; at: number; roleId: string | null;
  source: "kiosk" | "manager" | "system" | "portal"; offline: boolean;
  onlineEnd?: boolean; // an online shift's automatic clock-out at its scheduled end: paid, but flagged
};
export type Flag =
  | "missing_in" | "missing_out" | "auto_clock_out" // not paid until a manager fixes the shift
  | "unpaired_break" | "long_shift" | "offline" | "edited"
  | "online_auto_out"; // clocked out automatically at the end of an online shift: paid up to then (owner's decision), worth a look
type Bucket = { regular: number; overtime: number; doubleTime: number }; // minutes
export type Break = { start: number; end: number; minutes: number; paid: boolean };
export type Shift = {
  workday: string; // local date the shift started (YYYY-MM-DD)
  roleId: string | null;
  inAt: number | null; outAt: number | null;
  open: boolean; // clocked in right now
  breaks: Break[];
  paidMinutes: number;
  pay: Bucket;
  flags: Flag[];
  punches: Punch[];
};
export type Timesheet = { shifts: Shift[]; totals: Bucket; byRole: Record<string, Bucket>; weeks: { start: string; totals: Bucket }[] }; // weeks are always whole

const MIN = 60_000;
// The kiosk no longer has a Break button. Breaks recorded before that still count: under 20 minutes is paid (federal rule).
const PAID_BREAK_UNDER = 20;
const zero = (): Bucket => ({ regular: 0, overtime: 0, doubleTime: 0 });
const add = (a: Bucket, b: Bucket) => { a.regular += b.regular; a.overtime += b.overtime; a.doubleTime += b.doubleTime; };
const over = (before: number, added: number, limit: number) => Math.max(0, before + added - Math.max(before, limit)); // part of `added` past `limit`

// Neutral rounding: to the nearest step; exact halves go to the even step, so neither side gains.
// ponytail: steps align to UTC, which matches local time only for whole-hour offsets (all US zones).
export function roundTime(at: number, stepMinutes: number) {
  if (!stepMinutes) return at;
  const q = at / (stepMinutes * MIN), f = Math.floor(q), r = q - f;
  return (r > 0.5 || (r === 0.5 && f % 2 === 1) ? f + 1 : f) * stepMinutes * MIN;
}

export function weekStart(date: string, startDay: number) {
  const d = DateTime.fromISO(date, { zone: "utc" });
  return d.minus({ days: (d.weekday % 7 - startDay + 7) % 7 }).toISODate()!;
}

export const plusDays = (date: string, days: number) => DateTime.fromISO(date, { zone: "utc" }).plus({ days }).toISODate()!;

// The day, week or month a date is in (local dates, inclusive). Every screen that picks dates uses this.
type By = "day" | "week" | "month";
export function rangeFor(by: By, date: string, workweekStartDay: number) {
  if (by === "day") return { start: date, end: date };
  if (by === "week") { const start = weekStart(date, workweekStartDay); return { start, end: plusDays(start, 6) }; }
  const d = DateTime.fromISO(date, { zone: "utc" });
  return { start: d.startOf("month").toISODate()!, end: d.endOf("month").toISODate()! };
}

// The day, week or month before (-1) or after (+1) the one that starts on `start`.
export const stepRange = (by: By, start: string, n: number) =>
  by === "month" ? DateTime.fromISO(start, { zone: "utc" }).plus({ months: n }).toISODate()! : plusDays(start, by === "week" ? 7 * n : n);

// A date from the address bar, or `fallback` if it isn't a real YYYY-MM-DD date.
export const validDate = (raw: unknown, fallback: string) =>
  typeof raw === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw) && DateTime.fromISO(raw).isValid ? raw : fallback;

export const bucketTotal = (b: Bucket) => b.regular + b.overtime + b.doubleTime;

// Planned length of scheduled shifts, start to end. Breaks aren't planned, so none are taken off.
export const plannedMinutes = (shifts: { startAt: number; endAt: number }[]) => shifts.reduce((m, s) => m + (s.endAt - s.startAt) / MIN, 0);

// Pair punches into shifts and work out paid minutes and flags for each.
export function buildShifts(punches: Punch[], s: Settings, tz: string, now: number): Shift[] {
  const seen = new Set<string>(); // the same punch twice (e.g. offline re-sync) counts once
  const sorted = punches
    .filter((p) => !seen.has(p.id) && !!seen.add(p.id))
    .sort((a, b) => a.at - b.at);
  // Out of one shift and into the next at the very same time: the clock-out comes first, whichever way they were stored.
  for (let i = 0, on = false; i < sorted.length; i++) {
    const next = sorted[i + 1];
    if (on && sorted[i].type === "in" && next?.type === "out" && next.at === sorted[i].at) [sorted[i], sorted[i + 1]] = [next, sorted[i]];
    on = sorted[i].type !== "out";
  }

  const shifts: Shift[] = [];
  let cur: Shift | null = null;
  let breakStart: number | null = null;

  const open = (p: Punch, missingIn: boolean): Shift => {
    const sh: Shift = { workday: localDate(p.at, tz), roleId: p.roleId, inAt: missingIn ? null : p.at, outAt: null, open: false,
      breaks: [], paidMinutes: 0, pay: zero(), flags: missingIn ? ["missing_in"] : [], punches: [] };
    shifts.push(sh);
    breakStart = null;
    return sh;
  };

  for (const raw of sorted) {
    const p = { ...raw, at: roundTime(raw.at, s.roundingMinutes) };
    if (p.type === "in" && cur) { cur.flags.push("missing_out"); finish(cur, breakStart, s); cur = null; }
    // An automatic clock-out only stands in for a missing one: once the shift has a real clock-out (or its clock-in is gone), it's nothing.
    if (!cur && p.type === "out" && p.source === "system") continue;
    if (!cur) cur = open(p, p.type !== "in");
    cur.punches.push(p);
    if (p.type === "break_start") {
      if (breakStart !== null) cur.flags.push("unpaired_break");
      breakStart = p.at;
    } else if (p.type === "break_end") {
      if (breakStart === null) cur.flags.push("unpaired_break");
      else {
        const minutes = (p.at - breakStart) / MIN;
        cur.breaks.push({ start: breakStart, end: p.at, minutes, paid: minutes < PAID_BREAK_UNDER });
        breakStart = null;
      }
    } else if (p.type === "out") {
      cur.outAt = p.at;
      if (p.source === "system") cur.flags.push(p.onlineEnd ? "online_auto_out" : "auto_clock_out");
      finish(cur, breakStart, s);
      cur = null;
    }
  }
  if (cur) {
    if (cur.inAt !== null && now - cur.inAt < s.autoClockOutMinutes * MIN) cur.open = true;
    else cur.flags.push("missing_out");
    finish(cur, breakStart, s);
  }
  return shifts;
}

function finish(sh: Shift, pendingBreak: number | null, s: Settings) {
  if (pendingBreak !== null) sh.flags.push("unpaired_break");
  if (sh.punches.some((p) => p.offline)) sh.flags.push("offline");
  if (sh.punches.some((p) => p.source === "manager")) sh.flags.push("edited");
  const blocked = sh.inAt === null || sh.outAt === null || sh.flags.includes("auto_clock_out");
  if (blocked) return; // never paid silently: a manager has to fix it first

  const span = (sh.outAt! - sh.inAt!) / MIN;
  sh.paidMinutes = span - sh.breaks.filter((b) => !b.paid).reduce((m, b) => m + b.minutes, 0);
  if (span > s.longShiftMinutes) sh.flags.push("long_shift");
}

// Split each shift's paid minutes into regular / overtime / double time.
// Daily rules (if set) apply first; weekly overtime then counts only the remaining regular minutes,
// in the order they were worked, across all roles. A shift counts toward the week of the day it started.
// A range can cut a week in two (a month, say): pass the punches of the whole weeks it touches. Overtime is worked out over
// the full week, then only the range's own shifts are returned and totalled.
export function computeTimesheet(
  punches: Punch[],
  o: { settings: Settings; timezone: string; now: number; from?: string; to?: string }, // optional workday range, inclusive
): Timesheet {
  const s = o.settings;
  const week = (date: string) => weekStart(date, s.workweekStartDay);
  const inRange = (sh: Shift) => (!o.from || sh.workday >= o.from) && (!o.to || sh.workday <= o.to);
  const shifts = buildShifts(punches, s, o.timezone, o.now)
    .filter((sh) => (!o.from || week(sh.workday) >= week(o.from)) && (!o.to || week(sh.workday) <= week(o.to)));

  const weeks = new Map<string, Shift[]>();
  for (const sh of shifts) {
    const w = week(sh.workday);
    weeks.set(w, [...(weeks.get(w) ?? []), sh]);
  }

  const totals = zero(), byRole: Record<string, Bucket> = {}, weekTotals: Timesheet["weeks"] = [];
  for (const [start, list] of [...weeks].sort(([a], [b]) => a.localeCompare(b))) {
    const wt = zero();
    let weekly = 0;
    const daily = new Map<string, number>();
    for (const sh of list) {
      let m = sh.paidMinutes;
      if (s.dailyOvertimeAfterMinutes !== null) {
        const before = daily.get(sh.workday) ?? 0;
        daily.set(sh.workday, before + m);
        sh.pay.doubleTime = s.dailyDoubleTimeAfterMinutes !== null ? over(before, m, s.dailyDoubleTimeAfterMinutes) : 0;
        sh.pay.overtime = over(before, m, s.dailyOvertimeAfterMinutes) - sh.pay.doubleTime;
        m -= sh.pay.overtime + sh.pay.doubleTime;
      }
      const weeklyOt = over(weekly, m, s.weeklyOvertimeAfterMinutes);
      weekly += m;
      sh.pay.overtime += weeklyOt;
      sh.pay.regular = m - weeklyOt;
      add(wt, sh.pay);
      if (!inRange(sh)) continue;
      add((byRole[sh.roleId ?? "none"] ??= zero()), sh.pay);
      add(totals, sh.pay);
    }
    weekTotals.push({ start, totals: wt });
  }
  return { shifts: shifts.filter(inRange), totals, byRole, weeks: weekTotals };
}
