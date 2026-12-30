import Link from "next/link";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { getDb } from "@/server/db/client.ts";
import { needsSetup } from "@/server/admin.ts";
import { Logo } from "./logo.tsx";

export default function Home() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-4 p-8">
      <Suspense fallback={<h1 className="mb-4 text-3xl font-bold">Timesheet</h1>}><Title /></Suspense>
      <Link href="/login" className="w-64 rounded-full bg-pine px-6 py-3 text-center text-lg font-semibold text-white">Sign in</Link>
      <Link href="/kiosk" className="w-64 rounded-full border border-line bg-white/80 px-6 py-3 text-center text-lg font-semibold">Open the kiosk</Link>
    </main>
  );
}

// A brand-new install goes straight to setup.
async function Title() {
  await connection();
  if (await needsSetup(getDb())) redirect("/setup");
  return (
    <div className="mb-4 text-center">
      <Logo className="mx-auto mb-6 w-72" />
      <h1 className="text-3xl font-bold">Timesheet</h1>
    </div>
  );
}
