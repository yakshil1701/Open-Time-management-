import { Suspense } from "react";
import { getDb } from "@/server/db/client.ts";
import { listDepartments } from "@/server/admin.ts";
import { requireUser } from "@/server/session.ts";
import { AddDepartment, AddJob, Item } from "./forms.tsx";
import { levelOf } from "@/server/access.ts";
import { NoAccess } from "../no-access.tsx";

export default function DepartmentsPage() {
  return (
    <main className="w-full px-10 py-8">
      <h1 className="text-3xl font-bold">Departments and jobs</h1>
      <p className="mt-2 text-ink-2">
        Jobs are what people clock in as, and each person has a pay rate per job.
      </p>
      <Suspense fallback={null}><Departments /></Suspense>
    </main>
  );
}

async function Departments() {
  const { actor } = await requireUser();
  if (!levelOf(actor, "departments")) return <NoAccess section="departments" />;
  const all = await listDepartments(getDb(), actor);
  const depts = all.filter((d) => d.active);
  const removed = all.flatMap((d) => [
    ...(d.active ? [] : [{ kind: "department" as const, id: d.id, name: d.name }]),
    ...d.jobs.filter((j) => d.active && !j.active).map((j) => ({ kind: "job" as const, id: j.id, name: j.name })),
  ]);
  return (
    <>
      <ul className="mt-6 grid gap-4">
        {depts.map((d) => {
          const jobs = d.jobs.filter((j) => j.active);
          return (
            <li key={d.id} className="glass rounded-2xl p-5" data-testid={`dept-${d.name}`}>
              <Item key={d.name} kind="department" id={d.id} name={d.name} active heading />
              <ul className="mt-3 grid gap-1.5 border-l-2 border-line pl-4">
                {jobs.map((j) => <li key={j.id}><Item key={j.name} kind="job" id={j.id} name={j.name} active /></li>)}
                {jobs.length === 0 && <li className="text-ink-2">No jobs yet.</li>}
              </ul>
              <AddJob departmentId={d.id} department={d.name} />
            </li>
          );
        })}
      </ul>
      {depts.length === 0 && <p className="mt-6 text-ink-2">Start with a department, like Front Desk or Kitchen.</p>}
      <AddDepartment />
      {removed.length > 0 && (
        <details className="mt-8" data-testid="removed">
          <summary className="cursor-pointer font-semibold">Removed ({removed.length})</summary>
          <p className="mt-1 text-sm text-ink-2">Hidden everywhere, but past hours still use them.</p>
          <ul className="mt-2 grid gap-1.5">{removed.map((r) => <li key={r.id}><Item kind={r.kind} id={r.id} name={r.name} active={false} /></li>)}</ul>
        </details>
      )}
    </>
  );
}
