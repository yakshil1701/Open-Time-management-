import { describe, expect, it } from "vitest";
import { DateTime } from "luxon";
import { buildShifts, computeTimesheet, rangeFor, roundTime, stepRange, weekStart, type Punch, type PunchType } from "./hours.ts";
import { parseSettings, type Settings } from "./settings.ts";

const TZ = "America/New_York";
const base = parseSettings({});
const at = (local: string) => DateTime.fromISO(local, { zone: TZ }).toMillis();
const NOW = at("2026-12-31T12:00");
let n = 0;
const p = (type: PunchType, local: string, extra: Partial<Punch> = {}): Punch =>
  ({ id: `p${n++}`, type, at: at(local), roleId: "fd", source: "kiosk", offline: false, ...extra });

// A normal day shift with a 30 min meal: [in, break_start, break_end, out]
const day = (date: string, from = "07:00", to = "15:30", role = "fd") => [
  p("in", `${date}T${from}`, { roleId: role }), p("break_start", `${date}T11:30`, { roleId: role }),
  p("break_end", `${date}T12:00`, { roleId: role }), p("out", `${date}T${to}`, { roleId: role }),
];
const sheet = (punches: Punch[], settings: Settings = base, now = NOW) => computeTimesheet(punches, { settings, timezone: TZ, now });

describe("shifts and breaks", () => {
  it("pays a normal shift minus the unpaid meal", () => {
    const [sh] = buildShifts(day("2026-11-02"), base, TZ, NOW);
    expect(sh).toMatchObject({ workday: "2026-11-02", paidMinutes: 480, flags: [], open: false });
    expect(sh.breaks).toEqual([expect.objectContaining({ minutes: 30, paid: false })]);
  });

  it("pays short rest breaks (under 20 min) but not meals", () => {
    const [sh] = buildShifts([p("in", "2026-11-02T07:00"), p("break_start", "2026-11-02T09:00"), p("break_end", "2026-11-02T09:10"),
      p("break_start", "2026-11-02T11:30"), p("break_end", "2026-11-02T12:00"), p("out", "2026-11-02T15:30")], base, TZ, NOW);
    expect(sh.paidMinutes).toBe(480);
    expect(sh.breaks.map((b) => b.paid)).toEqual([true, false]);
  });

  it("has no meal-break rules: a long day without a break isn't flagged, and old short breaks are paid", () => {
    const [none] = buildShifts([p("in", "2026-11-06T08:00"), p("out", "2026-11-06T15:40")], base, TZ, NOW);
    expect(none.flags).toEqual([]);
    expect(none.paidMinutes).toBe(460);
    const [short] = buildShifts([p("in", "2026-11-03T08:00"), p("break_start", "2026-11-03T12:00"),
      p("break_end", "2026-11-03T12:15"), p("out", "2026-11-03T16:15")], base, TZ, NOW);
    expect(short.flags).toEqual([]);
    expect(short.paidMinutes).toBe(495); // 15 min break is paid
  });

  it("drops settings that no longer exist", () => {
    expect(parseSettings({ payPeriodDays: 14, mealBreakMinutes: 30, approvalReminderDays: 2 })).toEqual(base);
  });

  it("flags a long shift", () => {
    expect(buildShifts(day("2026-10-30", "07:00", "20:30"), base, TZ, NOW)[0].flags).toEqual(["long_shift"]);
  });

  it("flags a break with no end and counts the time as worked", () => {
    const [sh] = buildShifts([p("in", "2026-11-02T07:00"), p("break_start", "2026-11-02T11:00"), p("out", "2026-11-02T13:00")], base, TZ, NOW);
    expect(sh.flags).toContain("unpaired_break");
    expect(sh.paidMinutes).toBe(360);
  });
});

