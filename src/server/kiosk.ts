// Kiosk rules: registered devices only, PIN lookup with lockout, valid punch order, photos. Also clocking in and out of an
// online shift on the employee portal, under the same punch order rules.
import { z } from "zod";
import type { Conn } from "./db/client.ts";
import { PUNCH_TYPES, type KioskDevice, type ScheduledShift } from "./db/schema.ts";
import { Forbidden, getProperty, insertPunch, listPunches, writeAudit, type Actor } from "./access.ts";
import { isValidPin, pinHmac, sha256, sign, verifySignature } from "./secrets.ts";
import { getPhotos } from "./photos.ts";
import { buildShifts, type Punch as EnginePunch, type PunchType } from "../lib/hours.ts";
import { localDate } from "../lib/time.ts";

export const DEVICE_COOKIE = "kiosk_device";
const MAX_FAILS = 5;
const LOCK_MS = 2 * 60_000;
const TICKET_MS = 5 * 60_000; // long enough to read My hours and send a request
const DAY = 24 * 3600_000;
const SEEN_EVERY_MS = 60_000; // "last seen" is written at most once a minute, not on every request

export type Device = KioskDevice;
type State = "out" | "in" | "break";
// No Break button any more. Someone on a break from before that change can still end it.
const ACTIONS: Record<State, PunchType[]> = { out: ["in"], in: ["out"], break: ["break_end"] };

export async function deviceForToken(db: Conn, token: string | undefined, now = Date.now()): Promise<Device | null> {
  if (!token) return null;
  const device = await db.first("kioskDevices", { eq: { tokenHash: sha256(token) } });
  if (!device || device.revokedAt) return null;
  if (!device.lastSeenAt || now - device.lastSeenAt >= SEEN_EVERY_MS) await db.update("kioskDevices", device.id, { lastSeenAt: now });
  return device;
}

export { getProperty };

const findByPin = async (db: Conn, propertyId: string, pin: string) => isValidPin(pin)
  ? db.first("employees", { eq: { propertyId, pinHmac: pinHmac(pin), active: true } })
  : null;

async function jobsFor(db: Conn, employeeId: string) {
  const links = await db.find("employeeRoles", { eq: { employeeId } });
  const out: { id: string; name: string; isPrimary: boolean }[] = [];
  for (const l of links) {
    const role = await db.get("roles", l.roleId);
    if (role?.active) out.push({ id: role.id, name: role.name, isPrimary: l.isPrimary });
  }
  return out.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
}

// Where someone is, from punches already loaded (the hours engine is the one source of truth).
export function stateFromPunches(punches: EnginePunch[], settings: Awaited<ReturnType<typeof getProperty>>["settings"], timezone: string, now: number) {
  const last = buildShifts(punches, settings, timezone, now).at(-1);
  if (!last?.open) return { state: "out" as State, since: null, roleId: null, breakSince: null, inId: null };
  const onBreak = last.punches.at(-1)!.type === "break_start";
  return { state: (onBreak ? "break" : "in") as State, since: last.inAt, roleId: last.roleId, breakSince: onBreak ? last.punches.at(-1)!.at : null, inId: last.punches[0].id };
}

// Where someone is right now, worked out by the hours engine.
export async function employeeState(db: Conn, propertyId: string, employeeId: string, now: number) {
  const { settings, timezone } = await getProperty(db, propertyId);
  const punches = await listPunches(db, { kind: "employee", employeeId, propertyId }, { employeeId, from: now - 2 * DAY, to: now + 60_000 });
  return stateFromPunches(punches, settings, timezone, now);
}

const issueTicket = (deviceId: string, employeeId: string, now: number) => {
  const exp = now + TICKET_MS;
  return `${employeeId}.${exp}.${sign(`${deviceId}|${employeeId}|${exp}`)}`;
};
export function readTicket(ticket: string, deviceId: string, now: number) {
  const [employeeId, exp, signature] = ticket.split(".");
  if (!employeeId || !exp || !signature || Number(exp) < now) return null;
  return verifySignature(`${deviceId}|${employeeId}|${exp}`, signature) ? employeeId : null;
}

// The tiles on the kiosk's start screen: one per worker type that's turned on.
export const kioskTypes = async (db: Conn, propertyId: string) =>
  (await db.find("workerTypes", { eq: { propertyId, active: true } })).sort((a, b) => a.createdAt - b.createdAt).map((t) => ({ id: t.id, name: t.name }));

