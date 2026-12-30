// Demo organization for local testing: `npm run db:seed`. Refuses to run on a database that has data.
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { DateTime } from "luxon";
import { databaseKind, getDb, type Conn } from "./db/client.ts";
import { correctPunch, insertPunch, writeAudit, type Actor, type PunchInput } from "./access.ts";
import { FIRST_WORKER_TYPE } from "./admin.ts";
import { saveShift } from "./schedule.ts";
import { hashPassword, pinHmac, sha256 } from "./secrets.ts";

// Demo logins and kiosk token. Local testing only, never for real use.
export const DEMO = {
  owner: { email: "owner@demo.test", password: "Test1234" },
  manager: { email: "manager@demo.test", password: "test1234" },
  kioskToken: "demo-kiosk-token-staff-entrance",
  // Tests seed all 15 PEOPLE below, PINs 1001 to 1015 in that order. `npm run db:seed` seeds only DEMO_TEAM, PINs 1001 to 1005
  // in the same order, each with an email for the test sign-in page: first name @employee.test, like maria@employee.test.
};

const P = "demo";
const TZ = "America/New_York";
const KIOSK = "kiosk-staff-entrance";
const MANAGER = "user-jordan-kim";
export const EMPLOYEE_TYPE = "type-employee";

// One department; the jobs under it are what people clock in as.
const DEPARTMENTS: Record<string, string[]> = {
  "Hotel Staff": ["Front desk agent", "Night auditor", "Barista", "Room attendant", "Banquet server", "Server", "Cook"],
};
const LOCATIONES = [{ id: "location-downtown", name: "Downtown" }, { id: "location-riverside", name: "Riverside" }];
const locationOf = (person: Person) => LOCATIONES[PEOPLE.indexOf(person) < 8 ? 0 : 1].id; // the first 8 people are at Downtown

// [first, last, [role, $/h] (first role is primary)]
type Person = [string, string, [string, number][]];
const PEOPLE: Person[] = [
  ["Maria", "Lopez", [["Front desk agent", 19.5], ["Server", 16]]],
  ["Priya", "Shah", [["Front desk agent", 19]]],
  ["James", "Carter", [["Front desk agent", 18.5]]],
  ["Ana", "Ruiz", [["Room attendant", 17]]],
  ["Luis", "Ortega", [["Room attendant", 17], ["Banquet server", 17.5]]],
  ["Grace", "Kim", [["Room attendant", 16.75]]],
  ["Fatima", "Diallo", [["Room attendant", 17.25]]],
  ["Devon", "Price", [["Barista", 24]]],
  ["Tom", "Becker", [["Barista", 22.5]]],
  ["Kim", "Nguyen", [["Server", 15]]],
  ["Rosa", "Alvarez", [["Cook", 15]]],
  ["Ethan", "Brooks", [["Cook", 15], ["Server", 15.5]]],
  ["Samuel", "Okafor", [["Night auditor", 21]]],
  ["Nadia", "Haddad", [["Night auditor", 20.5], ["Front desk agent", 19]]],
  ["Owen", "Fischer", [["Banquet server", 16.5]]],
];

// Local times. "end" before "start" means it ends the next morning.
type Shift = { role?: string; start: string; end: string | null; breaks?: [string, string][]; offline?: boolean; autoOut?: boolean };
// Person shifts: 4 to 5 hours, 2 or 3 days a week.
const USUAL: Record<string, Shift> = {
  "Front desk agent": { start: "09:00", end: "14:00" },
  "Room attendant": { start: "10:00", end: "15:00" },
  "Banquet server": { start: "12:00", end: "17:00" },
  "Barista": { start: "13:00", end: "18:00" },
  Server: { start: "15:00", end: "19:30" },
  "Cook": { start: "08:30", end: "12:30" },
  "Night auditor": { start: "19:00", end: "23:00" },
};

