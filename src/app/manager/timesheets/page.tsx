import Link from "next/link";
import { Suspense } from "react";
import Form from "next/form";
import { getDb } from "@/server/db/client.ts";
import { fromUrl, inFilter, listEmployees, levelOf } from "@/server/access.ts";
import { listLocations, listWorkerTypes } from "@/server/admin.ts";
import { payReport, recentDownloads, statusNote, sum } from "@/server/payroll.ts";
import { requireUser } from "@/server/session.ts";
import { rangeView, type RangeView } from "@/server/timesheets.ts";
import { bucketTotal, type Shift } from "@/lib/hours.ts";
import { clock, dateTime, datesLabel, day, groupByType, hm, query } from "@/lib/format.ts";
import { LocationSelect, CheckFilter, secondary } from "../ui.tsx";
import { KeepType, TypeHeading, TypeTabs } from "../type-tabs.tsx";
import { DateRange } from "./date-range.tsx";
import { DownloadMenu } from "./download.tsx";
import { TimeCard } from "./time-card.tsx";
import { FlagChip } from "./flags.tsx";
import { NoAccess } from "../no-access.tsx";

export default function TimesheetsPage({ searchParams }: PageProps<"/manager/timesheets">) {
  return (
    <Suspense fallback={<p className="px-10 py-8 text-ink-2">Loading timesheets…</p>}>
      <Timesheets searchParams={searchParams} />
    </Suspense>
  );
}

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

