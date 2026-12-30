import { cookies } from "next/headers";
import { z } from "zod";
import { getDb } from "@/server/db/client.ts";
import { deviceForToken, DEVICE_COOKIE } from "@/server/kiosk.ts";
import { redeemSetupCode } from "@/server/admin.ts";
import { readJson } from "../device.ts";

// "token" is normally the short setup code from the Kiosks page (exchanged here for a long-lived token).
// A full token is also accepted, which is how the demo kiosk from the seed is registered.
const body = z.object({ token: z.string().trim().min(8).max(200) });

export async function POST(req: Request) {
  const parsed = body.safeParse(await readJson(req));
  if (!parsed.success) return Response.json({ error: "bad_code" }, { status: 401 });
  const db = getDb();
  const redeemed = await redeemSetupCode(db, parsed.data.token);
  const token = redeemed?.token ?? parsed.data.token;
  const device = redeemed ? { name: redeemed.name } : await deviceForToken(db, token);
  if (!device) return Response.json({ error: "bad_code" }, { status: 401 });
  (await cookies()).set(DEVICE_COOKIE, token, {
    httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", maxAge: 5 * 365 * 24 * 3600, path: "/",
  });
  return Response.json({ ok: true, deviceName: device.name });
}