const lib = "Front desk agent";
// Edge cases the manager screens and hours engine must handle. "off" = day off.
const SPECIAL: Record<string, Shift | "off"> = {
  // Two roles, 41h 35m in the week of Nov 1: overtime across roles.
  "Maria Lopez|2026-11-01": "off",
  "Maria Lopez|2026-11-02": { role: lib, start: "07:02", end: "15:31", breaks: [["11:30", "12:00"]] },
  "Maria Lopez|2026-11-03": { role: lib, start: "07:00", end: "15:05", breaks: [["11:30", "12:00"]] },
  "Maria Lopez|2026-11-04": { role: lib, start: "07:01", end: "15:01", breaks: [["11:30", "12:00"]] }, // corrected to 15:31 below
  "Maria Lopez|2026-11-05": { role: "Server", start: "17:00", end: "23:48", breaks: [["20:00", "20:30"]] },
  "Maria Lopez|2026-11-06": { role: lib, start: "06:59", end: "15:42", breaks: [["11:30", "12:00"]] },
  "Maria Lopez|2026-11-07": { role: lib, start: "07:05", end: "10:35" },
  "Devon Price|2026-11-07": { start: "06:58", end: null }, // missing clock-out
  "Ana Ruiz|2026-11-06": { start: "08:00", end: "15:40" }, // a long day, no break
  "Grace Kim|2026-11-03": { start: "08:00", end: "16:15", breaks: [["12:00", "12:15"]] }, // a short break (from before the Break button was removed), paid
  "Tom Becker|2026-10-30": { start: "07:00", end: "20:30", breaks: [["12:00", "12:30"]] }, // long shift
  "Samuel Okafor|2026-10-31": { start: "23:00", end: "07:30", breaks: [["03:00", "03:30"]] }, // clocks fall back overnight
  "Samuel Okafor|2026-11-05": { start: "23:00", end: null, autoOut: true }, // auto clocked out after 16h
  "Priya Shah|2026-11-04": { start: "07:00", end: "15:30", breaks: [["11:30", "12:00"]], offline: true }, // Wi-Fi was down
  "Luis Ortega|2026-11-02": { role: "Banquet server", start: "08:00", end: "16:30", breaks: [["12:30", "13:00"]] },
  "Ethan Brooks|2026-10-30": { role: "Server", start: "17:00", end: "23:45", breaks: [["20:00", "20:30"]] },
};

const WORKDAYS = [[1, 3, 5], [2, 4]]; // Mon/Wed/Fri or Tue/Thu
const FIRST_DAY = "2026-10-25"; // a Sunday
const LAST_DAY = "2026-11-09";

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");

// Deterministic jitter so punches look human but the seed is repeatable.
function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
}

// The five people in the demo database (`npm run db:seed`): three at Downtown, two in Riverside.
const DEMO_TEAM = PEOPLE.filter(([first]) => ["Maria", "Ana", "Devon", "Kim", "Samuel"].includes(first));

export async function seed(db: Conn, lastDay = LAST_DAY, people = PEOPLE) {
  if (await db.first("properties")) throw new Error("Database already has data. Start from an empty database.");
  const rand = rng(42);

  const pending: PunchInput[] = [];
  await db.transaction(async (tx) => {
    await tx.insert("properties", { id: P, name: "Harborview Hotel", timezone: TZ, createdAt: Date.UTC(2026, 7, 1) });
    for (const c of LOCATIONES) await tx.insert("locations", { ...c, propertyId: P });
    await tx.insert("workerTypes", { id: EMPLOYEE_TYPE, propertyId: P, ...FIRST_WORKER_TYPE, defaultWeeklyLimitMinutes: 20 * 60, createdAt: Date.UTC(2026, 7, 1) });
    const roleIds: Record<string, string> = {};
    for (const [dept, roleNames] of Object.entries(DEPARTMENTS)) {
      const deptId = `dept-${slug(dept)}`;
      await tx.insert("departments", { id: deptId, propertyId: P, name: dept });
      for (const name of roleNames) {
        roleIds[name] = `role-${slug(name)}`;
        await tx.insert("roles", { id: roleIds[name], propertyId: P, departmentId: deptId, name });
      }
    }

    await tx.insert("users", { id: "user-alex-morgan", propertyId: P, email: DEMO.owner.email, name: "Alex Morgan", role: "owner", passwordHash: hashPassword(DEMO.owner.password) });
    await tx.insert("users", { id: MANAGER, propertyId: P, email: DEMO.manager.email, name: "Jordan Kim", role: "manager", passwordHash: hashPassword(DEMO.manager.password) });
    await tx.insert("kioskDevices", { id: KIOSK, propertyId: P, name: "Front desk iPad", tokenHash: sha256(DEMO.kioskToken) });

    for (const [i, person] of people.entries()) {
      const [first, last, jobs] = person;
      const empId = `emp-${slug(`${first} ${last}`)}`;
      await tx.insert("employees", { id: empId, propertyId: P, workerTypeId: EMPLOYEE_TYPE, weeklyLimitMinutes: 20 * 60, firstName: first, lastName: last, payrollId: String(5001 + i), locationId: locationOf(person), pinHmac: pinHmac(String(1001 + i)) });
      for (const [j, [role, rate]] of jobs.entries())
        await tx.insert("employeeRoles", { id: `${empId}_${roleIds[role]}`, propertyId: P, employeeId: empId, roleId: roleIds[role], rateCents: Math.round(rate * 100), isPrimary: j === 0 });
      planPunches(person, i, roleIds, lastDay, rand, pending);
    }
  });

  // Insert in time order so the tamper-evidence chain reads chronologically.
  pending.sort((a, b) => a.at - b.at);
  for (let i = 0; i < pending.length; i += 200) { // a few hundred writes per transaction keeps each commit small
    await db.transaction(async (tx) => { for (const p of pending.slice(i, i + 200)) await insertPunch(tx, p); });
  }

  // A manager fixes Maria's forgotten clock-out on Wed, Nov 4.
  const manager: Actor = { kind: "user", userId: MANAGER, propertyId: P, role: "manager" };
  const wrongOut = pending.find((p) => p.employeeId === "emp-maria-lopez" && p.type === "out" &&
    DateTime.fromMillis(p.at, { zone: TZ }).toISODate() === "2026-11-04");
  if (wrongOut) {
    await correctPunch(db, manager, {
      punchId: wrongOut.id,
      at: DateTime.fromISO("2026-11-04T15:31", { zone: TZ }).toMillis(),
      reason: "Forgot to clock out. Confirmed with the front desk manager.",
    });
  }
  await writeAudit(db, { kind: "system", propertyId: P }, "seed", P, { punches: pending.length });
  return { punches: pending.length };
}

