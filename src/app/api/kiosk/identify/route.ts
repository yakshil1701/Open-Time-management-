import { z } from "zod";
import { getDb } from "@/server/db/client.ts";
import { identify } from "@/server/kiosk.ts";
import { currentDevice, readJson, unregistered } from "../device.ts";

const body = z.object({ pin: z.string().max(6), workerTypeId: z.string().max(100).nullish() });

export async function POST(req: Request) {
  const device = await currentDevice();
  if (!device) return unregistered();
  const parsed = body.safeParse(await readJson(req));
  if (!parsed.success) return Response.json({ error: "bad_request" }, { status: 400 });
  const r = await identify(getDb(), device, parsed.data.pin, Date.now(), parsed.data.workerTypeId ?? null);
  return Response.json(r, { status: r.ok ? 200 : r.error === "locked" ? 423 : 401 });
}
