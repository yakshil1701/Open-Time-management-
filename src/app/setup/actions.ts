"use server";
import { redirect } from "next/navigation";
import { getDb } from "@/server/db/client.ts";
import { firstRunSetup } from "@/server/admin.ts";
import { fail } from "../manager/errors.ts";

export async function setupAction(_: { error?: string } | null, d: FormData) {
  const s = (k: string) => String(d.get(k) ?? "");
  try {
    await firstRunSetup(getDb(), { name: s("name"), timezone: s("timezone"), ownerName: s("ownerName"), email: s("email"), password: s("password") });
  } catch (e) {
    return fail(e);
  }
  redirect("/login?setup=done");
}
