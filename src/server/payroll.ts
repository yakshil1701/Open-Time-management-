// Hours and pay for one person, one location or all, between two dates: the Timesheets table and its Excel file.
// Every shift says where it stands (a missing punch pays 0 until fixed), and the file says so at the top.
import { DateTime } from "luxon";
import { z } from "zod";
import type { Conn } from "./db/client.ts";
import { filterIds, need, writeAudit, type Actor, type Filter } from "./access.ts";
import { Invalid, listLocations, listWorkerTypes } from "./admin.ts";
import { MAX_DAYS, MUST_FIX, rangeView, type RangeView } from "./timesheets.ts";
import { sha256 } from "./secrets.ts";
import { bucketTotal, plusDays } from "../lib/hours.ts";
import { clock, datesLabel, groupByType } from "../lib/format.ts";
import { localDate } from "../lib/time.ts";
import { dateCell, xlsx, type Cell } from "../lib/xlsx.ts";

const round2 = (n: number) => Math.round(n * 100) / 100;
const h2 = (minutes: number) => round2(minutes / 60).toFixed(2);

const PUNCH_NAME = { in: "Clock-in", out: "Clock-out", break_start: "Break start", break_end: "Break end" } as const;

type ShiftStatus = "OK" | "Needs fixing" | "On shift now" | "OK, online auto clock-out";
type Who = { employeeId: string; name: string; personId: string; location: string; workerType: string };
type ShiftLine = Who & { job: string; workday: string; inAt: number | null; outAt: number | null; minutes: number; rateCents: number | null; pay: number | null; edited: boolean; status: ShiftStatus; notes: string[] };
type JobLine = Who & { department: string; job: string; rateCents: number | null; hours: number; pay: number | null; notes: string[] };

export const sum = (lines: { hours: number; pay: number | null }[]) => ({ hours: round2(lines.reduce((t, l) => t + l.hours, 0)), pay: round2(lines.reduce((t, l) => t + (l.pay ?? 0), 0)) });

// Pay lines (one per person per job) and shift lines for the people and dates in a range view.
// Worker types left out of the pay export (Settings) are left out here.
export function payReport(v: RangeView) {
  const { settings } = v;
  const jobName = (id: string | null) => v.roleNames[id ?? ""] ?? "No job set";
  const overtimeName = settings.dailyOvertimeAfterMinutes === null ? `Over ${round2(settings.weeklyOvertimeAfterMinutes / 60)} h` : "Overtime";
  const shifts: ShiftLine[] = [], lines: JobLine[] = [];
  for (const { employee: e, location, workerType, jobs, sheet, history, inPayExport } of v.rows) {
    if (!inPayExport) continue;
    const who: Who = { employeeId: e.id, name: `${e.firstName} ${e.lastName}`, personId: e.payrollId ?? "", location, workerType };
    const byId = new Map(history.map((p) => [p.id, p]));
    for (const s of sheet.shifts) {
      const rateCents = jobs.find((j) => j.roleId === s.roleId)?.rateCents ?? null;
      // What a manager changed on it, and why.
      const notes = s.punches.flatMap(({ id }) => {
        const p = byId.get(id)!, was = byId.get(p.replacesId ?? "");
        return p.source !== "manager" ? [] : [`${PUNCH_NAME[p.type]} ${p.replacesId ? `changed${was ? ` from ${clock(was.at, v.timezone)}` : ""}` : "added"} by ${v.editors[p.editedBy ?? ""] ?? "a manager"}: ${p.reason}`];
      });
      shifts.push({ ...who, notes, rateCents, pay: rateCents === null ? null : (s.paidMinutes * rateCents) / 6000, job: jobName(s.roleId), workday: s.workday, inAt: s.inAt, outAt: s.outAt, minutes: s.paidMinutes,
        edited: s.flags.includes("edited"),
        status: s.open ? "On shift now" : s.flags.some((f) => MUST_FIX.includes(f)) ? "Needs fixing" : s.flags.includes("online_auto_out") ? "OK, online auto clock-out" : "OK" });
    }
    // One line per job. Notes about the person's weeks go on their first line.
    Object.entries(sheet.byRole).forEach(([roleId, pay], i) => {
      const minutes = bucketTotal(pay), job = jobs.find((j) => j.roleId === roleId), hours = round2(minutes / 60), overtime = pay.overtime + pay.doubleTime;
      const notes = i > 0 ? [] : sheet.weeks.filter((w) => bucketTotal(w.totals) > e.weeklyLimitMinutes)
        .map((w) => `Over the ${round2(e.weeklyLimitMinutes / 60)} h limit: ${h2(bucketTotal(w.totals))} h in the week of ${DateTime.fromISO(w.start).toFormat("MMM d")}`);
      if (overtime > 0) notes.push(`${overtimeName}, check overtime (${h2(overtime)} h)`);
      if (!job && hours > 0) notes.push("No hourly rate for this job now, so no pay is shown");
      lines.push({ ...who, department: job?.department ?? "", job: jobName(roleId), rateCents: job?.rateCents ?? null, hours,
        pay: job ? Math.round((minutes * job.rateCents) / 60) / 100 : null, notes }); // from the exact minutes, not the rounded hours
    });
  }
  const count = (...of: ShiftStatus[]) => shifts.filter((s) => of.includes(s.status)).length;
  const picked = v.rows.filter((r) => v.personIds.includes(r.employee.id)).map((r) => r.employee), person = picked.length === 1 ? picked[0] : null;
  return {
    organization: v.propertyName, timezone: v.timezone, ...v.range, label: datesLabel(v.range), location: v.locationId, person: person?.id ?? null,
    workerType: v.workerTypeId, idLabel: v.idLabel,
    who: picked.length ? picked.map((e) => `${e.firstName} ${e.lastName}`).join(", ")
      : `All ${[v.locationName, v.workerTypeNames.length ? v.workerTypeNames.map(plural).join(" and ") : "people"].filter(Boolean).join(" ")}`,
    lines, shifts, grouped: v.grouped,
    totals: sum(lines),
    needsFixing: count("Needs fixing"), onShift: count("On shift now"), onlineAuto: count("OK, online auto clock-out"),
  };
}
type Report = ReturnType<typeof payReport>;

