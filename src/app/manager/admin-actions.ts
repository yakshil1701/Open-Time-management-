"use server";
import { refresh } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/server/db/client.ts";
import { requireUser, WHO_COOKIE } from "@/server/session.ts";
import { SECTIONS } from "@/server/access.ts";
import * as admin from "@/server/admin.ts";
import { resolveRequest } from "@/server/requests.ts";
import { SESSION_COOKIE } from "@/server/auth.ts";
import { fail } from "./errors.ts";
import type { FormState } from "./ui.tsx";

const str = (d: FormData, k: string) => String(d.get(k) ?? "");
// The record a button acts on (from a hidden field). Checked like every other input; inside run() a bad one is a normal error.
const idOf = (d: FormData) => { const r = z.string().min(1).max(100).safeParse(d.get("id")); if (!r.success) throw new admin.Invalid("Reload the page and try again."); return r.data; };

async function run<T extends object>(fn: (actor: Awaited<ReturnType<typeof requireUser>>["actor"]) => T | Promise<T>): Promise<FormState & Partial<T>> {
  const { actor } = await requireUser();
  try {
    const out = await fn(actor);
    refresh();
    return { ok: true, ...out };
  } catch (e) {
    return fail(e) as FormState & Partial<T>;
  }
}

// ---------- Departments and jobs ----------

export async function addDepartmentAction(_: FormState, d: FormData) {
  return run(async (a) => { await admin.addDepartment(getDb(), a, str(d, "name")); return { message: `Added ${str(d, "name").trim()}.` }; });
}
export async function addJobAction(_: FormState, d: FormData) {
  return run(async (a) => { await admin.addJob(getDb(), a, str(d, "departmentId"), str(d, "name")); return { message: `Added ${str(d, "name").trim()}.` }; });
}
export async function updateDepartmentAction(_: FormState, d: FormData) {
  return run(async (a) => { await admin.updateDepartment(getDb(), a, idOf(d), d.has("active") ? { active: str(d, "active") === "1" } : { name: str(d, "name") }); return {}; });
}
export async function updateJobAction(_: FormState, d: FormData) {
  return run(async (a) => { await admin.updateJob(getDb(), a, idOf(d), d.has("active") ? { active: str(d, "active") === "1" } : { name: str(d, "name") }); return {}; });
}

export async function removeDepartmentAction(_: FormState, d: FormData) {
  return run(async (a) => { await admin.removeDepartment(getDb(), a, idOf(d)); return {}; });
}
export async function removeJobAction(_: FormState, d: FormData) {
  return run(async (a) => { await admin.removeJob(getDb(), a, idOf(d)); return {}; });
}

// ---------- People ----------

const jobsInput = z.array(z.object({ roleId: z.string(), rate: z.string(), isPrimary: z.boolean() }));
function parseJobs(d: FormData): admin.Job[] {
  let raw: unknown;
  try { raw = JSON.parse(str(d, "jobs") || "[]"); } catch { throw new admin.Invalid("Jobs couldn't be read. Reload and try again."); }
  const jobs = jobsInput.safeParse(raw);
  if (!jobs.success) throw new admin.Invalid("Jobs couldn't be read. Reload and try again.");
  return jobs.data.map((j) => {
    if (!j.roleId) throw new admin.Invalid("Pick a job for every row.");
    if (!/^\$?\d{1,4}(\.\d{1,2})?$/.test(j.rate.trim())) throw new admin.Invalid(`"${j.rate}" isn't a pay rate like 18.50.`);
    return { roleId: j.roleId, rateCents: Math.round(Number(j.rate.trim().replace("$", "")) * 100), isPrimary: j.isPrimary };
  });
}
// An empty weekly limit means the worker type's usual one (new people) or what they had (existing people).
const personInput = (d: FormData) => ({ firstName: str(d, "firstName"), lastName: str(d, "lastName"), payrollId: str(d, "payrollId"), phone: str(d, "phone"),
  email: str(d, "email"), locationId: str(d, "locationId"), workerTypeId: str(d, "workerTypeId"),
  weeklyLimitMinutes: str(d, "weeklyHours").trim() === "" ? undefined : Math.round(Number(str(d, "weeklyHours")) * 60) });

