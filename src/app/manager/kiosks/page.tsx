import { Suspense } from "react";
import { getDb } from "@/server/db/client.ts";
import { getProperty, levelOf } from "@/server/access.ts";
import { listKiosks } from "@/server/admin.ts";
import { requireUser } from "@/server/session.ts";
import { dateTime } from "@/lib/format.ts";
import { AddKiosk, KioskActions } from "./forms.tsx";
import { NoAccess } from "../no-access.tsx";

export default function KiosksPage() {
  return (
    <main className="w-full px-10 py-8">
      <h1 className="text-3xl font-bold">Kiosks</h1>
      <p className="mt-2 text-ink-2">
        Only iPads registered here can take punches. To set one up, add it below, open the kiosk page on the iPad, and type the setup code.
      </p>
      <Suspense fallback={null}><Kiosks /></Suspense>
    </main>
  );
}

async function Kiosks() {
  const { actor } = await requireUser();
  if (!levelOf(actor, "kiosks")) return <NoAccess section="kiosks" />;
  const db = getDb();
  const { timezone } = await getProperty(db, actor.propertyId);
  const kiosks = await listKiosks(db, actor);
  return (
    <>
      <AddKiosk />
      <ul className="mt-6 divide-y divide-line glass rounded-2xl">
        {kiosks.map((k) => (
          <li key={k.id} className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
            <div>
              <p className="font-semibold">{k.name}</p>
              <p className="text-sm text-ink-2">
                {k.revokedAt ? `Removed ${dateTime(k.revokedAt, timezone)}`
                  : k.waitingForSetup ? "Waiting for its setup code"
                  : k.lastSeenAt ? `Last used ${dateTime(k.lastSeenAt, timezone)}` : "Not used yet"}
              </p>
            </div>
            {!k.revokedAt && <KioskActions id={k.id} name={k.name} />}
          </li>
        ))}
        {kiosks.length === 0 && <li className="px-5 py-4 text-ink-2">No kiosks yet.</li>}
      </ul>
    </>
  );
}
