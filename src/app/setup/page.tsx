import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { getDb } from "@/server/db/client.ts";
import { needsSetup } from "@/server/admin.ts";
import { SetupForm } from "./setup-form.tsx";

export default function SetupPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10 text-ink">
      <Suspense fallback={null}><Gate /></Suspense>
    </main>
  );
}

// Only on an empty system. Afterwards this page sends everyone to sign-in.
async function Gate() {
  await connection();
  if (!await needsSetup(getDb())) redirect("/login");
  return <SetupForm />;
}
