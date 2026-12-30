import Form from "next/form";
import { Suspense } from "react";
import { listLocations, listWorkerTypes } from "@/server/admin.ts";
import { LocationSelect, secondary } from "../ui.tsx";
import { KeepType, TypeHeading, TypeTabs } from "../type-tabs.tsx";
import { getDb } from "@/server/db/client.ts";
import { fromUrl, getProperty, inFilter, levelOf } from "@/server/access.ts";
import { whosWorking } from "@/server/timesheets.ts";
import { requireUser } from "@/server/session.ts";
import { clock, dateTime, groupByType, hm, query } from "@/lib/format.ts";
import { listAlerts } from "@/server/jobs.ts";
import { Refresh } from "./refresh.tsx";
import { NoAccess } from "../no-access.tsx";

export default function NowPage({ searchParams }: PageProps<"/manager/now">) {
  return (
    <main className="w-full px-10 py-8">
      <h1 className="text-3xl font-bold">Who&apos;s working now</h1>
      <Suspense fallback={<p className="mt-6 text-ink-2">Loading…</p>}><Now searchParams={searchParams} /></Suspense>
      <Suspense fallback={null}><Alerts /></Suspense>
      <Refresh seconds={60} />
    </main>
  );
}

const SMS_NOTE: Record<string, string> = {
  sent: "Texted to them.", not_set_up: "Not texted: texting isn't set up.",
  no_phone: "Not texted: no phone number on file.", failed: "Text failed",
};
const SERIOUS = ["tamper", "backup_failed", "backup_missing"];

// What the background jobs noticed in the last week: long shifts, automatic clock-outs, reminders, backup problems.
async function Alerts() {
  const { actor } = await requireUser();
  if (!levelOf(actor, "now")) return <NoAccess section="now" />;
  const db = getDb();
  const { timezone } = await getProperty(db, actor.propertyId);
  const list = await listAlerts(db, actor);
  return (
    <section className="mt-10">
      <h2 className="text-lg font-bold">Alerts from the last 7 days</h2>
      {list.length === 0 ? <p className="mt-3 text-ink-2">None.</p> : (
        <ul className="mt-3 divide-y divide-line glass rounded-2xl text-[15px]" data-testid="alerts">
          {list.map((a) => (
            <li key={a.id} className="px-5 py-3">
              <p className={SERIOUS.includes(a.kind) ? "font-semibold text-alarm" : ""}>{a.message}</p>
              <p className="text-sm text-ink-2">
                {dateTime(a.createdAt, timezone)}
                {a.sms !== "not_needed" && `. ${SMS_NOTE[a.sms] ?? a.sms}${a.smsError ? `: ${a.smsError}` : ""}`}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

async function Now({ searchParams }: Pick<PageProps<"/manager/now">, "searchParams">) {
  const { actor } = await requireUser();
  if (!levelOf(actor, "now")) return <NoAccess section="now" />;
  const db = getDb(), q = await searchParams;
  const { timezone } = await getProperty(db, actor.propertyId);
  const locations = await listLocations(db, actor), location = fromUrl(q.location, locations);
  const types = await listWorkerTypes(db, actor), type = fromUrl(q.type, types);
  const everyone = await whosWorking(db, actor, location), people = everyone.filter((p) => inFilter(type, p.workerTypeId));
  const filter = locations.length > 0 && (
    <Form action="/manager/now" className="mt-4 flex items-end gap-3" aria-label="Filters">
      <LocationSelect locations={locations} value={location} /><KeepType value={type} /><button className={secondary}>Show</button>
    </Form>
  );
  const working = people.filter((p) => !p.onBreak), onBreak = people.filter((p) => p.onBreak);

  const Row = ({ p }: { p: (typeof people)[number] }) => (
    <li className="flex items-center gap-4 px-5 py-3">
      {p.photo
        // Plain <img>: photos need the manager's sign-in, which Next's image optimizer can't pass along.
        // eslint-disable-next-line @next/next/no-img-element
        ? <a href={`/api/photos/${p.photo}`} target="_blank"><img src={`/api/photos/${p.photo}`} alt={`${p.name} at clock-in`} className="size-12 rounded-xl object-cover" /></a>
        : <span className="flex size-12 items-center justify-center rounded-lg bg-paper text-xs text-ink-2">No photo</span>}
      <span className="grow">
        <span className="font-semibold">{p.name}</span> <span className="text-ink-2">{p.job}</span>
        <span className="block text-[15px] text-ink-2">
          In since {clock(p.since, timezone)} ({hm(p.minutesIn)}){p.offline ? ", clocked in while the kiosk was offline" : ""}{p.online ? ", online shift" : ""}
        </span>
      </span>
      {p.breakSince && <span className="text-right font-semibold text-flag">On break since {clock(p.breakSince, timezone)}<br /><span className="font-normal">{hm(p.minutesOnBreak!)}</span></span>}
    </li>
  );

  const grouped = (list: typeof people) => groupByType(list, types.length > 1 && type.length !== 1).map((g) => (
    <div key={g.type}>
      {g.type && <TypeHeading type={g.type} count={g.rows.length} />}
      <ul className="mt-3 divide-y divide-line glass rounded-2xl">{g.rows.map((p) => <Row key={p.id} p={p} />)}</ul>
    </div>
  ));

  return (
    <>
      <TypeTabs types={types} value={type} href={(id) => `/manager/now?${query({ location, type: id })}`} count={(id) => everyone.filter((p) => !id || p.workerTypeId === id).length} />
      {filter}
      <p className="mt-2 text-ink-2" data-testid="now-summary">
        {people.length === 0 ? "Nobody is clocked in." : `${working.length} working${onBreak.length ? `, ${onBreak.length} on a break` : ""}. Updates every minute.`}
      </p>
      {working.length > 0 && (
        <section className="mt-6">
          <h2 className="text-lg font-bold">Working ({working.length})</h2>
          {grouped(working)}
        </section>
      )}
      {onBreak.length > 0 && (
        <section className="mt-6">
          <h2 className="text-lg font-bold">On a break ({onBreak.length})</h2>
          {grouped(onBreak)}
        </section>
      )}
    </>
  );
}
