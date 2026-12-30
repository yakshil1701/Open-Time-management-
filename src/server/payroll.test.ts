import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import type { DB } from "./db/client.ts";
import { seededDb } from "./test-db.ts";
import { addPunch, correctPunch, Forbidden, insertPunch, type Actor } from "./access.ts";
import { deleteEmployee, Invalid } from "./admin.ts";
import { payrollExcel, payrollReport, recentDownloads, statusNote } from "./payroll.ts";
import { sheetRows, unzip } from "../lib/unzip.ts";

const TZ = "America/New_York";
const ms = (iso: string) => DateTime.fromISO(iso, { zone: TZ }).toMillis();
const P = "demo", MARIA = "emp-maria-lopez", DEVON = "emp-devon-price";
const manager: Actor = { kind: "user", userId: "user-jordan-kim", propertyId: P, role: "manager" };
const WEEK = { from: "2026-11-01", to: "2026-11-07" };
const month = (m: string) => ({ from: `${m}-01`, to: DateTime.fromISO(`${m}-01`).endOf("month").toISODate()! });

let db: DB;
beforeEach(async () => { db = await seededDb(); });

// Fix the two shifts that pay nothing.
async function fixBoth() {
  await addPunch(db, manager, { employeeId: DEVON, type: "out", at: ms("2026-11-07T15:30"), reason: "Left at 3:30" });
  const auto = (await db.first("punches", { eq: { source: "system" } }))!;
  await correctPunch(db, manager, { punchId: auto.id, at: ms("2026-11-06T07:30"), reason: "Normal end" });
}
// A plain shift, as if punched on the kiosk.
async function work(employeeId: string, date: string, start: string, end: string) {
  for (const [type, t] of [["in", start], ["out", end]] as const)
    await insertPunch(db, { id: randomUUID(), propertyId: P, employeeId, type, at: ms(`${date}T${t}`), roleId: "role-front-desk-agent", source: "kiosk", receivedAt: ms(`${date}T${t}`) });
}