// PIN entered at the kiosk, under the tile tapped (workerTypeId): a PIN only works under its own type.
// Wrong PINs count per device; 5 in a row locks it for 2 minutes.
export async function identify(db: Conn, device: Device, pin: string, now = Date.now(), workerTypeId: string | null = null) {
  // A transaction, so wrong PINs typed at the same moment all count toward the lock.
  const check = await db.transaction(async (tx) => {
    const fresh = (await tx.get("kioskDevices", device.id))!;
    if (fresh.lockedUntil && fresh.lockedUntil > now) return { ok: false as const, error: "locked" as const, until: fresh.lockedUntil };
    const found = await findByPin(tx, device.propertyId, pin);
    // Under another type's tile it counts as a wrong PIN, so a tile never tells anyone whose PIN it is.
    const emp = found && (!workerTypeId || !found.workerTypeId || found.workerTypeId === workerTypeId) ? found : null;
    if (!emp) {
      const fails = fresh.failedPins + 1, locked = fails >= MAX_FAILS;
      await tx.update("kioskDevices", device.id, { failedPins: locked ? 0 : fails, lockedUntil: locked ? now + LOCK_MS : null });
      return locked
        ? { ok: false as const, error: "locked" as const, until: now + LOCK_MS }
        : { ok: false as const, error: "wrong_pin" as const, attemptsLeft: MAX_FAILS - fails };
    }
    if (fresh.failedPins || fresh.lockedUntil) await tx.update("kioskDevices", device.id, { failedPins: 0, lockedUntil: null });
    return { ok: true as const, emp };
  });
  if (!check.ok) return check;
  const { emp } = check;
  const st = await employeeState(db, device.propertyId, emp.id, now);
  return {
    ok: true as const, ticket: issueTicket(device.id, emp.id, now),
    employee: { firstName: emp.firstName, lastName: emp.lastName },
    ...st, actions: ACTIONS[st.state], roles: (await jobsFor(db, emp.id)).map(({ id, name }) => ({ id, name })),
  };
}

export const punchInput = z.object({
  id: z.uuid(), // made by the kiosk: resending the same punch is harmless
  type: z.enum(PUNCH_TYPES),
  roleId: z.string().nullish(),
  ticket: z.string().max(500).optional(), // online: from identify()
  pin: z.string().max(6).optional(), // offline: checked when the punch arrives
  deviceAt: z.number().int().optional(),
  offline: z.boolean().default(false),
  photo: z.string().max(500_000).nullish(),
});

export async function kioskPunch(db: Conn, device: Device, input: z.infer<typeof punchInput>, now = Date.now()) {
  const kiosk: Actor = { kind: "kiosk", deviceId: device.id, propertyId: device.propertyId };
  const known = await db.get("punches", input.id);
  if (known) return { ok: true as const, duplicate: true, type: known.type, at: known.at, employee: null, roleName: null };

  const employeeId = input.ticket ? readTicket(input.ticket, device.id, now)
    : input.offline && input.pin ? (await findByPin(db, device.propertyId, input.pin))?.id ?? null : null;
  if (!employeeId) {
    if (!input.offline) return { ok: false as const, error: "expired" as const };
    // Never lose a punch silently: the manager sees who tried, when, and their photo.
    const photo = input.photo ? await savePhoto(input.id, input.photo, input.deviceAt ?? now) : null;
    await writeAudit(db, kiosk, "kiosk.offline_punch_rejected", input.id, { type: input.type, deviceAt: input.deviceAt ?? null, photo });
    return { ok: false as const, error: "rejected" as const };
  }

  const st = await employeeState(db, device.propertyId, employeeId, now);
  if (!input.offline && !ACTIONS[st.state].includes(input.type)) return { ok: false as const, error: "not_allowed" as const, state: st.state };

  const jobs = await jobsFor(db, employeeId);
  let roleId = input.type === "in" ? jobs.find((j) => j.id === input.roleId)?.id : st.roleId ?? undefined;
  if (!roleId) {
    if (input.type === "in" && jobs.length > 1 && !input.offline) return { ok: false as const, error: "pick_role" as const };
    roleId = jobs[0]?.id; // offline, or only one job
  }

  const at = input.offline ? Math.min(input.deviceAt ?? now, now) : now; // server clock unless the kiosk was offline
  const { punch } = await insertPunch(db, {
    id: input.id, propertyId: device.propertyId, employeeId, roleId: roleId ?? null, type: input.type, at,
    source: "kiosk", deviceId: device.id, offline: input.offline, deviceAt: input.deviceAt ?? null, receivedAt: now,
    photo: input.photo ? await savePhoto(input.id, input.photo, at) : null,
  });
  const emp = (await db.get("employees", employeeId))!;
  return { ok: true as const, duplicate: false, type: punch.type, at: punch.at, employee: { firstName: emp.firstName, lastName: emp.lastName }, roleName: jobs.find((j) => j.id === roleId)?.name ?? null };
}