export async function createEmployeeAction(_: FormState, d: FormData) {
  return run(async (a) => {
    const { id, pin } = await admin.createEmployee(getDb(), a, personInput(d), parseJobs(d), str(d, "pin").trim() || null);
    return { id, pin, name: `${str(d, "firstName").trim()} ${str(d, "lastName").trim()}` };
  });
}
export async function saveEmployeeAction(_: FormState, d: FormData) {
  return run(async (a) => { await admin.saveEmployee(getDb(), a, idOf(d), personInput(d), parseJobs(d)); return { message: "Saved." }; });
}
export async function resetPinAction(_: FormState, d: FormData) {
  return run(async (a) => ({ pin: await admin.resetPin(getDb(), a, idOf(d), str(d, "pin").trim() || null) }));
}
export async function deleteEmployeeAction(_: FormState, d: FormData) {
  const r = await run(async (a) => { await admin.deleteEmployee(getDb(), a, idOf(d)); return {}; });
  if (r?.ok) redirect("/manager/employees");
  return r;
}
export async function restoreEmployeeAction(_: FormState, d: FormData) {
  return run(async (a) => { await admin.restoreEmployee(getDb(), a, idOf(d)); return {}; });
}
export async function importAction(_: unknown, d: FormData) {
  const { actor } = await requireUser();
  try {
    const r = await admin.importEmployees(getDb(), actor, str(d, "csv"), str(d, "mode") === "import", { location: str(d, "location"), job: str(d, "job"), rate: str(d, "rate") });
    if (r.created.length) refresh();
    return { ...r, error: undefined };
  } catch (e) {
    return { ...fail(e), ok: false, lines: [], count: 0, created: [] };
  }
}

// ---------- Worker types (owner) ----------

// A worker type's fields; `p` is the prefix of their names (the Settings form has a row per type).
const workerTypeOf = (d: FormData, p = ""): admin.WorkerTypeInput => {
  const hours = str(d, `${p}weeklyHours`).trim();
  return {
    name: str(d, `${p}name`), idLabel: str(d, `${p}idLabel`),
    defaultWeeklyLimitMinutes: hours === "" ? NaN : Math.round(Number(hours) * 60),
    portalAccess: d.get(`${p}portalAccess`) === "on", inPayExport: d.get(`${p}inPayExport`) === "on", external: d.get(`${p}external`) === "on",
    ...(d.has(`${p}active`) && { active: str(d, `${p}active`) === "1" }),
  };
};
// Turn a type on or off (its other fields come along unchanged).
export async function saveWorkerTypeAction(_: FormState, d: FormData) {
  return run(async (a) => {
    await admin.saveWorkerType(getDb(), a, idOf(d), workerTypeOf(d));
    return { message: "Saved." };
  });
}
export async function removeWorkerTypeAction(_: FormState, d: FormData) {
  return run(async (a) => {
    const deleted = await admin.removeWorkerType(getDb(), a, idOf(d));
    return { message: deleted ? "Removed." : "Turned off. People who had it keep it on their records." };
  });
}

// ---------- Kiosks ----------

export async function addKioskAction(_: FormState, d: FormData) {
  return run(async (a) => ({ ...(await admin.addKiosk(getDb(), a, str(d, "name"))), name: str(d, "name").trim() }));
}
export async function newCodeAction(_: FormState, d: FormData) {
  return run(async (a) => await admin.newSetupCode(getDb(), a, idOf(d)));
}
export async function revokeKioskAction(_: FormState, d: FormData) {
  return run(async (a) => { await admin.revokeKiosk(getDb(), a, idOf(d)); return {}; });
}

// ---------- Settings and access (owner) ----------

const num = (d: FormData, k: string) => (str(d, k).trim() === "" ? null : Number(str(d, k)));
const hoursToMin = (d: FormData, k: string) => { const v = num(d, k); return v === null ? null : Math.round(v * 60); };

const organizationOf = (d: FormData) => ({
  name: str(d, "name"),
  timezone: str(d, "timezone"),
  settings: {
    workweekStartDay: num(d, "workweekStartDay"),
    weeklyOvertimeAfterMinutes: hoursToMin(d, "weeklyOvertimeAfterHours"),
    dailyOvertimeAfterMinutes: d.get("dailyOvertime") ? hoursToMin(d, "dailyOvertimeAfterHours") : null,
    dailyDoubleTimeAfterMinutes: d.get("dailyOvertime") && str(d, "dailyDoubleTimeAfterHours").trim() ? hoursToMin(d, "dailyDoubleTimeAfterHours") : null,
    roundingMinutes: num(d, "roundingMinutes"),
    longShiftMinutes: hoursToMin(d, "longShiftHours"),
    alertAfterMinutes: hoursToMin(d, "alertAfterHours"),
    autoClockOutMinutes: hoursToMin(d, "autoClockOutHours"),
    photoRetentionDays: num(d, "photoRetentionDays"),
    screensaver: d.get("screensaver") === "on",
    screensaverAfterSeconds: num(d, "screensaverAfterSeconds"),
  },
});