describe("the payroll report", () => {
  it("gives one line per person per job, with pay, and flags the weekly limit and overtime", async () => {
    const r = await payrollReport(db, manager, { ...WEEK, person: MARIA });
    const [first, second] = r.lines;
    expect(r.lines.map((l) => [l.job, l.rateCents])).toEqual(expect.arrayContaining([["Front desk agent", 1950], ["Server", 1600]]));
    const server = r.lines.find((l) => l.job === "Server")!;
    expect([server.hours, server.pay]).toEqual([6.3, 100.8]); // 6h 18m at $16
    expect(first.notes.join()).toContain("Over the 20 h limit: 41.58 h in the week of Nov 1");
    expect(second.notes.join()).not.toContain("limit");
    expect(r.lines.flatMap((l) => l.notes).join()).toContain("Over 40 h, check overtime (1.58 h)");
    expect(r.who).toBe("Maria Lopez");
  });

  it("pays the exact minutes, not the hours rounded for display", async () => {
    await work(MARIA, "2026-12-07", "09:00", "10:01"); // 1h 01m = 1.0167 h at $19.50
    const line = (await payrollReport(db, manager, { from: "2026-12-07", to: "2026-12-07", person: MARIA })).lines[0];
    expect([line.hours, line.pay]).toEqual([1.02, 19.83]); // not 1.02 x 19.50 = 19.89
  });

  it("adds up: lines make the total, and the shifts make the lines", async () => {
    const r = await payrollReport(db, manager, month("2026-11"));
    expect(r).toMatchObject({ start: "2026-11-01", end: "2026-11-30", label: "November 2026", who: "All people" });
    expect(r.totals.hours).toBeCloseTo(r.lines.reduce((t, l) => t + l.hours, 0), 2);
    expect(r.totals.pay).toBeCloseTo(r.lines.reduce((t, l) => t + l.pay!, 0), 2);
    for (const l of r.lines) {
      const minutes = r.shifts.filter((s) => s.name === l.name && s.job === l.job).reduce((t, s) => t + s.minutes, 0);
      expect(Math.abs(minutes / 60 - l.hours)).toBeLessThanOrEqual(0.005 + 1e-9);
    }
  });

  it("a month that starts mid-week leaves nothing out and counts nothing twice", async () => {
    // Monday Nov 30 to Friday Dec 4: 5 x 9 = 45 hours. The month changes after Monday.
    for (const d of ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]) await work(MARIA, d, "08:00", "17:00");
    const get = async (m: string) => await payrollReport(db, manager, { ...month(m), person: MARIA }, ms("2026-12-12T12:00"));
    const nov = await get("2026-11"), dec = await get("2026-12");
    expect(dec.totals.hours).toBe(36);
    expect(nov.shifts.at(-1)).toMatchObject({ workday: "2026-11-30", minutes: 540 });
    expect(dec.lines[0].notes).toEqual(["Over the 20 h limit: 45.00 h in the week of Nov 29", "Over 40 h, check overtime (5.00 h)"]); // 45 hours, though December has only 36
  });

  it("says where each shift stands", async () => {
    const before = await payrollReport(db, manager, WEEK);
    expect(before.needsFixing).toBe(2);
    expect(before.shifts.filter((s) => s.status === "Needs fixing").every((s) => s.minutes === 0)).toBe(true);
    expect(statusNote(before)).toBe("Not complete: 2 shifts need fixing and pay 0 until then.");
    await fixBoth();
    const after = await payrollReport(db, manager, WEEK);
    expect(new Set(after.shifts.map((s) => s.status))).toEqual(new Set(["OK"]));
    expect(statusNote(after)).toBe("Every shift is complete.");
    expect(statusNote(await payrollReport(db, manager, month("2024-01")))).toBe("No hours recorded for these dates.");
    expect(statusNote({ ...after, onlineAuto: 2 })).toBe("Every shift is counted. Check 2 online shifts clocked out automatically at the scheduled end, paid up to then.");
  });

  it("filters by location, and names it", async () => {
    const downtown = await payrollReport(db, manager, { ...WEEK, location: "location-downtown" }), riverside = await payrollReport(db, manager, { ...WEEK, location: "location-riverside" });
    const all = await payrollReport(db, manager, WEEK);
    expect(new Set(downtown.lines.map((l) => l.location))).toEqual(new Set(["Downtown"]));
    expect(downtown.who).toBe("All Downtown people");
    expect(downtown.totals.hours + riverside.totals.hours).toBeCloseTo(all.totals.hours, 2);
    await expect((async () => payrollReport(db, manager, { ...WEEK, location: "location-mars" }))()).rejects.toThrow(Invalid);
    await expect((async () => payrollReport(db, manager, { ...WEEK, location: "location-riverside", person: MARIA }))()).rejects.toThrow(Invalid); // Maria is at Downtown
    // Several ticked: everyone at both, named; filtered in memory after the one-location query.
    const both = await payrollReport(db, manager, { ...WEEK, location: ["location-downtown", "location-riverside"] });
    expect(both).toMatchObject({ who: "All Downtown and Riverside people", totals: all.totals, location: ["location-downtown", "location-riverside"] });
    expect((await payrollReport(db, manager, { ...WEEK, location: ["location-downtown"] })).totals).toEqual(downtown.totals);
    await expect((async () => payrollReport(db, manager, { ...WEEK, location: ["location-downtown", "location-mars"] }))()).rejects.toThrow(Invalid);
    const two = await payrollReport(db, manager, { ...WEEK, person: [MARIA, DEVON] });
    expect(two).toMatchObject({ who: "Maria Lopez, Devon Price", person: null });
    expect(new Set(two.lines.map((l) => l.employeeId))).toEqual(new Set([MARIA, DEVON]));
  });

  it("keeps a deleted person's past hours", async () => {
    const before = (await payrollReport(db, manager, { ...WEEK, person: MARIA })).totals;
    await deleteEmployee(db, manager, MARIA, ms("2026-12-12T12:00"));
    expect((await payrollReport(db, manager, { ...WEEK, person: MARIA })).totals).toEqual(before);
    expect((await payrollReport(db, manager, WEEK)).lines.some((l) => l.employeeId === MARIA)).toBe(true);
  });

  it("is for managers only, and refuses filters that make no sense", async () => {
    for (const who of [{ kind: "kiosk", deviceId: "x", propertyId: P }, { kind: "employee", employeeId: MARIA, propertyId: P }] as Actor[]) {
      await expect((async () => payrollReport(db, who, WEEK))()).rejects.toThrow(Forbidden);
      await expect((async () => payrollExcel(db, who, WEEK))()).rejects.toThrow(Forbidden);
      await expect((async () => recentDownloads(db, who))()).rejects.toThrow(Forbidden);
    }
    for (const bad of [{}, { from: "2026-11-01" }, { by: "week", date: "2026-11-01" }, { from: "2026-13-01", to: "2026-13-02" }, { ...WEEK, person: "nobody" }, { ...WEEK, person: ["a", "b"] }])
      await expect((async () => payrollReport(db, manager, bad))()).rejects.toThrow(Invalid);
    await expect((async () => payrollReport(db, manager, { from: "2026-11-07", to: "2026-11-01" }))()).rejects.toThrow("The end date is before the start date.");
    await expect((async () => payrollReport(db, manager, { from: "2026-01-01", to: "2027-01-02" }))()).rejects.toThrow("Pick at most a year.");
  });
});

