import { cookies } from "next/headers";
import { getDb } from "@/server/db/client.ts";
import { deviceForToken, DEVICE_COOKIE } from "@/server/kiosk.ts";

export async function currentDevice() {
  const token = (await cookies()).get(DEVICE_COOKIE)?.value; // first: reading cookies marks the request as dynamic
  return deviceForToken(getDb(), token);
}

export const unregistered = () => Response.json({ error: "unregistered" }, { status: 401 });

export async function readJson(req: Request) {
  return req.json().catch(() => null);
}
