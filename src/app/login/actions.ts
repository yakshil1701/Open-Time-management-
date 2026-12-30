"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/server/db/client.ts";
import { emailLogin, login, logout, SESSION_COOKIE } from "@/server/auth.ts";
import { testSignInAllowed } from "@/server/google.ts";
import { setSessionCookie } from "@/server/session.ts";
import { clock } from "@/lib/format.ts";

const form = z.object({ email: z.string().trim().max(200), password: z.string().max(200) });

export async function loginAction(_: string | null, data: FormData) {
  const parsed = form.safeParse(Object.fromEntries(data));
  if (!parsed.success) return "Enter your email and password.";
  const r = await login(getDb(), parsed.data.email, parsed.data.password);
  if (!r.ok) return r.error === "locked"
    ? `Too many wrong passwords. Try again after ${clock(r.until, Intl.DateTimeFormat().resolvedOptions().timeZone)}.`
    : "That email and password don't match.";
  await setSessionCookie(r.token);
  redirect("/manager/timesheets");
}

// The stand-in for Google while developing. The check is here too: a server action can be called without its page.
export async function testLoginAction(data: FormData) {
  if (!testSignInAllowed()) redirect("/login");
  const mail = z.email().max(200).safeParse(String(data.get("email") ?? "").trim());
  if (!mail.success) redirect("/login?error=unknown");
  const r = await emailLogin(getDb(), mail.data);
  if (!r) redirect("/login?error=unknown");
  await setSessionCookie(r.token);
  redirect(r.kind === "staff" ? "/manager/timesheets" : "/portal");
}

export async function logoutAction() {
  const jar = await cookies();
  await logout(getDb(), jar.get(SESSION_COOKIE)?.value);
  jar.delete(SESSION_COOKIE);
  redirect("/login");
}
