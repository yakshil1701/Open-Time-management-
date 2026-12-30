// Sign-in: owners and managers by password or Google, workers by Google only. Sessions are random tokens; only their hash is stored.
import type { Conn } from "./db/client.ts";
import { hashPassword, newToken, sha256, verifyPassword } from "./secrets.ts";
import { FULL, SHARED_ADMIN, type Actor } from "./access.ts";

// Cookies on localhost are shared by every app on any port, so the name must be ours alone.
export const SESSION_COOKIE = "timeclock_session";
export const SESSION_HOURS = 12;
export const MAX_FAILS = 5;
export const LOCK_MS = 15 * 60_000;
const DUMMY = hashPassword("timing-equalizer"); // unknown emails take as long as wrong passwords

export async function login(db: Conn, email: string, password: string, now = Date.now()) {
  // A transaction, so two wrong passwords at the same moment both count.
  return db.transaction(async (tx) => {
    const user = await tx.first("users", { eq: { email: email.trim().toLowerCase() } });
    if (user?.lockedUntil && user.lockedUntil > now) return { ok: false as const, error: "locked" as const, until: user.lockedUntil };
    const valid = verifyPassword(password, user?.passwordHash ?? DUMMY) && !!user?.active;
    if (!user || !valid) {
      if (user) {
        const fails = user.failedLogins + 1, locked = fails >= MAX_FAILS;
        await tx.update("users", user.id, { failedLogins: locked ? 0 : fails, lockedUntil: locked ? now + LOCK_MS : null });
        if (locked) return { ok: false as const, error: "locked" as const, until: now + LOCK_MS };
      }
      return { ok: false as const, error: "invalid" as const };
    }
    await tx.update("users", user.id, { failedLogins: 0, lockedUntil: null });
    return { ok: true as const, token: await startSession(tx, { userId: user.id }, now) };
  });
}

async function startSession(db: Conn, who: { userId: string } | { employeeId: string }, now: number) {
  const token = newToken();
  await db.insert("sessions", { id: sha256(token), ...who, expiresAt: now + SESSION_HOURS * 3600_000 });
  return token;
}

// An email Google has vouched for (see google.ts). Only people already added get in; nobody signs themselves up.
// Workers only if their worker type allows the portal.
export async function emailLogin(db: Conn, email: string, now = Date.now()) {
  const mail = email.trim().toLowerCase();
  let user = await db.first("users", { eq: { email: mail, active: true } });
  // The shared admin account is built in: its first Google sign-in makes it, as an owner of the organization.
  const organization = !user && mail === SHARED_ADMIN ? await db.first("properties") : null;
  if (organization) user = await db.insert("users", { id: crypto.randomUUID(), propertyId: organization.id, email: mail, name: "Shared admin", role: "owner", passwordHash: hashPassword(newToken()) });
  if (user) return { kind: "staff" as const, token: await startSession(db, { userId: user.id }, now) };
  const person = await db.first("employees", { eq: { email: mail, active: true } });
  if (person && (await portalAllowed(db, person.workerTypeId))) return { kind: "person" as const, token: await startSession(db, { employeeId: person.id }, now) };
  return null;
}

// No worker type (shouldn't happen after setup) means the old behaviour: portal allowed.
async function portalAllowed(db: Conn, workerTypeId: string | null) {
  if (!workerTypeId) return true;
  const t = await db.get("workerTypes", workerTypeId);
  return !!t && t.portalAccess;
}

async function liveSession(db: Conn, token: string | undefined, now: number) {
  if (!token) return null;
  const s = await db.get("sessions", sha256(token));
  return s && s.expiresAt > now ? s : null;
}

// onBehalfOf: the name typed on the shared admin account for this browser session (see session.ts).
export async function sessionActor(db: Conn, token: string | undefined, now = Date.now(), onBehalfOf: string | null = null) {
  const s = await liveSession(db, token, now);
  if (!s?.userId) return null;
  const row = await db.get("users", s.userId);
  if (!row?.active) return null;
  const shared = row.email === SHARED_ADMIN;
  const actor: Actor & { kind: "user" } = shared
    ? { kind: "user", userId: row.id, propertyId: row.propertyId, role: "owner", access: FULL, types: null, shared, onBehalfOf }
    : { kind: "user", userId: row.id, propertyId: row.propertyId, role: row.role, access: row.access, types: row.workerTypes ?? null };
  return { actor, name: row.name };
}

// Checked on every request, so a deleted worker, or one whose type lost portal access, is out at once.
export async function personSession(db: Conn, token: string | undefined, now = Date.now()) {
  const s = await liveSession(db, token, now);
  if (!s?.employeeId) return null;
  const row = await db.get("employees", s.employeeId);
  if (!row?.active || !(await portalAllowed(db, row.workerTypeId))) return null;
  const actor: Actor & { kind: "employee" } = { kind: "employee", employeeId: row.id, propertyId: row.propertyId };
  return { actor, firstName: row.firstName };
}

export async function logout(db: Conn, token: string | undefined) {
  if (token) await db.remove("sessions", sha256(token));
}

// Sessions of one person, for signing them out everywhere.
export async function endSessions(db: Conn, who: { userId: string } | { employeeId: string }, exceptToken?: string) {
  const keep = exceptToken ? sha256(exceptToken) : null;
  for (const s of await db.find("sessions", { eq: who })) if (s.id !== keep) await db.remove("sessions", s.id);
}
