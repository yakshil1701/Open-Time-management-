import Link from "next/link";
import { Suspense } from "react";
import { getDb } from "@/server/db/client.ts";
import { listLocations, listDepartments } from "@/server/admin.ts";
import { levelOf } from "@/server/access.ts";
import { requireUser } from "@/server/session.ts";
import { NoAccess } from "../../no-access.tsx";
import { ImportForm } from "./import-form.tsx";

export default function ImportPage() {
  return (
    <main className="w-full px-10 py-8">
      <Suspense fallback={null}><Import /></Suspense>
    </main>
  );
}

async function Import() {
  const { actor } = await requireUser();
  if (!levelOf(actor, "people")) return <NoAccess section="people" />;
  const locations = await listLocations(getDb(), actor);
  const jobs = (await listDepartments(getDb(), actor)).flatMap((d) => d.jobs.filter((j) => j.active)).map((j) => j.name).sort();
  const name = (s: string) => <span className="font-semibold">{s}</span>;
  return (
    <>
      <Link href="/manager/employees" className="text-sm text-pine underline underline-offset-2">All people</Link>
      <h1 className="mt-2 text-3xl font-bold">Import people</h1>
      <div className="mt-3 max-w-2xl space-y-2 text-ink-2">
        <p>Upload an Excel file (.xlsx) or a CSV with a row of column names, like First name, Last name, ID, Email, Phone number, Location. It can have other columns too: you see everything, and only what a person needs is imported.</p>
        <details>
          <summary className="cursor-pointer font-semibold text-pine">PINs, jobs and more</summary>
          <div className="mt-2 space-y-2">
            <p>{name("PIN")}: the last 4 digits of their phone number. Without a phone, or if those digits are taken or too easy to guess (like 1111), a random one is made.</p>
            <p>{name("Location")} and {name("Job")} must match the names in Settings and Departments and jobs. Someone with two jobs gets two rows with the same ID.</p>
            <p>{name("Worker type")}: its name from Settings, like Security guard (empty: the first type, Employee). {name("Weekly hours")}: their weekly limit (empty: the worker type&apos;s usual one).</p>
          </div>
        </details>
        <p>Nothing is saved until every row is correct.</p>
      </div>
      <ImportForm locations={locations.map((c) => c.name)} jobs={jobs} />
    </>
  );
}
