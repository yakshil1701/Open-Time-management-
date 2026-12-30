// "Sign in with Google" (OpenID Connect, authorization code + PKCE). Google only tells us a verified email;
// who may sign in, and as what, is decided by our own database (emailLogin in auth.ts).
import { createHash } from "node:crypto";
import { z } from "zod";
import { newToken } from "./secrets.ts";

export const FLOW_COOKIE = "timeclock_google";
export const FLOW_PATH = "/api/auth/google";
export const FLOW_SECONDS = 600;

export function googleConfig() {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret } = process.env;
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

// Until a Google key is set up, developers sign in by typing an email (/login/test). Never in a production build.
export const testSignInAllowed = () => process.env.NODE_ENV !== "production" && !googleConfig();

// Where Google sends people back. Must match an address registered in the Google Cloud console exactly.
export function callbackUrl(host: string | null) {
  const base = process.env.APP_URL?.replace(/\/+$/, "") || (process.env.NODE_ENV !== "production" && host ? `http://${host}` : "");
  if (!base) throw new Error("APP_URL is not set.");
  return `${base}${FLOW_PATH}/callback`;
}

// The three secrets go in a short-lived cookie, so only the browser that started can finish.
export function startGoogle(clientId: string, redirectUri: string) {
  const flow = { state: newToken(), nonce: newToken(), verifier: newToken() };
  const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, response_type: "code", scope: "openid email",
    state: flow.state, nonce: flow.nonce, prompt: "select_account", // shared computers: always ask which account
    code_challenge: createHash("sha256").update(flow.verifier).digest("base64url"), code_challenge_method: "S256",
  })}`;
  return { url, flow };
}

const claims = z.object({
  iss: z.enum(["https://accounts.google.com", "accounts.google.com"]),
  aud: z.string(), exp: z.number(), nonce: z.string(),
  email: z.email(), email_verified: z.literal(true), hd: z.string().optional(),
});

// Returns the verified email. The token comes straight from Google over HTTPS, so its signature needn't be checked
// again (OpenID Connect Core 3.1.3.7); everything it says still is.
export async function finishGoogle(
  config: { clientId: string; clientSecret: string },
  input: { code: string; redirectUri: string; nonce: string; verifier: string },
  fetcher: typeof fetch = fetch, now = Date.now(),
) {
  const res = await fetcher("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, code: input.code,
      code_verifier: input.verifier, redirect_uri: input.redirectUri, grant_type: "authorization_code" }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Google refused the sign-in (${res.status})`);
  const { id_token } = z.object({ id_token: z.string() }).parse(await res.json());
  const c = claims.parse(JSON.parse(Buffer.from(id_token.split(".")[1] ?? "", "base64url").toString("utf8")));
  if (c.aud !== config.clientId) throw new Error("This sign-in was made for another app");
  if (c.nonce !== input.nonce) throw new Error("This sign-in doesn't belong to this browser");
  if (c.exp * 1000 < now) throw new Error("This sign-in has expired");
  // Google runs the mailbox only for Gmail and its own business and school accounts ("hd"). For any other address the
  // Google account may outlive the owner's right to the mailbox, so it isn't proof of who they are.
  if (!c.email.toLowerCase().endsWith("@gmail.com") && !c.hd) throw new Error("Not a Gmail or Google Workspace account");
  return c.email.toLowerCase();
}