async function Timesheets({ searchParams }: Pick<PageProps<"/manager/timesheets">, "searchParams">) {
  const { actor } = await requireUser();
  if (!levelOf(actor, "timesheets")) return <NoAccess section="timesheets" />;
  const sp = await searchParams;
  const db = getDb();
  const locations = await listLocations(db, actor), location = fromUrl(sp.location, locations);
  const types = await listWorkerTypes(db, actor), type = fromUrl(sp.type, types);
  const anyType = await listEmployees(db, actor, location), all = anyType.filter((e) => inFilter(type, e.workerTypeId));
  const personId = fromUrl(sp.person, all); // a person from another location or type drops out
  const v = await rangeView(db, actor, { from: sp.from, to: sp.to, locationId: location, personId, workerTypeId: type });
  const r = payReport(v);
  const selected = v.rows.find((row) => row.employee.id === sp.employee); // opens only when a name is clicked
  const href = (q: { employee?: string }) => {
    return `/manager/timesheets?${query({ from: v.range.start, to: v.range.end, location, type, person: personId, employee: q.employee })}`;
  };
  const excel = `/api/export?${query({ from: v.range.start, to: v.range.end, location, type, person: personId })}`;
  const final = !r.needsFixing && !r.onShift;
  const downloads = await recentDownloads(db, actor);

  return (
    <div className="flex">
      <main className="min-w-0 flex-1 px-10 py-8">
        <div className="flex flex-wrap items-baseline gap-4">
          <h1 className="text-3xl font-bold">Timesheets</h1>
          <span className="text-xl font-semibold" data-testid="range">{datesLabel(v.range)}</span>
        </div>
        <TypeTabs types={types} value={type} href={(id) => `/manager/timesheets?${query({ from: v.range.start, to: v.range.end, location, type: id })}`}
          count={(id) => anyType.filter((e) => e.active && (!id || e.workerTypeId === id)).length} />
        <Form key={href({})} action="/manager/timesheets" className="mt-4 flex flex-wrap items-end gap-4" aria-label="Filters">
          <DateRange start={v.range.start} end={v.range.end} today={v.today} weekStart={v.settings.workweekStartDay} />
          <LocationSelect locations={locations} value={location} label="Home location" />
          <KeepType value={type} />
          <CheckFilter key={personId.join()} label="Person" name="person" all="Everyone" value={personId}
            options={all.filter((e) => e.active || personId.includes(e.id)).map((e) => ({ id: e.id, name: `${e.lastName}, ${e.firstName}`, workerType: types.find((t) => t.id === e.workerTypeId)?.name ?? "" }))} />
          <button className={secondary}>Apply</button>
        </Form>

        {/* relative z-10: the Download menu opens from here, over the glass cards below (each glass card is its own layer). */}
        <div className={`relative z-10 mt-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl px-5 py-4 ${final ? "glass" : "border border-flag/30 bg-flag-bg"}`}>
          <div>
            <p className="font-semibold" data-testid="totals">{r.totals.hours.toFixed(2)} hours, {money(r.totals.pay)}, {r.shifts.length} shift{r.shifts.length === 1 ? "" : "s"}, {r.who}</p>
            <p data-testid="range-status" className={final ? "text-ink-2" : "text-flag"}>
              {statusNote(r)}{r.needsFixing > 0 && " Fix the shifts marked in red below. Every fix is kept with its reason."}
            </p>
          </div>
          {r.shifts.length > 0 && <DownloadMenu href={excel} one={!!r.person} />}
        </div>

        {v.openRequests > 0 && (
          <p className="mt-6 rounded-2xl bg-pen/10 px-4 py-3 text-pen">
            <span className="font-semibold">{v.openRequests} correction request{v.openRequests === 1 ? "" : "s"} for these dates.</span>{" "}
            <Link href="/manager/requests" className="underline underline-offset-2">See requests</Link>
          </p>
        )}

        <section className="mt-8">
          <h2 className="text-lg font-bold">Needs your review <span className="font-normal text-ink-2">({v.review.length})</span></h2>
          {v.review.length === 0 ? (
            <p className="mt-3 glass rounded-2xl px-4 py-3 text-ink-2">Nothing to review for these dates.</p>
          ) : groupByType(v.review, v.grouped).map((g) => <div key={g.type}>
            {g.type && <TypeHeading type={g.type} count={g.rows.length} />}
            <ul className="mt-3 divide-y divide-line glass rounded-2xl">
              {g.rows.map((x, i) => (
                <li key={i} className="grid grid-cols-[12rem_1fr_auto] items-center gap-4 px-4 py-3">
                  <span className="flex flex-col items-start gap-1">{x.shift.flags.filter((f) => f !== "edited").map((f) => <FlagChip key={f} flag={f} />)}</span>
                  <span>
                    <span className="font-semibold">{x.name}</span><br />
                    <span className="text-[15px]">{describe(x.shift, v.timezone)}</span>
                  </span>
                  <Link href={href({ employee: x.employeeId }) + `#shift-${x.shift.workday}`}
                    className="rounded-full border border-line bg-white/80 px-4 py-1.5 text-[15px] font-semibold hover:bg-white">Review</Link>
                </li>
              ))}
            </ul>
          </div>)}
        </section>

        <section className="mt-8">
          <h2 className="text-lg font-bold">{personId.length === 1 ? "Person" : personId.length ? "People" : "Everyone"}</h2>
          <Everyone v={v} r={r} selectedId={selected?.employee.id} href={(id) => href({ employee: id })} />
          <p className="mt-3 text-sm text-ink-2">Pay is hours times the person&apos;s current hourly rate, before tax. Extra overtime pay is not added.{r.person ? " The Excel file also lists each shift with its clock-in and clock-out." : " To get each shift's date, day, clock-in and clock-out, download Excel with every shift."}</p>
        </section>

        {downloads.length > 0 && (
          <section className="mt-8" aria-labelledby="history">
            <h2 id="history" className="text-lg font-bold">Recent downloads</h2>
            <ul className="mt-2 text-sm text-ink-2" data-testid="downloads">
              {downloads.map((d) => <li key={d.id}>{d.what}: downloaded by {d.by}, {dateTime(d.at, v.timezone)}</li>)}
            </ul>
          </section>
        )}
      </main>

      {selected && (
        <TimeCard row={selected} v={v} closeHref={href({})} />
      )}
    </div>
  );
}

function describe(sh: Shift, tz: string) {
  const parts = [day(sh.workday) + "."];
  if (sh.flags.includes("auto_clock_out")) parts.push(`Clocked in ${clock(sh.inAt!, tz)}, closed automatically at ${clock(sh.outAt!, tz)}. Pays nothing until fixed.`);
  else if (sh.flags.includes("online_auto_out")) parts.push(`Online shift. Clocked in ${clock(sh.inAt!, tz)}, closed automatically at the scheduled end, ${clock(sh.outAt!, tz)}. Paid, ${hm(sh.paidMinutes)}; check it.`);
  else if (sh.flags.includes("missing_out")) parts.push(`Clocked in ${clock(sh.inAt!, tz)}, never clocked out. Pays nothing until fixed.`);
  else if (sh.flags.includes("missing_in")) parts.push("Punches without a clock-in. Pays nothing until fixed.");
  else if (sh.outAt == null) parts.push(`Clocked in ${clock(sh.inAt!, tz)}, on shift now.`);
  else parts.push(`${clock(sh.inAt!, tz)} to ${clock(sh.outAt, tz)}, ${hm(sh.paidMinutes)} paid.`);
  return parts.join(" ");
}

