"use server";
import { refresh } from "next/cache";
import { z } from "zod";
import { getDb } from "@/server/db/client.ts";
import { addPunch, correctPunch, getProperty } from "@/server/access.ts";
import { requireUser } from "@/server/session.ts";
import { PUNCH_TYPES } from "@/server/db/schema.ts";
import { plusDays } from "@/lib/hours.ts";
import { localToUtc } from "@/lib/time.ts";
import { clockZone } from "@/lib/format.ts";
import { fail } from "./errors.ts";

export type FormState = { ok?: boolean; error?: string; choose?: { label: string; value: number }[] } | null;

const reason = z.string().trim().min(1, "Give a reason for the change.").max(500);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date.");
const time = z.string().regex(/^\d{1,2}:\d{2}$/, "Pick a time.");
const which = z.coerce.number().int().min(0).max(1).optional();


// Typed local time -> instant. Asks which one on the repeated hour; refuses the skipped hour.
function instant(d: string, t: string, pick: number | undefined, tz: string): { at: number } | FormState {
  const r = localToUtc(d, t, tz);
  if (r.ok) return { at: r.at };
  if (r.error === "ambiguous") return pick === undefined
    ? { error: "Clocks went back that night, so this time happened twice. Which one?", choose: r.options.map((o, i) => ({ label: clockZone(o, tz), value: i })) }
    : { at: r.options[pick] };
  return { error: r.error === "gap" ? "Clocks went forward that night, so this time didn't happen. Pick another." : "That date or time isn't valid." };
}

const fixForm = z.object({ punchId: z.string().min(1), mode: z.enum(["time", "remove"]), date: date.optional(), time: time.optional(), which, reason });

export async function correctAction(_: FormState, data: FormData): Promise<FormState> {
  const { actor } = await requireUser();
  const p = fixForm.safeParse(Object.fromEntries(data));
  if (!p.success) return { error: p.error.issues[0].message };
  const db = getDb();
  try {
    if (p.data.mode === "remove") await correctPunch(db, actor, { punchId: p.data.punchId, voided: true, reason: p.data.reason });
    else {
      if (!p.data.date || !p.data.time) return { error: "Pick a date and time." };
      const r = instant(p.data.date, p.data.time, p.data.which, (await getProperty(db, actor.propertyId)).timezone);
      if (!r || !("at" in r)) return r;
      await correctPunch(db, actor, { punchId: p.data.punchId, at: r.at, reason: p.data.reason });
    }
  } catch (e) { return fail(e); }
  refresh();
  return { ok: true };
}

// near and joins: the time and id of the punch it goes with, when added from inside a shift.
const addForm = z.object({ near: z.coerce.number().int().optional(), joins: z.string().optional(), employeeId: z.string().min(1), type: z.enum(PUNCH_TYPES), roleId: z.string().optional(), date, time, which, reason });

export async function addAction(_: FormState, data: FormData): Promise<FormState> {
  const { actor } = await requireUser();
  const p = addForm.safeParse(Object.fromEntries(data));
  if (!p.success) return { error: p.error.issues[0].message };
  const db = getDb();
  try {
    const { near, type } = p.data, tz = (await getProperty(db, actor.propertyId)).timezone;
    const on = (d: string) => instant(d, p.data.time, p.data.which, tz);
    let r = on(p.data.date);
    // An overnight shift: a clock-out before its clock-in is the next day's, a clock-in after its clock-out the day before's.
    if (near && r && "at" in r && (type === "out" ? r.at <= near : r.at >= near)) r = on(plusDays(p.data.date, type === "out" ? 1 : -1));
    if (!r || !("at" in r)) return r;
    await addPunch(db, actor, { employeeId: p.data.employeeId, type: p.data.type, at: r.at, roleId: p.data.roleId || null, joins: p.data.joins, reason: p.data.reason });
  } catch (e) { return fail(e); }
  refresh();
  return { ok: true };
}

