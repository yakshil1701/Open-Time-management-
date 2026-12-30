import Link from "next/link";
import { Suspense } from "react";
import { requireUser } from "@/server/session.ts";
import { getDb } from "@/server/db/client.ts";
import { getProperty, levelOf, SECTIONS, type Section } from "@/server/access.ts";
import { openRequestCount } from "@/server/requests.ts";
import { backupStatus } from "@/server/backup.ts";
import { logoutAction } from "../login/actions.ts";
import { Nav } from "./nav.tsx";
import { Logo } from "../logo.tsx";
import { WhoForm } from "./who-form.tsx";
import { Confirm } from "./confirm.tsx";

export default function ManagerLayout({ children }: LayoutProps<"/manager">) {
  return (
    <div className="flex min-h-dvh text-ink">
      <div className="sticky top-0 h-dvh shrink-0 p-3 pr-0 print:hidden">
        <aside className="glass flex h-full w-64 flex-col overflow-y-auto rounded-3xl px-4 py-5">
          <Suspense fallback={<div className="h-12" />}><Account /></Suspense>
        </aside>
      </div>
      <div className="min-w-0 flex-1">
        <Suspense fallback={null}><BackupBanner /></Suspense>
        {children}
      </div>
      <Confirm />
    </div>
  );
}

// The daily tamper check failing, not set up, or not run for 2 days: shown on every manager page until fixed.
async function BackupBanner() {
  await requireUser();
  const last = await backupStatus(getDb());
  if (!last || (last.ok && !last.stale)) return null;
  return (
    <p className="mx-10 mt-4 rounded-2xl border border-alarm/30 bg-alarm/10 px-5 py-3 font-semibold text-alarm print:hidden" data-testid="backup-banner">
      {last.ok ? "The daily tamper check hasn't run for 2 days. Check the timeclock-jobs schedule in Cloud Scheduler (runbook, step 6)." : `The daily tamper check needs attention: ${last.detail}`}
    </p>
  );
}

async function Account() {
  const { actor, name } = await requireUser();
  const db = getDb();
  const property = await getProperty(db, actor.propertyId);
  return (
    <>
      <div className="px-1">
        <Logo className="w-full max-w-52" />
        <p className="mt-2 text-sm text-ink-2"><span className="sr-only">{property.name}: </span>Timesheet</p>
      </div>
      {actor.shared && <WhoForm name={actor.onBehalfOf ?? null} />}
      <Nav levels={Object.fromEntries(Object.keys(SECTIONS).map((s) => [s, levelOf(actor, s as Section)])) as Record<Section, number>} openRequests={await openRequestCount(db, actor)} />
      <div className="mt-auto rounded-2xl bg-white/70 p-3 text-sm">
        <div className="flex items-center gap-3">
          <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-sage/60 font-bold text-pine">{name.slice(0, 1)}</span>
          <div className="min-w-0">
            <p className="truncate font-semibold">{name}</p>
            <p className="text-ink-2">{actor.shared ? "Shared admin" : Object.keys(SECTIONS).every((s) => levelOf(actor, s as Section) === 3) ? "Full access" : "Staff"}</p>
          </div>
        </div>
        <div className="mt-3 flex gap-4">
          <Link href="/manager/account" className="text-pine underline underline-offset-2">Change password</Link>
          <form action={logoutAction} data-no-confirm data-leave><button className="text-pine underline underline-offset-2">Sign out</button></form>
        </div>
      </div>
    </>
  );
}
