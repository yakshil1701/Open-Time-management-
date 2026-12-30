"use server";
import { refresh } from "next/cache";
import { z } from "zod";
import { getDb } from "@/server/db/client.ts";
import { requireUser } from "@/server/session.ts";
import { copyWeek, deleteShift, saveShift, type REPEAT } from "@/server/schedule.ts";
import { fail } from "../errors.ts";
import type { FormState } from "../ui.tsx";

const str = (d: FormData, k: string) => String(d.get(k) ?? "");
// saveShift checks the shift itself with zod; these two only carry an id, or a week and its locations.
const idInput = z.object({ id: z.string().min(1).max(100) });
const weekInput = z.object({ week: z.iso.date(), location: z.array(z.string().min(1).max(100)).max(500) }); // no location: all

export async function saveShiftAction(d: FormData): Promise<FormState> {
  const { actor } = await requireUser();
  try {
    // Several people for a new shift: one employeeId per ticked box.
    await saveShift(getDb(), actor, { id: str(d, "id"), employeeId: d.getAll("employeeId").map(String), roleId: str(d, "roleId"), locationId: str(d, "locationId"), date: str(d, "date"),
      start: str(d, "start"), end: str(d, "end"), note: str(d, "note"), repeat: (str(d, "repeat") || "none") as (typeof REPEAT)[number], until: str(d, "until"),
      online: d.get("online") === "on", // saveShift checks them all
      roles: Object.fromEntries([...d.keys()].filter((k) => k.startsWith("roleId.")).map((k) => [k.slice(7), str(d, k)])) }); // several people: a job each
  } catch (e) { return fail(e); }
  refresh();
  return { ok: true };
}

export async function deleteShiftAction(d: FormData): Promise<FormState> {
  const { actor } = await requireUser();
  const p = idInput.safeParse({ id: d.get("id") });
  if (!p.success) return { error: "Reload the page and try again." };
  try { await deleteShift(getDb(), actor, p.data.id); } catch (e) { return fail(e); }
  refresh();
  return { ok: true };
}

export async function copyWeekAction(_: FormState, d: FormData): Promise<FormState> {
  const { actor } = await requireUser();
  const p = weekInput.safeParse({ week: d.get("week"), location: d.getAll("location") });
  if (!p.success) return { error: "Reload the page and try again." };
  try {
    const { copied, skipped } = await copyWeek(getDb(), actor, p.data.week, Date.now(), p.data.location);
    refresh();
    return { ok: true, message: `Copied ${copied} shift${copied === 1 ? "" : "s"} to next week.${skipped ? ` Skipped ${skipped} that would overlap or no longer fit.` : ""}` };
  } catch (e) { return fail(e); }
}
