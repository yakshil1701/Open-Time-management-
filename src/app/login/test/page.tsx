// Stands in for Google until a Google key is set up: type the email to sign in as. Not available in a production build.
import { Suspense } from "react";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { testSignInAllowed } from "@/server/google.ts";
import { testLoginAction } from "../actions.ts";

export default function TestSignInPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 text-ink">
      <Suspense fallback={null}><Form /></Suspense>
    </main>
  );
}

async function Form() {
  await connection();
  if (!testSignInAllowed()) notFound();
  return (
    <form action={testLoginAction} className="glass w-full max-w-md rounded-3xl p-8">
      <h1 className="text-3xl font-bold">Test sign-in</h1>
      <p className="mt-2 text-ink-2">Google isn&apos;t connected yet, so this page stands in for it on this computer. It disappears once the Google key is set up.</p>
      <label htmlFor="google-email" className="mt-6 block font-semibold">Sign in as this Google email</label>
      <input id="google-email" name="email" type="email" required autoComplete="off" className="mt-1.5 h-12 w-full rounded-xl border border-line bg-white/80 px-3 text-lg focus:outline-2 focus:outline-pine" />
      <button className="mt-6 h-12 w-full rounded-lg bg-pine text-lg font-semibold text-white">Continue</button>
    </form>
  );
}