describe("overnight and daylight saving", () => {
  it("puts an overnight shift on the day it started", () => {
    const [sh] = buildShifts([p("in", "2026-11-03T23:00"), p("out", "2026-11-04T07:30")], base, TZ, NOW);
    expect(sh.workday).toBe("2026-11-03");
    expect(sh.paidMinutes).toBe(510);
  });

  it("pays the extra hour when clocks fall back (Nov 1, 2026)", () => {
    const [sh] = buildShifts([p("in", "2026-10-31T23:00"), p("break_start", "2026-11-01T03:00"),
      p("break_end", "2026-11-01T03:30"), p("out", "2026-11-01T07:30")], base, TZ, NOW);
    expect(sh.workday).toBe("2026-10-31");
    expect(sh.paidMinutes).toBe(540); // 8.5h on the wall clock + the repeated hour - 30 min meal
  });

  it("pays one hour less when clocks spring forward (Mar 8, 2026)", () => {
    const [sh] = buildShifts([p("in", "2026-03-07T23:00"), p("out", "2026-03-08T07:30")], base, TZ, NOW);
    expect(sh.paidMinutes).toBe(450);
  });
});

describe("missing and unfinished punches are never paid silently", () => {
  it("flags a missing clock-out and pays nothing for it", () => {
    const [sh] = buildShifts([p("in", "2026-11-07T06:58")], base, TZ, NOW);
    expect(sh).toMatchObject({ open: false, paidMinutes: 0, flags: ["missing_out"] });
  });

  it("treats a recent clock-in as still on shift, not missing", () => {
    const [sh] = buildShifts([p("in", "2026-11-10T07:00")], base, TZ, at("2026-11-10T12:00"));
    expect(sh).toMatchObject({ open: true, flags: [], paidMinutes: 0 });
  });

  it("closes a forgotten shift when the next clock-in arrives", () => {
    const shifts = buildShifts([p("in", "2026-11-02T07:00"), ...day("2026-11-03")], base, TZ, NOW);
    expect(shifts.map((s) => s.flags)).toEqual([["missing_out"], []]);
  });

  it("flags punches with no clock-in", () => {
    const [sh] = buildShifts([p("break_start", "2026-11-02T11:00"), p("out", "2026-11-02T15:00")], base, TZ, NOW);
    expect(sh).toMatchObject({ inAt: null, paidMinutes: 0 });
    expect(sh.flags).toContain("missing_in");
  });

  it("holds automatic clock-outs at zero until a manager fixes them", () => {
    const [sh] = buildShifts([p("in", "2026-11-05T23:00"), p("out", "2026-11-06T15:00", { source: "system" })], base, TZ, NOW);
    expect(sh).toMatchObject({ paidMinutes: 0, flags: ["auto_clock_out"] });
  });

  it("flags offline and edited punches", () => {
    const [sh] = buildShifts([p("in", "2026-11-04T07:00", { offline: true }), p("out", "2026-11-04T11:00", { source: "manager" })], base, TZ, NOW);
    expect(sh.flags).toEqual(["offline", "edited"]);
    expect(sh.paidMinutes).toBe(240);
  });

  it("counts a punch delivered twice only once", () => {
    const punches = day("2026-11-02");
    expect(buildShifts([...punches, ...punches], base, TZ, NOW)).toHaveLength(1);
  });
});

