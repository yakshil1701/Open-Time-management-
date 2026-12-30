// Texting through Twilio. Off unless TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM are set
// (kept off until the owner decides on Twilio). Without it, alerts still show on the manager screens.
export type SendSms = (to: string, body: string) => Promise<void>;

export function twilioFromEnv(env: Record<string, string | undefined> = process.env): SendSms | null {
  const sid = env.TWILIO_ACCOUNT_SID, token = env.TWILIO_AUTH_TOKEN, from = env.TWILIO_FROM;
  if (!sid || !token || !from) return null;
  return async (to, body) => {
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: "POST",
      headers: { authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ To: to, From: from, Body: body }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Twilio said ${res.status}: ${(await res.text()).slice(0, 200)}`);
  };
}

// US numbers only: "(555) 010-1234" -> "+15550101234". Anything else isn't texted.
export function usPhone(raw: string | null | undefined) {
  const d = (raw ?? "").replace(/\D/g, "");
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith("1")) return `+${d}`;
  return null;
}
