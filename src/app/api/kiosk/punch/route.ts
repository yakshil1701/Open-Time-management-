import { getDb } from "@/server/db/client.ts";
import { kioskPunch, punchInput } from "@/server/kiosk.ts";
import { currentDevice, readJson, unregistered } from "../device.ts";

const STATUS = { expired: 401, not_allowed: 409, pick_role: 400, rejected: 200 } as const;

export async function POST(req: Request) {
  const device = await currentDevice();
  if (!device) return unregistered();
  const parsed = punchInput.safeParse(await readJson(req));
  if (!parsed.success) return Response.json({ error: "bad_request" }, { status: 400 });
  const r = await kioskPunch(getDb(), device, parsed.data);
  return Response.json(r, { status: r.ok ? 200 : STATUS[r.error] });
}