describe("overtime", () => {
  // Maria's week of Nov 1: front desk and restaurant, 41h 35m.
  const maria = [
    ...day("2026-11-02", "07:02", "15:31"), ...day("2026-11-03", "07:00", "15:05"), ...day("2026-11-04", "07:01", "15:31"),
    p("in", "2026-11-05T17:00", { roleId: "bar" }), p("break_start", "2026-11-05T20:00", { roleId: "bar" }),
    p("break_end", "2026-11-05T20:30", { roleId: "bar" }), p("out", "2026-11-05T23:48", { roleId: "bar" }),
    ...day("2026-11-06", "06:59", "15:42"), p("in", "2026-11-07T07:05"), p("out", "2026-11-07T10:35"),
  ];

  it("counts hours from all roles toward one 40-hour week", () => {
    const t = sheet(maria);
    expect(t.totals).toEqual({ regular: 2400, overtime: 95, doubleTime: 0 });
    expect(t.byRole).toEqual({ fd: { regular: 2022, overtime: 95, doubleTime: 0 }, bar: { regular: 378, overtime: 0, doubleTime: 0 } });
    expect(t.shifts.at(-1)!.pay).toEqual({ regular: 115, overtime: 95, doubleTime: 0 }); // Saturday crosses 40h
  });

  it("starts a new 40 hours each workweek", () => {
    const twoWeeks = [...maria, ...day("2026-11-08"), ...day("2026-11-09")];
    const t = sheet(twoWeeks);
    expect(t.weeks.map((w) => [w.start, w.totals.overtime])).toEqual([["2026-11-01", 95], ["2026-11-08", 0]]);
    expect(t.totals.regular).toBe(2400 + 960);
  });

  it("counts an overnight shift in the week it started", () => {
    const t = sheet([p("in", "2026-11-07T23:00"), p("out", "2026-11-08T07:00")]);
    expect(t.weeks.map((w) => w.start)).toEqual(["2026-11-01"]);
  });

  it("applies daily overtime and double time first when turned on (California-style)", () => {
    const ca = parseSettings({ dailyOvertimeAfterMinutes: 480, dailyDoubleTimeAfterMinutes: 720 });
    const [ten] = sheet(day("2026-11-02", "07:00", "17:30"), ca).shifts; // 10h worked
    expect(ten.pay).toEqual({ regular: 480, overtime: 120, doubleTime: 0 });
    const [thirteen] = sheet(day("2026-11-02", "07:00", "20:30"), ca).shifts; // 13h worked
    expect(thirteen.pay).toEqual({ regular: 480, overtime: 240, doubleTime: 60 });
  });

  it("doesn't count daily overtime again toward the weekly 40", () => {
    const ca = parseSettings({ dailyOvertimeAfterMinutes: 480 });
    const week = ["02", "03", "04", "05"].flatMap((d) => day(`2026-11-${d}`, "07:00", "17:30")).concat(day("2026-11-06"));
    const t = sheet(week, ca); // 4 x 10h + 8h = 48h; 8h daily OT, 40h regular
    expect(t.totals).toEqual({ regular: 2400, overtime: 480, doubleTime: 0 });
  });

  it("limits results to a workday range", () => {
    const t = computeTimesheet(maria, { settings: base, timezone: TZ, now: NOW, from: "2026-11-05", to: "2026-11-05" });
    expect(t.shifts).toHaveLength(1);
  });
});

describe("rounding", () => {
  it("is off by default", () => {
    expect(roundTime(at("2026-11-02T07:07"), 0)).toBe(at("2026-11-02T07:07"));
  });

  it("rounds to the nearest step and is neutral overall", () => {
    expect(roundTime(at("2026-11-02T07:07"), 15)).toBe(at("2026-11-02T07:00"));
    expect(roundTime(at("2026-11-02T07:08"), 15)).toBe(at("2026-11-02T07:15"));
    let drift = 0;
    // Every second across two steps (exact halves alternate up and down): rounds up as much as down.
    for (let s = 0; s < 30 * 60; s++) { const t = at("2026-11-02T07:00") + s * 1000; drift += roundTime(t, 15) - t; }
    expect(drift).toBe(0);
  });

  it("applies to punches when turned on", () => {
    const [sh] = buildShifts([p("in", "2026-11-02T06:53"), p("out", "2026-11-02T11:08")], parseSettings({ roundingMinutes: 15 }), TZ, NOW);
    expect(sh.paidMinutes).toBe(255); // 06:53 -> 07:00, 11:08 -> 11:15
  });
});

describe("weeks and months", () => {
  it("finds the start of the workweek", () => {
    expect(weekStart("2026-11-07", 0)).toBe("2026-11-01");
    expect(weekStart("2026-11-01", 0)).toBe("2026-11-01");
    expect(weekStart("2026-11-01", 1)).toBe("2026-10-26"); // Monday weeks
  });

  it("finds the day, week and month a date is in, and the ones next to them", () => {
    expect(rangeFor("day", "2026-11-04", 0)).toEqual({ start: "2026-11-04", end: "2026-11-04" });
    expect(rangeFor("week", "2026-11-04", 0)).toEqual({ start: "2026-11-01", end: "2026-11-07" });
    expect(rangeFor("month", "2026-02-14", 0)).toEqual({ start: "2026-02-01", end: "2026-02-28" });
    expect(stepRange("month", "2027-01-01", -1)).toBe("2026-12-01");
    expect(stepRange("week", "2026-11-01", 1)).toBe("2026-11-08");
    expect(stepRange("day", "2026-12-31", 1)).toBe("2027-01-01");
  });
});
