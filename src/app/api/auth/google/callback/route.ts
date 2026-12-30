// Google sends the browser back here with a one-time code.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { z } from "zod";
import { getDb } from "@/server/db/client.ts";
import { emailLogin } from "@/server/auth.ts";
import { callbackUrl, finishGoogle, FLOW_COOKIE, FLOW_PATH, googleConfig } from "@/server/google.ts";
import { setSessionCookie } from "@/server/session.ts";

const flowSchema = z.object({ state: z.string(), nonce: z.string(), verifier: z.string() });

export async function GET(req: Request) {
  await connection(); // per request: the Google settings are read at run time, never baked in at build time
  const config = googleConfig();
  if (!config) redirect("/login?error=setup");
  const jar = await cookies();
  const saved = jar.get(FLOW_COOKIE)?.value;
  jar.delete({ name: FLOW_COOKIE, path: FLOW_PATH }); // one use
  const q = new URL(req.url).searchParams;

  let email: string;
  try {
    const flow = flowSchema.parse(JSON.parse(saved ?? "null"));
    if (!q.get("code") || q.get("state") !== flow.state) throw new Error("Sign-in was cancelled or started in another browser");
    email = await finishGoogle(config, { code: q.get("code")!, redirectUri: callbackUrl(req.headers.get("host")), nonce: flow.nonce, verifier: flow.verifier });
  } catch (e) {
    console.error("Google sign-in failed:", e instanceof z.ZodError ? "unexpected answer" : (e as Error).message); // no email or token in the log
    redirect("/login?error=google");
  }
  const login = await emailLogin(getDb(), email);
  if (!login) redirect("/login?error=unknown");
  await setSessionCookie(login.token);
  redirect(login.kind === "staff" ? "/manager/timesheets" : "/portal");
}
