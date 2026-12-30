// The collections in the database, their fields, and the rules the database used to enforce (unique values, allowed
// values, append-only records). The data layer (client.ts) applies these on every write, whatever the caller.
// Times are UTC epoch milliseconds. Money is integer cents. Every field is always present (null when empty).

export const PUNCH_TYPES = ["in", "out", "break_start", "break_end"] as const;
export const PUNCH_SOURCES = ["kiosk", "manager", "system", "portal"] as const; // portal: an online shift, clocked on the employee portal
export const REQUEST_KINDS = ["missed_in", "missed_out", "wrong_time", "missing_shift", "other"] as const;
export const REQUEST_STATUSES = ["open", "resolved", "dismissed"] as const;
export const USER_ROLES = ["owner", "manager"] as const;

export type Property = { id: string; name: string; timezone: string; settings: unknown; createdAt: number };

// Downtown, Riverside.
export type Location = { id: string; propertyId: string; name: string };

export type Department = { id: string; propertyId: string; name: string; active: boolean };

// A job someone can clock in as (Front desk agent, Server). Belongs to a department.
export type Role = { id: string; propertyId: string; departmentId: string; name: string; active: boolean };

// The kinds of people who use the clock: Employee, Security guard, Contractor... Set up by the owner.
export type WorkerType = {
  id: string; propertyId: string; name: string;
  idLabel: string; // what their ID is called on screens and in the Excel file: "Employee ID", "Employee ID"
  defaultWeeklyLimitMinutes: number; // filled in for new people of this type
  portalAccess: boolean; // may sign in with Google to see their own schedule and hours
  inPayExport: boolean; // their hours and pay go in the payroll Excel file
  // Not people (guards, contractors): they clock in and out with a photo, nothing else. No schedule, portal or payroll file.
  // Missing on types saved before it existed, which means internal.
  external?: boolean;
  active: boolean; createdAt: number;
};

export type Employee = {
  id: string; propertyId: string; workerTypeId: string | null; firstName: string; lastName: string;
  payrollId: string | null; // their ID (employee ID, employee ID); the label comes from their worker type
  pinHmac: string; // keyed hash, see src/server/secrets.ts
  phone: string | null; email: string | null; // the Google account they sign in with; none = no portal
  weeklyLimitMinutes: number; locationId: string | null; active: boolean; createdAt: number; deactivatedAt: number | null;
};

// Pay rate per person per job. id = `${employeeId}_${roleId}`.
export type EmployeeRole = { id: string; propertyId: string; employeeId: string; roleId: string; rateCents: number; isPrimary: boolean };

export type User = {
  id: string; propertyId: string; email: string; name: string; role: (typeof USER_ROLES)[number]; passwordHash: string;
  active: boolean; createdAt: number; failedLogins: number; lockedUntil: number | null;
  access?: Partial<Record<string, number>>; // a level (0 None to 3 Full) per section; missing = from role (src/server/access.ts)
  workerTypes?: string[] | null; // the worker types they see; missing or null = all
};

// A signed-in browser: staff (userId) or a person on the portal (employeeId), never both. id = sha256 of the cookie value.
export type Session = { id: string; userId: string | null; employeeId: string | null; createdAt: number; expiresAt: number };

export type KioskDevice = {
  id: string; propertyId: string; name: string; tokenHash: string; createdAt: number; revokedAt: number | null; lastSeenAt: number | null;
  failedPins: number; lockedUntil: number | null; setupCodeHash: string | null; setupExpiresAt: number | null;
};

// Append-only and hash-chained. A correction is a new row with replacesId -> the row it supersedes; voided=true removes it.
export type Punch = {
  id: string; // client-generated UUID = idempotency key for offline sync
  propertyId: string; employeeId: string; roleId: string | null; type: (typeof PUNCH_TYPES)[number];
  at: number; // official time: server clock, or device clock for offline punches
  receivedAt: number; deviceAt: number | null; offline: boolean; source: (typeof PUNCH_SOURCES)[number]; deviceId: string | null;
  photo: string | null; replacesId: string | null; voided: boolean; reason: string | null; editedBy: string | null;
  seq: number; prevHash: string | null; hash: string; // chain position and fingerprints, set by the data layer
  // The automatic clock-out of an online shift at its scheduled end (jobs.ts): paid, unlike other automatic ones, but flagged.
  onlineEnd?: boolean;
};

// Plans, not time records: they can be changed and deleted (every change is in the audit log).
export type ScheduledShift = {
  id: string; propertyId: string; employeeId: string; roleId: string; locationId: string | null;
  startAt: number; endAt: number; note: string | null; updatedBy: string; updatedAt: number;
  online?: boolean; // worked from home, clocked on the employee portal; missing on shifts saved before it existed = in person
};

export type CorrectionRequest = {
  id: string; propertyId: string; employeeId: string; workDate: string; kind: (typeof REQUEST_KINDS)[number]; note: string | null;
  deviceId: string | null; createdAt: number; status: (typeof REQUEST_STATUSES)[number];
  resolvedBy: string | null; resolvedAt: number | null; resolution: string | null;
};

// Append-only and hash-chained, like punches. employeeId: who it's about, when there is one (for lookups).
export type AuditEntry = {
  id: string; propertyId: string; actor: string; action: string; entityId: string | null; details: unknown; employeeId: string | null;
  onBehalfOf?: string; // the name typed on the shared admin account
  at: number; seq: number; prevHash: string | null; hash: string;
};

