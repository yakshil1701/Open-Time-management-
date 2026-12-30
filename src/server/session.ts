// Request glue for signed-in people. Logic lives in auth.ts.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { getDb } from "./db/client.ts";
import { SESSION_COOKIE, SESSION_HOURS, sessionActor, personSession } from "./auth.ts";

const token = async () => (await cookies()).get(SESSION_COOKIE)?.value;
// On the shared admin account: who is at the keyboard, asked once per browser session and written to the audit log.
export const WHO_COOKIE = "timeclock_who";

export async function currentUser() {
  await connection(); // per request, never prerendered: session checks read the clock and the database
  return sessionActor(getDb(), await token(), Date.now(), (await cookies()).get(WHO_COOKIE)?.value?.slice(0, 60) || null);
}

// Manager screens: owners and managers only.
export async function requireUser() {
  const user = await currentUser();
  if (!user) redirect((await personSession(getDb(), await token())) ? "/portal" : "/login");
  return user;
}

// The worker portal: the signed-in worker, and nobody else.
export async function requirePerson() {
  await connection();
  const person = await personSession(getDb(), await token());
  if (!person) redirect((await sessionActor(getDb(), await token())) ? "/manager" : "/login");
  return person;
}

export async function setSessionCookie(value: string) {
  (await cookies()).set(SESSION_COOKIE, value, {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: SESSION_HOURS * 3600, path: "/",
  });
}
