import { Suspense } from "react";
import { getDb } from "@/server/db/client.ts";
import { getProperty, levelOf } from "@/server/access.ts";
import { listLocations, listWorkerTypes, onUsualLimit, typeFields } from "@/server/admin.ts";
import { requireUser } from "@/server/session.ts";
import { SettingsForm } from "./forms.tsx";
import { NoAccess } from "../no-access.tsx";

export default function SettingsPage() {
  return (
    <main className="w-full px-10 py-8">
      <h1 className="text-3xl font-bold">Settings</h1>
      <Suspense fallback={null}><Settings /></Suspense>
    </main>
  );
}

async function Settings() {
  const { actor } = await requireUser();
  const level = levelOf(actor, "settings");
  if (!level) return <NoAccess section="settings" />;
  const db = getDb();
  const p = await getProperty(db, actor.propertyId);
  const locations = await listLocations(db, actor), types = await listWorkerTypes(db, actor);
  return (
    <>
      <p className="mt-2 text-ink-2">These rules decide how punches become hours. Every change is logged.</p>
      <SettingsForm name={p.name} timezone={p.timezone} s={p.settings} locations={locations} level={level} following={await onUsualLimit(db, actor)}
        types={types.map((t) => ({ ...t, was: JSON.stringify(typeFields(t)) }))} was={JSON.stringify({ name: p.name, timezone: p.timezone, settings: p.settings })} />
    </>
  );
}
