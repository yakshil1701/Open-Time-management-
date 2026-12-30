import Link from "next/link";
import { Suspense } from "react";
import { getDb } from "@/server/db/client.ts";
import Form from "next/form";
import { listLocations, listEmployeesAdmin, listWorkerTypes } from "@/server/admin.ts";
import { LocationSelect, secondary } from "../ui.tsx";
import { KeepType, TypeTabs } from "../type-tabs.tsx";
import { requireUser } from "@/server/session.ts";
import { fromUrl, inFilter, levelOf } from "@/server/access.ts";
import { groupByType, query } from "@/lib/format.ts";
import { NoAccess } from "../no-access.tsx";

export default function EmployeesPage({ searchParams }: PageProps<"/manager/employees">) {
  return (
    <main className="w-full px-10 py-8">
      <Suspense fallback={<p className="mt-8 text-ink-2">Loading…</p>}><List searchParams={searchParams} /></Suspense>
    </main>
  );
}

async function List({ searchParams }: Pick<PageProps<"/manager/employees">, "searchParams">) {
  const { actor } = await requireUser();
  if (!levelOf(actor, "people")) return <NoAccess section="people" />;
  const q = await searchParams, showAll = q.all === "1", db = getDb();
  const locations = await listLocations(db, actor), location = fromUrl(q.location, locations);
  const types = await listWorkerTypes(db, actor), type = fromUrl(q.type, types);
  const idLabel = (type.length === 1 ? types.find((t) => t.id === type[0]) : types.length === 1 ? types[0] : null)?.idLabel ?? "ID";
  const everyone = await listEmployeesAdmin(db, actor, location), all = everyone.filter((e) => inFilter(type, e.workerTypeId));
  const people = showAll ? all : all.filter((e) => e.active);
  const groups = groupByType(people, types.length > 1 && type.length !== 1);
  const inactive = all.length - all.filter((e) => e.active).length;

  const header = (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <h1 className="text-3xl font-bold">People</h1>
      <div className="flex gap-2">
        <Link href="/manager/employees/import" className="rounded-full border border-line bg-white/80 px-5 py-2 font-semibold hover:bg-white">Import from Excel or CSV</Link>
        <Link href="/manager/employees/new" className="rounded-full bg-pine px-5 py-2 font-semibold text-white shadow-sm hover:bg-pine/90">Add person</Link>
      </div>
    </div>
  );
  if (all.length === 0 && !location.length && !type.length) return (
    <>
      {header}
      <p className="mt-8 glass rounded-2xl px-5 py-4 text-ink-2">
        No people yet. Add your locations (in Settings) and jobs first, then add people one by one or import a CSV.
      </p>
    </>
  );
  const cell = "border-b border-line px-4 py-2.5";
  const here = (more: Record<string, string | null>) => `/manager/employees?${query({ location, type, ...more })}`;
  return (
    <>
      {header}
      <TypeTabs types={types} value={type} href={(id) => here({ type: id, all: showAll ? "1" : null })}
        count={(id) => everyone.filter((e) => (showAll || e.active) && (!id || e.workerTypeId === id)).length} />
      {locations.length > 0 && (
        <Form action="/manager/employees" className="mt-6 flex items-end gap-3" aria-label="Filters">
          <LocationSelect locations={locations} value={location} />
          <KeepType value={type} />
          {showAll && <input type="hidden" name="all" value="1" />}
          <button className={secondary}>Show</button>
        </Form>
      )}
      <table className="mt-6 w-full border-separate border-spacing-0 overflow-hidden glass rounded-2xl text-left">
        <thead className="text-sm text-ink-2">
          <tr>{["Name", "Location", idLabel, "Google email", "Jobs and pay", "Weekly limit"].map((h) => <th key={h} className={`${cell} py-2 font-semibold`}>{h}</th>)}</tr>
        </thead>
        {groups.map((g) => <tbody key={g.type}>
          {g.type && <tr><th scope="rowgroup" colSpan={6} className={`${cell} bg-pine/5`}>{g.type} <span className="font-normal text-ink-2">({g.rows.length})</span></th></tr>}
          {g.rows.map((e) => (
            <tr key={e.id} className="hover:bg-pine/5">
              <td className={`${cell} font-semibold`}><Link href={`/manager/employees/${e.id}`} className="hover:underline">{e.lastName}, {e.firstName}</Link></td>
              <td className={cell}>{e.location}</td>
              <td className={`${cell} tabular-nums`}>{e.payrollId}</td>
              <td className={`${cell} text-[15px]`}>{e.email ?? <span className="text-flag">{e.active ? "None: no portal access" : ""}</span>}</td>
              <td className={`${cell} text-[15px]`}>{e.jobs.map((j) => `${j.name} $${(j.rateCents / 100).toFixed(2)}`).join(", ")}</td>
              <td className={cell}>{e.active ? `${e.weeklyLimitMinutes / 60}h` : <span className="text-ink-2">Past person</span>}</td>
            </tr>
          ))}
        </tbody>)}
      </table>
      {inactive > 0 && (
        <Link href={showAll ? here({}) : here({ all: "1" })} className="mt-3 inline-block text-sm text-pine underline underline-offset-2">
          {showAll ? "Hide past people" : `Show past people (${inactive})`}
        </Link>
      )}
    </>
  );
}