function planPunches(person: Person, i: number, roleIds: Record<string, string>, lastDay: string, rand: () => number, pending: PunchInput[]) {
    const [first, last, jobs] = person, name = `${first} ${last}`;
    const empId = `emp-${slug(name)}`;

    for (let d = DateTime.fromISO(FIRST_DAY, { zone: TZ }); d <= DateTime.fromISO(lastDay, { zone: TZ }); d = d.plus({ days: 1 })) {
      const date = d.toISODate()!;
      const dow = d.weekday % 7; // Sunday = 0
      const special = SPECIAL[`${name}|${date}`];
      if (special === "off" || (!special && !WORKDAYS[i % 2].includes(dow))) continue;
      const shift = special ?? USUAL[jobs[0][0]];
      const jitter = () => (special ? 0 : Math.round(rand() * 7) - 3);
      const at = (hhmm: string, minAt?: number, jittered = true) => {
        const [h, m] = hhmm.split(":").map(Number);
        let t = DateTime.fromObject({ year: d.year, month: d.month, day: d.day, hour: h, minute: m }, { zone: TZ });
        if (minAt !== undefined && t.toMillis() <= minAt) t = t.plus({ days: 1 }); // past midnight
        return t.toMillis() + (jittered ? jitter() : 0) * 60_000;
      };
      const base = { propertyId: P, employeeId: empId, roleId: roleIds[shift.role ?? jobs[0][0]], deviceId: KIOSK };
      const start = at(shift.start);
      const add = (type: PunchInput["type"], t: number) => pending.push({
        ...base, id: randomUUID(), type, at: t, source: "kiosk",
        ...(shift.offline ? { offline: true, deviceAt: t, receivedAt: t + 9 * 3600_000 } : { receivedAt: t }),
      });
      add("in", start);
      // Breaks are exact so only the deliberate edge cases get flagged.
      for (const [bs, be] of shift.breaks ?? []) { add("break_start", at(bs, start, false)); add("break_end", at(be, start, false)); }
      if (shift.end) add("out", at(shift.end, start));
      if (shift.autoOut) pending.push({ ...base, id: randomUUID(), type: "out", at: start + 16 * 3600_000, receivedAt: start + 16 * 3600_000,
        source: "system", deviceId: null, reason: "Automatic clock-out after 16 hours. Needs manager review." });
    }
}

// Only for `npm run db:seed`, never in tests, because it depends on today: emails to sign in with, and four weeks of planned shifts.
async function upcoming(db: Conn, today: DateTime, people: Person[]) {
  const manager: Actor = { kind: "user", userId: MANAGER, propertyId: P, role: "manager" };
  const sunday = today.minus({ days: today.weekday % 7 });
  for (const [i, [first, last, [[job]]]] of people.entries()) {
    const employeeId = `emp-${slug(`${first} ${last}`)}`, { start, end } = USUAL[job];
    await db.update("employees", employeeId, { email: `${first.toLowerCase()}@employee.test` });
    for (const dow of first === "Maria" ? [1, 2, 3, 4, 5] : WORKDAYS[i % 2]) // Maria: 25 hours, over her 20
      await saveShift(db, manager, { employeeId, roleId: `role-${slug(job)}`, date: sunday.plus({ days: dow }).toISODate()!, start, end: end!, repeat: "weekly", until: sunday.plus({ days: 27 }).toISODate()! });
  }
}

// `npm run db:seed` fills an empty SQLite file or the Firestore emulator with the demo organization. It refuses a real Firebase project.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    if (databaseKind() === "firebase" && !process.env.FIRESTORE_EMULATOR_HOST) throw new Error("The demo organization only goes into SQLite or the Firestore emulator, never a real Firebase project.");
    const db = getDb(), today = DateTime.now().setZone(TZ), yesterday = today.minus({ days: 1 }).toISODate()!;
    const { punches } = await seed(db, yesterday, DEMO_TEAM);
    await upcoming(db, today, DEMO_TEAM);
    console.log(`Seeded Harborview Hotel: ${DEMO_TEAM.length} people, ${punches} punches (${FIRST_DAY} to ${yesterday}), and a schedule for four weeks.`);
    console.log("Demo logins and kiosk token are in src/server/seed.ts (DEMO).");
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