describe("the Excel file", () => {
  it("holds a summary and every shift, and agrees with the screen", async () => {
    await db.update("employees", MARIA, { firstName: "=HYPERLINK(1)" });
    const r = await payrollReport(db, manager, WEEK), { file, filename } = await payrollExcel(db, manager, { ...WEEK, shifts: "1" });
    expect(filename).toBe("payroll-2026-11-01-to-2026-11-07-with-shifts.xlsx");
    const shifts = sheetRows(file, 1), summary = sheetRows(file, 2); // it opens on the shifts
    expect(summary[0][0]).toBe("Harborview Hotel: hours and pay");
    expect(summary[2][0]).toBe(statusNote(r));
    expect(summary[5]).toEqual(["Employee", "Employee ID", "Location", "Department", "Job", "Hourly rate", "Hours", "Pay", "Notes"]);
    expect(summary).toHaveLength(6 + r.lines.length + 1);
    expect(summary.at(-1)!.slice(6)).toEqual([r.totals.hours, r.totals.pay]);
    expect(summary.some((row) => row[0] === "=HYPERLINK(1) Lopez")).toBe(true); // a text cell (see xlsx.test.ts)
    expect(shifts).toHaveLength(1 + r.shifts.length);
    expect(shifts[0]).toEqual(["Employee", "Employee ID", "Location", "Job", "Date", "Clock in", "Clock out", "Hours", "Status", "Edited by manager"]);
    expect(shifts.slice(1).reduce((t, row) => t + (row[7] as number), 0)).toBeCloseTo(r.totals.hours, 1);
    expect(shifts.some((row) => String(row[6]).endsWith("(next day)"))).toBe(true); // Samuel's overnight shift
    expect(shifts.some((row) => row[6] === "Missing" && row[7] === 0 && row[8] === "Needs fixing")).toBe(true); // Devon
    expect(new Set(shifts.slice(1).map((row) => row[2]))).toEqual(new Set(["Downtown", "Riverside"]));
  });

  it("without shifts=1 holds just the table on screen", async () => {
    const { file, filename } = await payrollExcel(db, manager, WEEK);
    expect(filename).toBe("payroll-2026-11-01-to-2026-11-07.xlsx");
    expect(sheetRows(file, 1)[5][0]).toBe("Employee");
    expect(unzip(file).has("xl/worksheets/sheet2.xml")).toBe(false);
    await expect((async () => payrollExcel(db, manager, { ...WEEK, shifts: "yes" }))()).rejects.toThrow(Invalid);
  });

  it("one person's file lists every shift with its times, under their totals", async () => {
    await fixBoth();
    const r = await payrollReport(db, manager, { ...WEEK, person: DEVON });
    const rows = sheetRows((await payrollExcel(db, manager, { ...WEEK, person: DEVON })).file, 1);
    const top = rows.findIndex((row) => row[0] === "Every shift"), shifts = rows.slice(top + 2);
    expect(rows[top + 1]).toEqual(["Date", "Clock in", "Clock out", "Status", "Job", "Hourly rate", "Hours", "Pay", "Notes"]);
    expect(shifts).toHaveLength(r.shifts.length);
    expect(shifts.at(-1)!.slice(2, 4)).toEqual(["3:30 PM", "OK"]);
    expect(shifts.at(-1)![8]).toBe("Clock-out added by Jordan Kim: Left at 3:30");
    expect(shifts.reduce((t, row) => t + (row[6] as number), 0)).toBeCloseTo(r.totals.hours, 1);
    expect(shifts.reduce((t, row) => t + (row[7] as number), 0)).toBeCloseTo(r.totals.pay, 1);
    const samuel = sheetRows((await payrollExcel(db, manager, { ...WEEK, person: "emp-samuel-okafor" })).file, 1);
    expect(samuel.some((row) => row[8] === "Clock-out changed from 3:00 PM by Jordan Kim: Normal end")).toBe(true);
  });

  it("names the person in the file name, in plain letters", async () => {
    await db.update("employees", MARIA, { firstName: "José\"\r\n", lastName: "Núñez/Ruiz" });
    expect((await payrollExcel(db, manager, { ...WEEK, person: MARIA })).filename).toBe("payroll-jose-nunez-ruiz-2026-11-01-to-2026-11-07.xlsx");
  });

  it("logs every download", async () => {
    await payrollExcel(db, manager, { ...month("2026-11"), person: DEVON });
    const log = (await db.find("auditLog", { eq: { action: "export.payroll" } }));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ actor: "user:user-jordan-kim", entityId: "2026-11-01", details: { label: "November 2026", person: DEVON, end: "2026-11-30", needsFixing: 1, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) } });
    expect(await recentDownloads(db, manager)).toEqual([expect.objectContaining({ by: "Jordan Kim", what: "November 2026, Devon Price" })]);
  });
});