// ---------- Online shifts, on the employee portal ----------

// One clock-in and one clock-out per online shift, with ids that name the shift: a double tap or a resend is stored once, and the
// clock-in says which shift it was for (the background job closes it at that shift's end, jobs.ts).
export const PORTAL_IN = "portal-in-";
const portalId = (type: "in" | "out", shiftId: string) => `portal-${type}-${shiftId}`;

// The shift a portal clock-in was for, from its id; after a manager's correction, from the punch the correction replaced.
async function portalShiftId(db: Conn, inId: string | null) {
  for (let id = inId, i = 0; id && i < 20; i++) {
    if (id.startsWith(PORTAL_IN)) return id.slice(PORTAL_IN.length);
    id = (await db.get("punches", id))?.replacesId ?? null;
  }
  return null;
}

// The online shift an open clock-in closes at the end of: only if it was clocked on the portal for that shift, the shift is still
// theirs and online, and the portal clock-in was inside its window. That's the original clock-in's time: a manager's correction
// (say, to a minute before the start) keeps the online rules; a shift moved since the clock-in doesn't. Otherwise null, and the
// kiosk's rules apply.
export async function onlineShiftOf(db: Conn, employeeId: string, inId: string | null) {
  const shiftId = await portalShiftId(db, inId), at = shiftId ? (await db.get("punches", PORTAL_IN + shiftId))?.at : undefined;
  const s = shiftId && at !== undefined ? await db.get("scheduledShifts", shiftId) : null;
  return s?.online && s.employeeId === employeeId && at! >= s.startAt && at! < s.endAt ? s : null;
}

// The automatic clock-out at an online shift's scheduled end: paid up to then (the owner's decision), but marked. Same id as the
// kiosk's automatic clock-out (jobs.ts), so whichever is written first wins and a clock-in is never closed twice.
export const onlineEndPunch = (inId: string, s: { propertyId: string; employeeId: string; endAt: number }, roleId: string | null, now: number) => ({
  id: `auto-out-${inId}`, propertyId: s.propertyId, employeeId: s.employeeId, roleId, type: "out" as const, at: s.endAt, source: "system" as const,
  onlineEnd: true, reason: "Online shift: clocked out at the scheduled end. Paid up to then; check it.", receivedAt: now,
});

export const portalInput = z.object({ type: z.enum(["in", "out"]), shiftId: z.string().min(1).max(100), photo: z.string().max(500_000).nullish() });