// The Settings page's one form: rows named location.<id> and type.<id>.<field> ("new" for the empty row to add one, skipped if left
// blank), then the organization's own fields. Each part's ".was" is how the page showed it (see admin.saveSettingsPage).
const rowKeys = (d: FormData, prefix: string) => [...new Set([...d.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length).split(".")[0]))];
const shownAs = (d: FormData, k: string) => { try { const v = JSON.parse(str(d, k) || "null"); return v && typeof v === "object" ? v : null; } catch { return null; } };
const rowId = (key: string) => { if (key === "new") return null; if (key.length > 100) throw new admin.Invalid("Reload the page and try again."); return key; };

export async function saveSettingsAction(_: FormState, d: FormData) {
  return run(async (a) => {
    await admin.saveSettingsPage(getDb(), a, {
      locations: rowKeys(d, "location.").map((k) => ({ id: rowId(k), name: str(d, `location.${k}`), was: d.has(`location.${k}.was`) ? str(d, `location.${k}.was`) : null }))
        .filter((c) => c.id || c.name.trim()),
      types: rowKeys(d, "type.").map((k) => ({ id: rowId(k), input: workerTypeOf(d, `type.${k}.`), applyLimit: d.get(`type.${k}.apply`) === "on", was: shownAs(d, `type.${k}.was`) }))
        .filter((t) => t.id || t.input.name.trim()),
      organization: { ...organizationOf(d), was: shownAs(d, "organization.was") },
    });
    return { message: "Settings saved." };
  });
}

// The access form's fields: a level per section ("access.now" = 0 to 3), and the worker types (all, or the ticked ones).
const accessOf = (d: FormData): admin.AccessInput => ({
  access: Object.fromEntries(Object.keys(SECTIONS).map((s) => [s, Number(str(d, `access.${s}`) || 0)])),
  workerTypes: d.get("allTypes") === "on" ? null : d.getAll("type").map(String),
});

export async function addUserAction(_: FormState, d: FormData) {
  return run(async (a) => {
    await admin.addUser(getDb(), a, { name: str(d, "name"), email: str(d, "email"), password: str(d, "password") || undefined, ...accessOf(d) });
    return { message: `${str(d, "name").trim()} can now sign in.` };
  });
}
export async function setAccessAction(_: FormState, d: FormData) {
  return run(async (a) => { await admin.setAccess(getDb(), a, idOf(d), accessOf(d)); return { message: "Access saved." }; });
}

// The shared admin account: who is at the keyboard, for the audit log. Kept until the browser closes.
export async function setWhoAction(_: FormState, d: FormData): Promise<FormState> {
  const name = str(d, "who").trim().replace(/\s+/g, " ").slice(0, 60);
  if (name.length < 2) return { error: "Enter your name." };
  (await cookies()).set(WHO_COOKIE, name, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" });
  refresh();
  return { ok: true };
}
export async function updateUserEmailAction(_: FormState, d: FormData) {
  return run(async (a) => { await admin.updateUserEmail(getDb(), a, idOf(d), str(d, "email")); return {}; });
}
export async function setUserActiveAction(_: FormState, d: FormData) {
  return run(async (a) => { await admin.setUserActive(getDb(), a, idOf(d), str(d, "active") === "1"); return {}; });
}

const passwordForm = z.object({ current: z.string().max(200), next: z.string().max(200), repeat: z.string().max(200) });

export async function changePasswordAction(_: FormState, d: FormData): Promise<FormState> {
  const f = passwordForm.safeParse(Object.fromEntries(d));
  if (!f.success) return { error: "Fill in all three fields." };
  if (f.data.next !== f.data.repeat) return { error: "The new password and its repeat don't match." };
  const keepToken = (await cookies()).get(SESSION_COOKIE)?.value;
  return run(async (a) => {
    await admin.changePassword(getDb(), a, { current: f.data.current, next: f.data.next, keepToken });
    return { message: "Password changed. Any other computer signed in as you was signed out." };
  });
}

// ---------- Correction requests ----------

export async function resolveRequestAction(_: FormState, d: FormData) {
  return run(async (a) => {
    await resolveRequest(getDb(), a, idOf(d), str(d, "outcome") === "dismissed" ? "dismissed" : "resolved", str(d, "note"));
    return {};
  });
}
