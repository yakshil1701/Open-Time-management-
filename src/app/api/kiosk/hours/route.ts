// "My hours" on the kiosk: the employee identified by the ticket from their PIN, and only them.
import { z } from "zod";
import { getDb } from "@/server/db/client.ts";
import { readTicket } from "@/server/kiosk.ts";
import { createRequest, employeeHours } from "@/server/requests.ts";
import { Invalid } from "@/server/admin.ts";
import { currentDevice, readJson, unregistered } from "../device.ts";

const body = z.object({
  ticket: z.string().max(500),
  which: z.enum(["current", "previous"]).optional(),
  request: z.object({ workDate: z.string().max(10), kind: z.string().max(20), note: z.string().max(300).optional() }).optional(),
});

export async function POST(req: Request) {
  const device = await currentDevice();
  if (!device) return unregistered();
  const parsed = body.safeParse(await readJson(req));
  if (!parsed.success) return Response.json({ error: "bad_request" }, { status: 400 });
  const employeeId = readTicket(parsed.data.ticket, device.id, Date.now());
  if (!employeeId) return Response.json({ error: "expired" }, { status: 401 });
  const me = { kind: "employee" as const, employeeId, propertyId: device.propertyId };
  const db = getDb();

  if (parsed.data.request) {
    try {
      await createRequest(db, me, parsed.data.request, device.id);
      return Response.json({ ok: true });
    } catch (e) {
      if (e instanceof Invalid) return Response.json({ error: e.message }, { status: 400 });
      throw e;
    }
  }
  return Response.json(await employeeHours(db, me, parsed.data.which ?? "current"));
}
