import { getDb } from "@/server/db/client.ts";
import { getProperty, kioskTypes } from "@/server/kiosk.ts";
import { currentDevice } from "../device.ts";

export async function GET() {
  const device = await currentDevice();
  if (!device) return Response.json({ registered: false });
  const p = await getProperty(getDb(), device.propertyId);
  return Response.json({ registered: true, deviceName: device.name, propertyName: p.name, timezone: p.timezone,
    screensaverSeconds: p.settings.screensaver ? p.settings.screensaverAfterSeconds : 0, types: await kioskTypes(getDb(), device.propertyId) });
}
