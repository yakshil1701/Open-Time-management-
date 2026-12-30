import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { getDb } from "@/server/db/client.ts";
import { getEmployee, listLocations, listDepartments, listWorkerTypes } from "@/server/admin.ts";
import { Forbidden, levelOf } from "@/server/access.ts";
import { requireUser } from "@/server/session.ts";
import { DeleteForm, EditForm, PinForm, RestoreForm } from "./edit-forms.tsx";
import { NoAccess } from "../../no-access.tsx";

export default function EmployeePage({ params }: PageProps<"/manager/employees/[id]">) {
  return (
    <main className="w-full px-10 py-8">
      <Link href="/manager/employees" className="text-sm text-pine underline underline-offset-2">All people</Link>
      <Suspense fallback={null}><Employee params={params} /></Suspense>
    </main>
  );
}

async function Employee({ params }: Pick<PageProps<"/manager/employees/[id]">, "params">) {
  const { actor } = await requireUser();
  if (!levelOf(actor, "people")) return <NoAccess section="people" />;
  const { id } = await params;
  const db = getDb();
  let e;
  try { e = await getEmployee(db, actor, id); } catch (err) { if (err instanceof Forbidden) notFound(); throw err; }
  const options = (await listDepartments(db, actor)).flatMap((d) => d.jobs.filter((j) => j.active || e.jobs.some((x) => x.roleId === j.id))
    .map((j) => ({ id: j.id, name: j.active ? j.name : `${j.name} (turned off)`, department: d.name }))); // a job they have stays listed, ticked, and can be kept
  const section = "mt-8 glass rounded-2xl p-5";

  return (
    <>
      <h1 className="mt-2 text-3xl font-bold">{e.firstName} {e.lastName}</h1>
      {!e.active && (
        <section className={section}>
          <h2 className="mb-2 text-lg font-bold">Past person</h2>
          <p className="mb-4">Can&apos;t clock in or sign in. Past hours are kept.</p>
          <RestoreForm id={e.id} />
        </section>
      )}
      <section className={section}>
        <h2 className="mb-4 text-lg font-bold">Details</h2>
        <EditForm e={e} locations={await listLocations(db, actor)} types={await listWorkerTypes(db, actor)} options={options} jobs={e.jobs} />
      </section>
      <section className={section}>
        <h2 className="text-lg font-bold">PIN</h2>
        <p className="mt-1 mb-4 text-ink-2">PINs are stored scrambled, so nobody can look one up. If it&apos;s forgotten, give them a new one.</p>
        <PinForm id={e.id} name={e.firstName} />
      </section>
      {e.active && (
        <section className={section}>
          <h2 className="text-lg font-bold">Delete</h2>
          <p className="mt-1 mb-4 text-ink-2">Ends their PIN and portal access now. Hours they already worked are kept for payroll records, under Past people.</p>
          <DeleteForm id={e.id} name={`${e.firstName} ${e.lastName}`} />
        </section>
      )}
    </>
  );
}
