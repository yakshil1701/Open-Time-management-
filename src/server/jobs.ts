// Background jobs, run every minute: by Cloud Scheduler calling /api/jobs on Firebase, or by the timer inside the server everywhere else.
// Every job is safe to repeat: alerts and automatic punches have fixed keys, so catching up never doubles anything.
import { readFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";
import { ConstraintError, type Conn } from "./db/client.ts";
import type { Punch } from "./db/schema.ts";
import { effectivePunches, getProperty, insertPunch, need, punchHistoryByEmployee, seesType, type Actor } from "./access.ts";
import { onlineEndPunch, onlineShiftOf, stateFromPunches } from "./kiosk.ts";
import { toEngine } from "./timesheets.ts";
import { twilioFromEnv, usPhone, type SendSms } from "./sms.ts";
import { buildShifts } from "../lib/hours.ts";
import { clock, day } from "../lib/format.ts";
import { localDate } from "../lib/time.ts";

const DAY = 24 * 3600_000;

export async function addAlert(db: Conn, a: { propertyId: string; kind: string; dedupeKey: string; message: string; employeeId?: string | null }) {
  const row = { id: crypto.randomUUID(), employeeId: null, ...a };
  try {
    return await db.transaction(async (tx) => {
      if (await tx.first("alerts", { eq: { dedupeKey: a.dedupeKey } })) return null; // null: this event was already reported
      return tx.insert("alerts", row);
    });
  } catch (e) {
    if (e instanceof ConstraintError && /alerts\.dedupeKey/.test(e.message)) return null; // reported at the same moment by another run
    throw e;
  }
}

// Recent effective punches of everyone at the organization, by person: one query for all.
async function recentPunches(db: Conn, propertyId: string, from: number, to: number) {
  const system: Actor = { kind: "system", propertyId };
  const all = await punchHistoryByEmployee(db, system, { from, to });
  const keep = new Set((await effectivePunches(db, propertyId, [...all.values()].flat())).map((p) => p.id));
  const out = new Map<string, Punch[]>();
  for (const [id, list] of all) out.set(id, list.filter((p) => keep.has(p.id)));
  return out;
}

// Close shifts left open past the limit. The automatic clock-out pays nothing until a manager sets the real time.
// A clock-in on the portal for an online shift is closed at that shift's scheduled end instead, and that one is paid up to then
// (the owner's decision) but still flagged and reported. One pass, one fixed id per clock-in: a clock-in is only ever closed once.
export async function autoClockOut(db: Conn, propertyId: string, now: number) {
  const { settings, timezone } = await getProperty(db, propertyId);
  const limit = settings.autoClockOutMinutes * 60_000;
  let closed = 0;
  // ponytail: shifts left open more than a week ago are left for a manager to fix by hand.
  const punches = await recentPunches(db, propertyId, now - 7 * DAY - limit, now + 60_000);
  for (const e of await db.find("employees", { eq: { propertyId } })) {
    const shifts = buildShifts((punches.get(e.id) ?? []).map(toEngine), settings, timezone, now);
    for (const [i, s] of shifts.entries()) {
      if (s.inAt === null || s.outAt !== null) continue;
      const inId = s.punches[0].id;
      const online = await onlineShiftOf(db, e.id, inId), endAt = online?.endAt ?? null; // clocked on the portal, inside the online shift
      const closeAt = endAt ?? s.inAt + limit;
      if (closeAt > now) continue; // still on shift
      const next = shifts[i + 1]?.punches[0]?.at ?? Infinity;
      if (closeAt >= next) continue; // they clocked in again before the limit; the manager sorts that out
      const { duplicate } = await insertPunch(db, online ? onlineEndPunch(inId, online, s.roleId, now) : {
        id: `auto-out-${inId}`, propertyId, employeeId: e.id, roleId: s.roleId, type: "out", at: closeAt, source: "system", receivedAt: now,
        reason: `Automatic clock-out after ${settings.autoClockOutMinutes / 60} hours. Needs manager review.`,
      });
      if (duplicate) continue;
      closed++;
      const since = `clocked in ${day(localDate(s.inAt, timezone))} at ${clock(s.inAt, timezone)}`;
      await addAlert(db, {
        propertyId, kind: "auto_clock_out", dedupeKey: `auto-out:${inId}`, employeeId: e.id,
        message: endAt
          ? `${e.firstName} ${e.lastName} didn't clock out of their online shift, so they were clocked out automatically at its scheduled end, ${clock(endAt, timezone)} (${since}). It's paid up to then; check it on their time card.`
          : `${e.firstName} ${e.lastName} was clocked out automatically after ${settings.autoClockOutMinutes / 60} hours (${since}). Set the real time on their time card; the shift pays nothing until then.`,
      });
    }
  }
  return closed;
}

// "Still clocked in?" after the alert limit: an alert for managers, and a text to the employee if texting is set up.
export async function longShiftAlerts(db: Conn, propertyId: string, now: number, sms: SendSms | null) {
  const { settings, timezone, name: organization } = await getProperty(db, propertyId);
  let made = 0;
  const punches = await recentPunches(db, propertyId, now - 2 * DAY, now + 60_000);
  for (const e of await db.find("employees", { eq: { propertyId, active: true } })) {
    const st = stateFromPunches((punches.get(e.id) ?? []).map(toEngine), settings, timezone, now);
    if (st.state === "out" || now - st.since! < settings.alertAfterMinutes * 60_000) continue;
    const since = clock(st.since!, timezone);
    const alert = await addAlert(db, {
      propertyId, kind: "long_shift", dedupeKey: `long:${e.id}:${st.since}`, employeeId: e.id,
      message: `${e.firstName} ${e.lastName} has been clocked in since ${since} (${settings.alertAfterMinutes / 60}+ hours).`,
    });
    if (!alert) continue;
    made++;
    const phone = usPhone(e.phone);
    let status = "not_set_up", error: string | null = null;
    if (sms && !phone) status = "no_phone";
    else if (sms && phone) {
      try {
        await sms(phone, `${organization}: you're still clocked in since ${since}. If you've left, tell your manager so your hours are right.`);
        status = "sent";
      } catch (err) {
        status = "failed";
        error = (err as Error).message;
      }
    }
    await db.update("alerts", alert.id, { sms: status, smsError: error });
  }
  return made;
}

// When the server's HTTPS certificate expires, the iPad can't reach the clock. Warn weekly from 30 days out.
// Only matters when the app runs on its own server with its own certificate (HTTPS_CERT); App Hosting manages HTTPS itself.
export async function certificateAlert(db: Conn, propertyId: string, now: number, validTo: number | null) {
  if (validTo === null) return false;
  const daysLeft = Math.floor((validTo - now) / DAY);
  if (daysLeft > 30) return false;
  return !!(await addAlert(db, {
    propertyId, kind: "certificate", dedupeKey: `cert:${validTo}:${Math.floor(daysLeft / 7)}`,
    message: `${daysLeft < 0 ? "The server's HTTPS certificate has expired" : `The server's HTTPS certificate expires in ${daysLeft} days`}. The iPad can't reach the time clock without it. Renew it on the server PC (RUNBOOK: "Renew the certificate").`,
  }));
}

function certValidTo(file = process.env.HTTPS_CERT) {
  try {
    return file ? Date.parse(new X509Certificate(readFileSync(file)).validTo) : null;
  } catch {
    return null;
  }
}

export async function runJobs(db: Conn, o: { now?: number; sms?: SendSms | null; certValidTo?: number | null } = {}) {
  const now = o.now ?? Date.now();
  const sms = o.sms === undefined ? twilioFromEnv() : o.sms;
  const cert = o.certValidTo === undefined ? certValidTo() : o.certValidTo;
  for (const { id } of await db.find("properties")) {
    await autoClockOut(db, id, now);
    await longShiftAlerts(db, id, now, sms);
    await certificateAlert(db, id, now, cert);
  }
}

// Recent alerts for the manager screens.
export async function listAlerts(db: Conn, actor: Actor, now = Date.now(), days = 7) {
  const u = need(actor, "now", 1);
  const list = await db.find("alerts", { eq: { propertyId: u.propertyId }, where: [["createdAt", ">=", now - days * DAY]], orderBy: [["createdAt", "desc"]] });
  if (!u.types) return list;
  const type = new Map((await db.find("employees", { eq: { propertyId: u.propertyId } })).map((e) => [e.id, e.workerTypeId]));
  return list.filter((a) => a.employeeId && seesType(u, type.get(a.employeeId) ?? null));
}
