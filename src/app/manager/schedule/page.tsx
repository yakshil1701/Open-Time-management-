import Link from "next/link";
import Form from "next/form";
import { Suspense } from "react";
import { getDb } from "@/server/db/client.ts";
import { listLocations, listEmployeesAdmin, listWorkerTypes } from "@/server/admin.ts";
import { scheduleView } from "@/server/schedule.ts";
import { requireUser } from "@/server/session.ts";
import { query, rangeLabel } from "@/lib/format.ts";
import { LocationSelect, CheckFilter, Field, field, secondary } from "../ui.tsx";
import { KeepType, TypeTabs } from "../type-tabs.tsx";
import { CopyWeek, JobLegend, MonthGrid, PrintButton, WeekGrid } from "./grid.tsx";
import { fromUrl, inFilter, levelOf } from "@/server/access.ts";
import { NoAccess } from "../no-access.tsx";

export default function SchedulePage({ searchParams }: PageProps<"/manager/schedule">) {
  return (
    <main className="schedule-page px-10 py-8 print:p-0">
      <Suspense fallback={<p className="text-ink-2">Loading the schedule…</p>}><Schedule searchParams={searchParams} /></Suspense>
    </main>
  );
}

async function Schedule({ searchParams }: Pick<PageProps<"/manager/schedule">, "searchParams">) {
  const { actor } = await requireUser();
  if (!levelOf(actor, "schedule")) return <NoAccess section="schedule" />;
  const q = await searchParams, db = getDb();
  const by = q.view === "month" ? "month" : "week";
  const types = (await listWorkerTypes(db, actor)).filter((t) => !t.external), type = fromUrl(q.type, types);
  const anyType = (await listEmployeesAdmin(db, actor)).filter((e) => !e.external), everyone = anyType.filter((e) => inFilter(type, e.workerTypeId)), personId = fromUrl(q.person, everyone);
  const location = fromUrl(q.location, await listLocations(db, actor));
  const s = await scheduleView(db, actor, { by, date: typeof q.date === "string" ? q.date : "", locationId: location, personId, workerTypeId: type });
  const people = everyone.filter((e) => e.active || personId.includes(e.id)); // anyone can work at any location
  const href = (date?: string) => `/manager/schedule?${query({ view: by, date, location, type, person: personId })}`;
  const step = "rounded-full border border-line bg-white/80 px-5 py-2 font-semibold hover:bg-white";
  const over = s.people.filter((x) => x.over);
  return (
    <>
      <h1 className="text-3xl font-bold">Schedule</h1>
      <p className="mt-2 text-ink-2 print:hidden">People see a shift on their page as soon as you save it.</p>
      <TypeTabs types={types} value={type} href={(id) => `/manager/schedule?${query({ view: by, date: s.start, location, type: id })}`}
        count={(id) => anyType.filter((e) => e.active && inFilter(location, e.locationId) && (!id || e.workerTypeId === id)).length} />
      <Form action="/manager/schedule" className="mt-4 flex flex-wrap items-end gap-4 print:hidden" aria-label="Filters">
        <Field label="Show">
          <select name="view" defaultValue={by} className={field}><option value="week">Week</option><option value="month">Month</option></select>
        </Field>
        <input type="hidden" name="date" value={s.start} />
        <LocationSelect locations={s.locations} value={location} />
        <KeepType value={type} />
        <CheckFilter key={personId.join()} label="Person" name="person" all="Everyone" value={personId}
          options={people.map((e) => ({ id: e.id, name: `${e.lastName}, ${e.firstName}`, workerType: e.workerType }))} />
        <button className={secondary}>Show</button>
      </Form>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <h2 className="mr-auto text-xl font-bold" data-testid="week">
          {rangeLabel(by, s)}
        </h2>
        <nav aria-label={by === "week" ? "Weeks" : "Months"} className="flex gap-2 print:hidden">
          <Link href={href(s.previous)} className={step}>Previous {by}</Link>
          <Link href={href()} className={step}>This {by}</Link>
          <Link href={href(s.next)} className={step}>Next {by}</Link>
        </nav>
      </div>
      {over.length > 0 && (
        <p className="mt-4 rounded-2xl bg-flag-bg px-4 py-3 text-flag" data-testid="over-limit">
          <span className="font-semibold">Over the weekly limit:</span> {over.map((x) => `${x.name} (${+(x.minutes / 60).toFixed(2)}h of ${x.limit / 60}h)`).join(", ")}
        </p>
      )}
      {s.choices.length === 0 && (
        <p className="mt-4 rounded-2xl bg-pen/10 px-4 py-3 text-pen print:hidden">No people here yet, so there are no shifts to plan. Add them on <Link href="/manager/employees" className="underline">People</Link>.</p>
      )}
      <JobLegend view={s} />
      {by === "week" ? <WeekGrid key={href(s.start)} view={s} grouped={types.length > 1 && type.length !== 1 && personId.length !== 1} /> : <MonthGrid key={href(s.start)} view={s} />}
      <div className="mt-6 flex flex-wrap items-center gap-3 print:hidden">
        {by === "week" && !personId.length && <CopyWeek key={href(s.start)} week={s.start} location={location} />}
        <PrintButton />
      </div>
    </>
  );
}