// One row per person: ID, location, each job worked with its rate, hours and pay. Click a name for the time card.
function Everyone({ v, r, selectedId, href }: { v: RangeView; r: ReturnType<typeof payReport>; selectedId?: string; href: (id: string) => string }) {
  const cell = "whitespace-nowrap border-b border-line px-4 py-2.5 align-top";
  const num = `${cell} text-right`;
  const add = (rows: RangeView["rows"]) => rows.reduce((t, row) => ({ hours: t.hours + bucketTotal(row.sheet.totals), overtime: t.overtime + row.sheet.totals.overtime + row.sheet.totals.doubleTime }), { hours: 0, overtime: 0 });
  const groups = groupByType(v.rows, v.grouped);
  // Hours, overtime and pay added up: for a worker type, and for everyone.
  const totals = (name: string, rows: RangeView["rows"], pay: number) => {
    const t = add(rows), line = name === "Total" ? "" : "border-b border-line ";
    return (
      <tr className="font-semibold whitespace-nowrap"><td className={`${line}px-4 py-2.5`} colSpan={5}>{name}</td><td className={`${line}px-4 text-right`}>{hm(t.hours)}</td>
        <td className={`${line}px-4 text-right text-pine`}>{t.overtime > 0 ? hm(t.overtime) : ""}</td><td className={`${line}px-4 text-right`}>{money(pay)}</td><td className={line} /></tr>
    );
  };
  return (
    <div className="mt-3 overflow-x-auto glass rounded-2xl">
      <table className="w-full border-separate border-spacing-0 text-left">
        <thead className="text-sm text-ink-2">
          <tr>{["Name", v.idLabel, "Location", "Job", "Hourly rate", "Hours", "Overtime", "Pay", "Review"].map((h, i) =>
            <th key={h} className={`${i >= 4 && i <= 7 ? num : cell} py-2 font-semibold`}>{h}</th>)}</tr>
        </thead>
        {groups.map((g) => <tbody key={g.type} className="tabular-nums">
          {g.type && <tr><th scope="rowgroup" colSpan={9} className={`${cell} bg-pine/5 font-semibold`}>{g.type} <span className="font-normal text-ink-2">({g.rows.length})</span></th></tr>}
          {g.rows.map((row) => {
            const e = row.employee, t = row.sheet.totals;
            const lines = r.lines.filter((l) => l.employeeId === e.id);
            // No hours yet: show the main job and its rate anyway.
            const jobs = lines.length ? lines.map((l) => ({ job: l.job, rateCents: l.rateCents })) : row.jobs.slice(0, 1).map((j) => ({ job: j.role, rateCents: j.rateCents }));
            const pay = lines.reduce((p, l) => p + (l.pay ?? 0), 0);
            const notes = lines.flatMap((l) => l.notes);
            const flags = row.sheet.shifts.filter((s) => s.flags.some((f) => f !== "edited")).length;
            return (
              <tr key={e.id} className={e.id === selectedId ? "bg-pine/5" : "hover:bg-pine/5"}>
                <td className={`${cell} font-semibold`}>
                  <Link href={href(e.id)} className="text-pine underline decoration-pine/30 underline-offset-4 hover:decoration-pine">{e.firstName} {e.lastName}</Link>
                  {!e.active && <span className="ml-2 text-sm font-normal text-ink-2">(inactive)</span>}
                  {notes.map((n) => <span key={n} className="block text-sm font-normal whitespace-normal text-flag">{n}</span>)}
                </td>
                <td className={cell}>{e.payrollId}</td>
                <td className={`${cell} text-ink-2`}>{row.location}</td>
                <td className={cell}>{jobs.map((j) => <span key={j.job} className="block">{j.job}</span>)}</td>
                <td className={num}>{jobs.map((j) => <span key={j.job} className="block">{j.rateCents === null ? "" : money(j.rateCents / 100)}</span>)}</td>
                <td className={num}>{hm(bucketTotal(t))}</td>
                <td className={`${num} font-semibold text-pine`}>{t.overtime + t.doubleTime > 0 ? hm(t.overtime + t.doubleTime) : ""}</td>
                <td className={num}>{money(pay)}</td>
                <td className={`${cell} font-semibold text-flag`}>{flags || ""}</td>
              </tr>
            );
          })}
          {groups.length > 1 && totals(`${g.type} total`, g.rows, sum(r.lines.filter((l) => g.rows.some((row) => row.employee.id === l.employeeId))).pay)}
        </tbody>)}
        {v.rows.length > 1 && <tfoot className="tabular-nums">{totals("Total", v.rows, r.totals.pay)}</tfoot>}
      </table>
    </div>
  );
}