// Things managers should know about, made by background jobs.
export type Alert = {
  id: string; propertyId: string; kind: string; dedupeKey: string; employeeId: string | null; message: string;
  sms: string; smsError: string | null; createdAt: number;
};

// When each periodic job last ran. id = the job's name.
export type JobRun = { id: string; lastAt: number; ok: boolean; detail: string | null };

export type Tables = {
  properties: Property; locations: Location; departments: Department; roles: Role; workerTypes: WorkerType;
  employees: Employee; employeeRoles: EmployeeRole; users: User; sessions: Session; kioskDevices: KioskDevice;
  punches: Punch; scheduledShifts: ScheduledShift; correctionRequests: CorrectionRequest; auditLog: AuditEntry;
  alerts: Alert; jobRuns: JobRun;
};
export type Table = keyof Tables;

type Spec<T> = {
  defaults?: () => Partial<T>; // filled in when a field is missing on insert
  unique?: (keyof T & string)[][]; // like SQL UNIQUE: rows with a null in the key are ignored
  json?: (keyof T & string)[]; // stored as JSON text (Firestore can't hold every shape, e.g. nested arrays)
  appendOnly?: string; // updates and deletes are refused with this message
  chained?: boolean; // tamper-evident hash chain (seq, prevHash, hash)
  check?: (row: T) => string | null; // a broken rule, or null
};

const oneOf = (v: unknown, list: readonly string[], what: string) => (list.includes(v as string) ? null : `${what} must be one of ${list.join(", ")}`);
const now = () => Date.now();

export const SPECS: { [K in Table]: Spec<Tables[K]> } = {
  properties: { defaults: () => ({ settings: {}, createdAt: now() }), json: ["settings"] },
  locations: { unique: [["propertyId", "name"]] },
  departments: { defaults: () => ({ active: true }), unique: [["propertyId", "name"]] },
  roles: { defaults: () => ({ active: true }), unique: [["propertyId", "name"]] },
  workerTypes: {
    defaults: () => ({ idLabel: "ID", defaultWeeklyLimitMinutes: 40 * 60, portalAccess: true, inPayExport: true, external: false, active: true, createdAt: now() }),
    unique: [["propertyId", "name"]],
  },
  employees: {
    defaults: () => ({ workerTypeId: null, payrollId: null, phone: null, email: null, weeklyLimitMinutes: 40 * 60, locationId: null, active: true, createdAt: now(), deactivatedAt: null }),
    unique: [["propertyId", "pinHmac"], ["propertyId", "payrollId"], ["email"]],
  },
  employeeRoles: { defaults: () => ({ isPrimary: false }) },
  users: {
    defaults: () => ({ active: true, createdAt: now(), failedLogins: 0, lockedUntil: null }),
    unique: [["email"]],
    json: ["access", "workerTypes"],
    check: (u) => oneOf(u.role, USER_ROLES, "users.role"),
  },
  sessions: {
    defaults: () => ({ userId: null, employeeId: null, createdAt: now() }),
    check: (s) => ((s.userId === null) === (s.employeeId === null) ? "a session belongs to exactly one person" : null),
  },
  kioskDevices: {
    defaults: () => ({ createdAt: now(), revokedAt: null, lastSeenAt: null, failedPins: 0, lockedUntil: null, setupCodeHash: null, setupExpiresAt: null }),
    unique: [["tokenHash"]],
  },
  punches: {
    defaults: () => ({ roleId: null, deviceAt: null, offline: false, deviceId: null, photo: null, replacesId: null, voided: false, reason: null, editedBy: null }),
    unique: [["replacesId"]],
    appendOnly: "punches are append-only",
    chained: true,
    check: (p) => oneOf(p.type, PUNCH_TYPES, "punches.type") ?? oneOf(p.source, PUNCH_SOURCES, "punches.source")
      ?? (p.source !== "kiosk" && p.source !== "portal" && !p.reason?.trim() ? "punches.reason is required unless the worker punched it (kiosk or portal)" : null)
      ?? (p.onlineEnd && (p.source !== "system" || p.type !== "out") ? "only an automatic clock-out can end an online shift" : null)
      ?? (p.source === "manager" && !p.editedBy ? "punches.editedBy is required for manager punches" : null)
      ?? (p.voided && !p.replacesId ? "only a correction can remove a punch" : null),
  },
  scheduledShifts: {
    defaults: () => ({ locationId: null, note: null }),
    check: (s) => (s.endAt > s.startAt ? null : "a shift must end after it starts"),
  },
  correctionRequests: {
    defaults: () => ({ note: null, deviceId: null, createdAt: now(), status: "open", resolvedBy: null, resolvedAt: null, resolution: null }),
    check: (r) => oneOf(r.kind, REQUEST_KINDS, "correctionRequests.kind") ?? oneOf(r.status, REQUEST_STATUSES, "correctionRequests.status"),
  },
  auditLog: { defaults: () => ({ entityId: null, details: null, employeeId: null }), json: ["details"], appendOnly: "audit_log is append-only", chained: true },
  alerts: { defaults: () => ({ employeeId: null, sms: "not_needed", smsError: null, createdAt: now() }), unique: [["dedupeKey"]] },
  jobRuns: { defaults: () => ({ detail: null }) },
};
