"use server";
import { refresh } from "next/cache";
import { getDb } from "@/server/db/client.ts";
import { portalInput, portalPunch } from "@/server/kiosk.ts";
import { createRequest } from "@/server/requests.ts";
import { Invalid } from "@/server/admin.ts";
import { requirePerson } from "@/server/session.ts";

// Clock in or out of an online shift. Every rule is checked again on the server (portalPunch): who, which shift, when.
export async function portalPunchAction(input: unknown) {
  const { actor } = await requirePerson();
  const parsed = portalInput.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: "bad_request" as const };
  const r = await portalPunch(getDb(), actor, parsed.data);
  if (r.ok) refresh();
  return r;
}

// A correction request, like the kiosk's My hours: always for the person signed in (createRequest checks the rest).
export async function requestAction(_: unknown, d: FormData) {
  const { actor } = await requirePerson();
  try {
    const id = await createRequest(getDb(), actor, { workDate: String(d.get("workDate") ?? ""), kind: String(d.get("kind") ?? ""), note: String(d.get("note") ?? "") }, null);
    refresh();
    return { ok: true as const, id };
  } catch (e) {
    if (e instanceof Invalid) return { ok: false as const, error: e.message };
    throw e;
  }
}