// Clock in or out on the portal. Only for the worker's own online shift: clock in from its scheduled start until it ends,
// clock out any time after that clock-in (after the scheduled end, the clock-out is at the end: online pay never runs past it).
// The server's clock is the official time. In-person shifts are kiosk only.
export async function portalPunch(db: Conn, actor: Actor, input: z.infer<typeof portalInput>, now = Date.now()) {
  if (actor.kind !== "employee") throw new Forbidden();
  const id = portalId(input.type, input.shiftId);
  const known = (await db.get("punches", id)) ?? (input.type === "out" ? await db.get("punches", `auto-out-${portalId("in", input.shiftId)}`) : null);
  if (known && known.employeeId !== actor.employeeId) return { ok: false as const, error: "not_found" as const };
  if (known) {
    // A resend is fine; a punch a manager has since corrected or removed is theirs to sort out, never reported as done.
    if (await db.first("punches", { eq: { replacesId: known.id } })) return { ok: false as const, error: "changed" as const };
    return { ok: true as const, duplicate: true, type: known.type, at: known.at };
  }
  const st = await employeeState(db, actor.propertyId, actor.employeeId, now);
  if (!ACTIONS[st.state].includes(input.type)) return { ok: false as const, error: "not_allowed" as const };
  if (input.type === "out") {
    // Their open clock-in must be this shift's portal clock-in. The shift itself may since have been changed or deleted.
    if ((await portalShiftId(db, st.inId)) !== input.shiftId) return { ok: false as const, error: "not_allowed" as const };
    const online = await onlineShiftOf(db, actor.employeeId, st.inId);
    const punch = online && now > online.endAt ? onlineEndPunch(st.inId!, online, st.roleId, now)
      : { id, propertyId: actor.propertyId, employeeId: actor.employeeId, roleId: st.roleId, type: "out" as const, at: now, source: "portal" as const, receivedAt: now };
    const r = await insertPunch(db, { ...punch, photo: input.photo ? await savePhoto(punch.id, input.photo, now) : null });
    return { ok: true as const, duplicate: r.duplicate, type: r.punch.type, at: r.punch.at };
  }
  const shift = await db.get("scheduledShifts", input.shiftId);
  if (!shift || shift.propertyId !== actor.propertyId || shift.employeeId !== actor.employeeId) return { ok: false as const, error: "not_found" as const };
  if (!shift.online) return { ok: false as const, error: "not_online" as const };
  if (now < shift.startAt || now >= shift.endAt) return { ok: false as const, error: "closed" as const };
  if (!(await jobsFor(db, actor.employeeId)).some((j) => j.id === shift.roleId)) return { ok: false as const, error: "no_job" as const };
  const { punch, duplicate } = await insertPunch(db, {
    id, propertyId: actor.propertyId, employeeId: actor.employeeId, roleId: shift.roleId, type: "in", at: now,
    source: "portal", receivedAt: now, photo: input.photo ? await savePhoto(id, input.photo, now) : null,
  });
  return { ok: true as const, duplicate, type: punch.type, at: punch.at };
}

// The portal's clock for today's online shifts (overnight ones too): what each one allows right now. An open clock-in whose shift
// was deleted still gets its Clock out.
export async function portalClock(db: Conn, actor: Actor, shifts: ScheduledShift[], today: string, timezone: string, now = Date.now()) {
  if (actor.kind !== "employee") throw new Forbidden();
  const st = await employeeState(db, actor.propertyId, actor.employeeId, now), openFor = await portalShiftId(db, st.inId);
  const list = [...shifts];
  if (openFor && !list.some((s) => s.id === openFor)) list.push((await db.get("scheduledShifts", openFor)) ?? { id: openFor, propertyId: actor.propertyId,
    employeeId: actor.employeeId, roleId: st.roleId ?? "", locationId: null, startAt: st.since!, endAt: st.since!, note: "Removed from the schedule", online: true, updatedBy: "", updatedAt: 0 });
  const out = [];
  for (const s of list) {
    const clockedIn = openFor === s.id;
    if (!clockedIn && !(s.online && (localDate(s.startAt, timezone) === today || s.endAt > now))) continue;
    const [inP, outP, autoP] = await Promise.all([portalId("in", s.id), portalId("out", s.id), `auto-out-${portalId("in", s.id)}`].map((id) => db.get("punches", id)));
    out.push({ shift: s, opensAt: s.startAt, inAt: inP?.at ?? null, outAt: (outP ?? autoP)?.at ?? null, auto: !outP && !!autoP,
      canIn: !inP && st.state === "out" && now >= s.startAt && now < s.endAt, canOut: clockedIn, early: now < s.startAt, ended: now >= s.endAt });
  }
  return out;
}

// JPEG from the front camera, stored privately (photos.ts). A bad image, or storage being down, never blocks the punch.
export async function savePhoto(punchId: string, dataUrl: string, at: number) {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  const buf = m ? Buffer.from(m[1], "base64") : null;
  if (!buf || buf.length > 350_000 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  if (!/^[A-Za-z0-9-]{1,80}$/.test(punchId)) return null;
  const d = new Date(at);
  const rel = `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${punchId}.jpg`;
  try {
    await getPhotos().save(rel, buf);
    return rel;
  } catch (err) {
    console.error("[timeclock photos]", err);
    return null;
  }
}