// One id, several (?location=a&location=b) or none (all).
const ids = z.preprocess((v) => filterIds(v as Filter), z.array(z.string().max(100)).max(500));
// shifts=1 puts a Shifts sheet in front of the Summary in the Excel file.
// "Security guard" -> "security guards", for "All Downtown security guards".
const plural = (name: string) => `${name.toLowerCase()}${/s$/i.test(name) ? "" : "s"}`;

const filterSchema = z.object({ from: z.iso.date(), to: z.iso.date(), location: ids, person: ids, type: ids, shifts: z.literal("1").optional() })
  .refine((f) => f.from <= f.to, "The end date is before the start date.")
  .refine((f) => f.to <= plusDays(f.from, MAX_DAYS - 1), "Pick at most a year.");

// For the Excel file: the filters come straight from the address, so anything odd is refused rather than guessed.
export async function payrollReport(db: Conn, actor: Actor, filter: unknown, now = Date.now()) {
  need(actor, "timesheets", 1);
  const parsed = filterSchema.safeParse(filter);
  if (!parsed.success) throw new Invalid(parsed.error.issues.find((i) => i.code === "custom")?.message ?? "Pick dates and a person from the lists.");
  const { from, to, location, person, type } = parsed.data;
  const known = (list: { id: string }[], picked: string[]) => picked.every((id) => list.some((x) => x.id === id));
  if (!known(await listLocations(db, actor), location)) throw new Invalid("Pick a location from the list.");
  if (!known(await listWorkerTypes(db, actor), type)) throw new Invalid("Pick a worker type from the list.");
  const v = await rangeView(db, actor, { from, to, locationId: location, personId: person, workerTypeId: type }, now);
  if (!known(v.rows.map((r) => r.employee), person)) throw new Invalid("That person isn't on the list.");
  return payReport(v);
}

// Shifts with a missing punch pay 0 until fixed, and a shift still going isn't counted yet: say so, so nobody pays from a partial file.
// Online shifts closed automatically at their scheduled end are paid, but someone should look at them.
export function statusNote({ shifts, needsFixing, onShift, onlineAuto }: Pick<Report, "shifts" | "needsFixing" | "onShift" | "onlineAuto">) {
  if (!shifts.length) return "No hours recorded for these dates.";
  const parts = [
    needsFixing && `${needsFixing} ${needsFixing === 1 ? "shift needs fixing and pays" : "shifts need fixing and pay"} 0 until then`,
    onShift && `${onShift} ${onShift === 1 ? "person is" : "people are"} on shift now, not counted yet`,
  ].filter(Boolean);
  if (parts.length) return `Not complete: ${parts.join(", and ")}.`;
  return onlineAuto ? `Every shift is counted. Check ${onlineAuto === 1 ? "1 online shift" : `${onlineAuto} online shifts`} clocked out automatically at the scheduled end, paid up to then.` : "Every shift is complete.";
}

