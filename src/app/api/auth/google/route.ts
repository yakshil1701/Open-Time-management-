// The "Sign in with Google" button: remember this browser, then go to Google.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { callbackUrl, FLOW_COOKIE, FLOW_PATH, FLOW_SECONDS, googleConfig, startGoogle, testSignInAllowed } from "@/server/google.ts";

export async function GET(req: Request) {
  await connection(); // per request: the Google settings are read at run time, never baked in at build time
  const config = googleConfig();
  if (!config) redirect(testSignInAllowed() ? "/login/test" : "/login?error=setup");
  const { url, flow } = startGoogle(config.clientId, callbackUrl(req.headers.get("host")));
  (await cookies()).set(FLOW_COOKIE, JSON.stringify(flow), {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: FLOW_SECONDS, path: FLOW_PATH,
  });
  redirect(url);
}
