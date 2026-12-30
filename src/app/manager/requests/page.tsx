import Link from "next/link";
import { Suspense } from "react";
import { getDb } from "@/server/db/client.ts";
import { fromUrl, getProperty, inFilter, levelOf } from "@/server/access.ts";
import { listWorkerTypes } from "@/server/admin.ts";
import { listRequests } from "@/server/requests.ts";
import { requireUser } from "@/server/session.ts";
import { dateTime, day, groupByType } from "@/lib/format.ts";
import { ResolveRequest } from "./forms.tsx";
import { NoAccess } from "../no-access.tsx";
import { TypeHeading, TypeTabs } from "../type-tabs.tsx";

const KIND_LABEL: Record<string, string> = {
  missed_in: "Forgot to clock in", missed_out: "Forgot to clock out", wrong_time: "A time is wrong",
  missing_shift: "A whole shift is missing", other: "Something else",
};

export default function RequestsPage({ searchParams }: PageProps<"/manager/requests">) {
  return (
    <main className="w-full px-10 py-8">
      <h1 className="text-3xl font-bold">Correction requests</h1>
      <p className="mt-2 text-ink-2">Sent by people from the kiosk or the employee portal. Fix the time card, then mark the request as fixed. They see your answer under My hours and on the portal.</p>
      <Suspense fallback={null}><Requests searchParams={searchParams} /></Suspense>
    </main>
  );
}

async function Requests({ searchParams }: Pick<PageProps<"/manager/requests">, "searchParams">) {
  const { actor } = await requireUser();
  if (!levelOf(actor, "requests")) return <NoAccess section="requests" />;
  const db = getDb();
  const { timezone } = await getProperty(db, actor.propertyId);
  const types = await listWorkerTypes(db, actor), type = fromUrl((await searchParams).type, types), grouped = types.length > 1 && type.length !== 1;
  const allOpen = await listRequests(db, actor, "open"), mine = (r: { workerTypeId: string | null }) => inFilter(type, r.workerTypeId);
  const open = allOpen.filter(mine), closed = (await listRequests(db, actor, "closed")).filter(mine);
  return (
    <>
      <TypeTabs types={types} value={type} href={(id) => `/manager/requests${id ? `?type=${id}` : ""}`} count={(id) => allOpen.filter((r) => !id || r.workerTypeId === id).length} />
      <h2 className="mt-8 text-lg font-bold">Waiting for you <span className="font-normal text-ink-2">({open.length})</span></h2>
      {open.length === 0 ? <p className="mt-3 glass rounded-2xl px-5 py-4 text-ink-2">No requests waiting.</p> : groupByType(open, grouped).map((g) => <div key={g.type}>
        {g.type && <TypeHeading type={g.type} count={g.rows.length} />}
        <ul className="mt-3 divide-y divide-line glass rounded-2xl">
          {g.rows.map((r) => (
            <li key={r.id} className="grid gap-3 px-5 py-4" data-testid={`request-${r.firstName}`}>
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p><span className="font-semibold">{r.firstName} {r.lastName}</span>: {KIND_LABEL[r.kind]} on {day(r.workDate)}</p>
                  {r.note && <p className="mt-1 text-[15px]">&ldquo;{r.note}&rdquo;</p>}
                  <p className="mt-1 text-sm text-ink-2">Sent {dateTime(r.createdAt, timezone)}{r.fromPortal ? " from the portal" : " from the kiosk"}</p>
                </div>
                <Link href={`/manager/timesheets?from=${r.workDate}&to=${r.workDate}&employee=${r.employeeId}#shift-${r.workDate}`}
                  className="rounded-full border border-line bg-white/80 px-5 py-2 font-semibold hover:bg-white">Open time card</Link>
              </div>
              <ResolveRequest id={r.id} />
            </li>
          ))}
        </ul>
      </div>)}

      {closed.length > 0 && (
        <>
          <h2 className="mt-10 text-lg font-bold">Recently answered</h2>
          {groupByType(closed, grouped).map((g) => <div key={g.type}>
          {g.type && <TypeHeading type={g.type} count={g.rows.length} />}
          <ul className="mt-3 divide-y divide-line glass rounded-2xl text-[15px]">
            {g.rows.map((r) => (
              <li key={r.id} className="px-5 py-3">
                <span className="font-semibold">{r.firstName} {r.lastName}</span>, {day(r.workDate)}: {KIND_LABEL[r.kind]}.{" "}
                <span className={r.status === "resolved" ? "text-pine" : "text-ink-2"}>{r.status === "resolved" ? "Fixed" : "No change"}</span>
                {" "}by {r.resolvedBy}, {dateTime(r.resolvedAt!, timezone)}{r.resolution ? `: ${r.resolution}` : ""}
              </li>
            ))}
          </ul>
          </div>)}
        </>
      )}
    </>
  );
}