export async function payrollExcel(db: Conn, actor: Actor, filter: unknown, now = Date.now()) {
  const r = await payrollReport(db, actor, filter, now), tz = r.timezone, withShifts = filterSchema.parse(filter).shifts === "1";
  const head = (names: string[]): Cell[] => names.map((v) => ({ v, style: "header" }));
  // "Employee ID" -> "Employee", "Guard ID" -> "Guard"; a plain "ID" -> "Name".
  const person = r.idLabel.replace(/\s*ID$/i, "").trim() || "Name";
  const time = (at: number | null, workday: string) => (at === null ? "Missing" : `${clock(at, tz)}${localDate(at, tz) > workday ? " (next day)" : ""}`);
  const totalRow = (name: string, t: { hours: number; pay: number }): Cell[] => [{ v: name, style: "bold" }, null, null, null, null, null, { v: t.hours, style: "boldHours" }, { v: t.pay, style: "boldMoney" }];
  const groups = groupByType(r.lines, r.grouped);
  const file = xlsx([
    // First, so the file opens on the clock-in and clock-out times that were asked for.
    ...(!withShifts ? [] : [{
      name: "Shifts", widths: [24, 13, ...(r.grouped ? [18] : []), 14, 26, 18, 12, 20, 10, 16, 18], headerRow: 1,
      rows: [
        head([person, r.idLabel, ...(r.grouped ? ["Worker type"] : []), "Location", "Job", "Date", "Clock in", "Clock out", "Hours", "Status", "Edited by manager"]),
        // Exact hours, shown to 2 decimals, so adding the column up in Excel agrees with the Summary.
        ...groupByType(r.shifts, r.grouped).flatMap((g) => g.rows).map((s): Cell[] => [s.name, s.personId, ...(r.grouped ? [s.workerType] : []), s.location, s.job, dateCell(s.workday), time(s.inAt, s.workday), s.status === "On shift now" ? null : time(s.outAt, s.workday),
          { v: s.minutes / 60, style: "hours" }, s.status === "OK" ? s.status : { v: s.status, style: "warn" }, s.edited ? "Yes" : null]),
      ],
    }]),
    {
      name: "Summary", widths: r.person ? [24, 20, 20, 26, 26, 19, 10, 13, 90] : [24, 13, 14, 20, 26, 13, 10, 13, 70],
      rows: [
        [{ v: `${r.organization}: hours and pay`, style: "bold" }],
        [`${r.label}, ${r.who}`],
        [{ v: statusNote(r), style: r.needsFixing || r.onShift || r.onlineAuto ? "warn" : "plain" }],
        ["Pay is hours x the person's current hourly rate, before tax. No extra overtime pay is added."],
        [],
        head([person, r.idLabel, "Location", "Department", "Job", "Hourly rate", "Hours", "Pay", "Notes"]),
        ...groups.flatMap((g): Cell[][] => [...(g.type ? [[{ v: g.type, style: "bold" }] as Cell[]] : []), ...g.rows.map((l): Cell[] => [l.name, l.personId, l.location, l.department, l.job, l.rateCents === null ? null : { v: l.rateCents / 100, style: "money" },
          { v: l.hours, style: "hours" }, l.pay === null ? null : { v: l.pay, style: "money" }, l.notes.join(". ")]),
          ...(groups.length > 1 ? [totalRow(`${g.type} total`, sum(g.rows)), []] : [])]),
        totalRow("Total", r.totals),
        // One person: every shift is right here, below their totals (the rate, Hours and Pay line up with the columns above).
        ...(!r.person ? [] : [[], [{ v: "Every shift", style: "bold" }] as Cell[], head(["Date", "Clock in", "Clock out", "Status", "Job", "Hourly rate", "Hours", "Pay", "Notes"]),
          ...r.shifts.map((s): Cell[] => [dateCell(s.workday), time(s.inAt, s.workday), s.status === "On shift now" ? null : time(s.outAt, s.workday), s.status === "OK" ? s.status : { v: s.status, style: "warn" },
            s.job, s.rateCents === null ? null : { v: s.rateCents / 100, style: "money" }, { v: s.minutes / 60, style: "hours" }, s.pay === null ? null : { v: s.pay, style: "money" }, s.notes.join(". ")])]),
      ],
    },
  ]);
  const who = r.person ? `-${r.who.normalize("NFD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "person"}` : "";
  await writeAudit(db, actor, "export.payroll", r.start, { start: r.start, end: r.end, label: r.label, person: r.person, who: r.who, shifts: r.shifts.length,
    location: r.location, workerType: r.workerType, withShifts, onShift: r.onShift, needsFixing: r.needsFixing, sha256: sha256(file.toString("base64")) });
  return { file, filename: `payroll${who}-${r.start}-to-${r.end}${withShifts ? "-with-shifts" : ""}.xlsx` };
}

export async function recentDownloads(db: Conn, actor: Actor, count = 10) {
  need(actor, "timesheets", 1);
  const names = new Map((await db.find("users", { eq: { propertyId: actor.propertyId } })).map((u) => [`user:${u.id}`, u.name]));
  return (await db.find("auditLog", { eq: { propertyId: actor.propertyId, action: "export.payroll" }, orderBy: [["at", "desc"]], limit: count })).map((e) => {
      const d = e.details as { who?: string; label?: string } | null;
      return { id: e.id, at: e.at, by: names.get(e.actor) ?? e.actor, what: `${d?.label ?? e.entityId}, ${d?.who ?? "All people"}` };
    });
}
