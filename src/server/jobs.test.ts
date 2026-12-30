import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { DateTime } from "luxon";
import type { DB } from "./db/client.ts";
import { correctPunch, insertPunch, type Actor } from "./access.ts";
import { portalPunch } from "./kiosk.ts";
import { autoClockOut, certificateAlert, longShiftAlerts } from "./jobs.ts";
import { rangeView } from "./timesheets.ts";
import { twilioFromEnv, usPhone } from "./sms.ts";
import { seededDb } from "./test-db.ts";

const TZ = "America/New_York";
const ms = (iso: string) => DateTime.fromISO(iso, { zone: TZ }).toMillis();
const NOW = ms("2026-11-11T08:00");
const P = "demo";
const manager: Actor = { kind: "user", userId: "user-jordan-kim", propertyId: P, role: "manager" };
const clockIn = async (employeeId: string, at: number) =>
  (await insertPunch(db, { id: randomUUID(), propertyId: P, employeeId, type: "in", at, source: "kiosk", roleId: "role-front-desk-agent" })).punch;
const alertsOf = async (kind: string) => (await db.find("alerts", { eq: { kind: kind } }));

let db: DB;
beforeEach(async () => { db = await seededDb(); });
afterEach(() => vi.unstubAllGlobals());

describe("automatic clock-out", () => {
  it("closes a shift left open past 16 hours, flags it, and does it only once", async () => {
    expect(await autoClockOut(db, P, NOW)).toBe(1); // Devon, Sat Nov 7 from 6:58 AM
    const out = (await db.find("punches", { eq: { employeeId: "emp-devon-price" } })).find((p) => p.source === "system")!;
    expect(out).toMatchObject({ type: "out", at: ms("2026-11-07T22:58") });
    expect(out.reason).toMatch(/Automatic clock-out after 16 hours/);
    expect(await alertsOf("auto_clock_out")).toEqual([expect.objectContaining({ employeeId: "emp-devon-price" })]);
    expect((await alertsOf("auto_clock_out"))[0].message).toMatch(/Devon Price was clocked out automatically.*Sat, Nov 7 at 6:58 AM/);

    const devon = (await rangeView(db, manager, { from: "2026-11-01", to: "2026-11-07" }, NOW)).rows.find((r) => r.employee.firstName === "Devon")!;
    expect(devon.sheet.shifts.at(-1)).toMatchObject({ paidMinutes: 0, flags: ["auto_clock_out"] }); // still pays nothing

    expect(await autoClockOut(db, P, NOW + 60_000)).toBe(0);
    expect((await db.find("punches", { eq: { source: "system" } }))).toHaveLength(2); // Samuel's from the seed + Devon's
  });

  it("closes a forgotten online shift at its scheduled end: paid, but flagged and reported, once", async () => {
    const james: Actor = { kind: "employee", employeeId: "emp-james-carter", propertyId: P };
    await db.insert("scheduledShifts", { id: "online-1", propertyId: P, employeeId: "emp-james-carter", roleId: "role-front-desk-agent",
      startAt: ms("2026-11-11T02:00"), endAt: ms("2026-11-11T06:00"), online: true, updatedBy: "user-jordan-kim", updatedAt: NOW });
    await portalPunch(db, james, { type: "in", shiftId: "online-1" }, ms("2026-11-11T02:00"));
    expect(await autoClockOut(db, P, ms("2026-11-11T05:59"))).toBe(1); // Devon's kiosk shift, as before; James's isn't over yet
    expect(await autoClockOut(db, P, NOW)).toBe(1); // James, at 6 AM
    const out = (await db.find("punches", { eq: { employeeId: "emp-james-carter", source: "system" } }))[0];
    expect(out).toMatchObject({ id: "auto-out-portal-in-online-1", type: "out", at: ms("2026-11-11T06:00"), onlineEnd: true, reason: expect.stringMatching(/Online shift/) });
    const alert = (await alertsOf("auto_clock_out")).find((a) => a.employeeId === "emp-james-carter")!;
    expect(alert.message).toMatch(/James Carter didn't clock out of their online shift, so they were clocked out automatically at its scheduled end, 6:00 AM/);

    const sheet = async (name: string) => (await rangeView(db, manager, { from: "2026-11-01", to: "2026-11-11" }, NOW)).rows.find((r) => r.employee.firstName === name)!.sheet.shifts.at(-1);
    expect(await sheet("James")).toMatchObject({ paidMinutes: 240, flags: ["online_auto_out"] }); // paid from 2:00 to 6:00
    expect(await sheet("Devon")).toMatchObject({ paidMinutes: 0, flags: ["auto_clock_out"] }); // the kiosk one still pays nothing
    expect(await autoClockOut(db, P, NOW + 20 * 3600_000)).toBe(0); // never twice, not even by the 16-hour rule
  });

  it.each([
    ["moved to another day", { startAt: ms("2026-11-12T02:00"), endAt: ms("2026-11-14T06:00") }],
    ["switched to in person", { online: false }],
  ])("uses the kiosk rule (unpaid) when the online shift was %s after the clock-in", async (_, change) => {
    const james: Actor = { kind: "employee", employeeId: "emp-james-carter", propertyId: P };
    await db.insert("scheduledShifts", { id: "online-1", propertyId: P, employeeId: "emp-james-carter", roleId: "role-front-desk-agent",
      startAt: ms("2026-11-10T08:00"), endAt: ms("2026-11-10T12:00"), online: true, updatedBy: "user-jordan-kim", updatedAt: NOW });
    await portalPunch(db, james, { type: "in", shiftId: "online-1" }, ms("2026-11-10T08:00"));
    await db.update("scheduledShifts", "online-1", change);
    await autoClockOut(db, P, NOW);
    expect(await db.get("punches", "auto-out-portal-in-online-1")).toMatchObject({ at: ms("2026-11-11T00:00"), reason: expect.stringMatching(/after 16 hours/) });
    const james2 = (await rangeView(db, manager, { from: "2026-11-10", to: "2026-11-10" }, NOW)).rows.find((r) => r.employee.firstName === "James")!;
    expect(james2.sheet.shifts.at(-1)).toMatchObject({ paidMinutes: 0, flags: ["auto_clock_out"] });
  });

  it("still closes a corrected online clock-in at the scheduled end", async () => {
    const james: Actor = { kind: "employee", employeeId: "emp-james-carter", propertyId: P };
    await db.insert("scheduledShifts", { id: "online-1", propertyId: P, employeeId: "emp-james-carter", roleId: "role-front-desk-agent",
      startAt: ms("2026-11-11T02:00"), endAt: ms("2026-11-11T06:00"), online: true, updatedBy: "user-jordan-kim", updatedAt: NOW });
    await portalPunch(db, james, { type: "in", shiftId: "online-1" }, ms("2026-11-11T02:10"));
    const fixed = await correctPunch(db, manager, { punchId: "portal-in-online-1", at: ms("2026-11-11T02:00"), reason: "Started on time" });
    await autoClockOut(db, P, NOW);
    expect(await db.get("punches", `auto-out-${fixed.id}`)).toMatchObject({ at: ms("2026-11-11T06:00"), onlineEnd: true });
  });

  it("leaves someone alone who clocked in again before the limit", async () => {
    await clockIn("emp-james-carter", NOW - 20 * 3600_000);
    await clockIn("emp-james-carter", NOW - 10 * 3600_000);
    await autoClockOut(db, P, NOW);
    expect(await db.find("punches", { eq: { employeeId: "emp-james-carter", source: "system" } })).toEqual([]);
  });
});

describe("still clocked in alerts", () => {
  it("texts the employee once when texting is set up", async () => {
    await db.update("employees", "emp-james-carter", { phone: "(555) 010-1234" });
    await clockIn("emp-james-carter", NOW - 11 * 3600_000);
    const sent: [string, string][] = [];
    const sms = async (to: string, body: string) => { sent.push([to, body]); };
    expect(await longShiftAlerts(db, P, NOW, sms)).toBe(1);
    expect(await longShiftAlerts(db, P, NOW + 60_000, sms)).toBe(0);
    expect(sent).toEqual([["+15550101234", expect.stringMatching(/^Harborview Hotel: you're still clocked in since 9:00 PM/)]]);
    expect((await alertsOf("long_shift"))[0]).toMatchObject({ sms: "sent", message: expect.stringMatching(/James Carter has been clocked in since 9:00 PM/) });
  });

  it("records why nothing was texted", async () => {
    await clockIn("emp-james-carter", NOW - 11 * 3600_000);
    await clockIn("emp-priya-shah", NOW - 12 * 3600_000);
    await db.update("employees", "emp-priya-shah", { phone: "555-010-9999" });
    await longShiftAlerts(db, P, NOW, async () => { throw new Error("Twilio said 401"); });
    const byWho = Object.fromEntries((await alertsOf("long_shift")).map((a) => [a.employeeId, a]));
    expect(byWho["emp-james-carter"].sms).toBe("no_phone");
    expect(byWho["emp-priya-shah"]).toMatchObject({ sms: "failed", smsError: "Twilio said 401" });
  });

  it("still alerts managers when texting isn't set up, and not before the limit", async () => {
    await clockIn("emp-james-carter", NOW - 9 * 3600_000);
    expect(await longShiftAlerts(db, P, NOW, null)).toBe(0);
    expect(await longShiftAlerts(db, P, NOW + 2 * 3600_000, null)).toBe(1);
    expect((await alertsOf("long_shift"))[0].sms).toBe("not_set_up");
  });
});

describe("certificate expiry", () => {
  it("warns from 30 days out, once a week", async () => {
    const expires = NOW + 45 * 24 * 3600_000;
    expect(await certificateAlert(db, P, NOW, expires)).toBe(false); // 45 days left
    expect(await certificateAlert(db, P, expires - 29 * 24 * 3600_000, expires)).toBe(true);
    expect(await certificateAlert(db, P, expires - 28 * 24 * 3600_000, expires)).toBe(false); // same week
    expect(await certificateAlert(db, P, expires - 20 * 24 * 3600_000, expires)).toBe(true);
    expect(await certificateAlert(db, P, NOW, null)).toBe(false); // no certificate on this computer
    expect((await alertsOf("certificate")).map((a) => a.message).join()).toMatch(/expires in 29 days.*expires in 20 days|expires in 20 days.*expires in 29 days/);
  });
});

describe("texting adapter", () => {
  it("stays off without Twilio settings", async () => {
    expect(twilioFromEnv({})).toBeNull();
  });

  it("sends through Twilio's API when set up", async () => {
    const fetch = vi.fn(async () => new Response("{}", { status: 201 }));
    vi.stubGlobal("fetch", fetch);
    await twilioFromEnv({ TWILIO_ACCOUNT_SID: "AC123", TWILIO_AUTH_TOKEN: "secret", TWILIO_FROM: "+15550000000" })!("+15550101234", "Hi");
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json");
    expect((init.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from("AC123:secret").toString("base64")}`);
    expect(String(init.body)).toBe("To=%2B15550101234&From=%2B15550000000&Body=Hi");
  });

  it("only texts US numbers", async () => {
    expect(usPhone("(555) 010-1234")).toBe("+15550101234");
    expect(usPhone("1-555-010-1234")).toBe("+15550101234");
    expect(usPhone("010-1234")).toBeNull();
    expect(usPhone(null)).toBeNull();
  });
});
