import Link from "next/link";
import { Suspense } from "react";
import { getDb } from "@/server/db/client.ts";
import { listLocations, listDepartments, listWorkerTypes } from "@/server/admin.ts";
import { requireUser } from "@/server/session.ts";
import { NewEmployeeForm } from "./new-form.tsx";
import { levelOf } from "@/server/access.ts";
import { NoAccess } from "../../no-access.tsx";

export default function NewEmployeePage() {
  return (
    <main className="w-full px-10 py-8">
      <Suspense fallback={null}><Form /></Suspense>
    </main>
  );
}

async function Form() {
  const { actor } = await requireUser();
  if (!levelOf(actor, "people")) return <NoAccess section="people" />;
  const options = (await listDepartments(getDb(), actor)).filter((d) => d.active)
    .flatMap((d) => d.jobs.filter((j) => j.active).map((j) => ({ id: j.id, name: j.name, department: d.name })));
  const types = await listWorkerTypes(getDb(), actor);
  const top = (
    <>
      <Link href="/manager/employees" className="text-sm text-pine underline underline-offset-2">All people</Link>
      <h1 className="mt-2 text-3xl font-bold">Add a person</h1>
    </>
  );
  if (!options.length) return (
    <>
      {top}
      <p className="mt-6 glass rounded-2xl px-5 py-4">
        Add at least one job first, on <Link href="/manager/departments" className="text-pine underline">Departments and jobs</Link>.
      </p>
    </>
  );
  const locations = await listLocations(getDb(), actor);
  if (!locations.length) return (
    <>
      {top}
      <p className="mt-6 glass rounded-2xl px-5 py-4">
        Add at least one location first, on <Link href="/manager/settings" className="text-pine underline">Settings</Link>.
      </p>
    </>
  );
  return <>{top}<NewEmployeeForm options={options} locations={locations} types={types} /></>;
}
