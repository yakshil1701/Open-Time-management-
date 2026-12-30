"use client";
import { useActionState } from "react";
import { loginAction } from "./actions.ts";

export function PasswordForm() {
  const [error, action, pending] = useActionState(loginAction, null);
  const input = "mt-1.5 h-12 w-full rounded-xl border border-line bg-white/80 px-3 text-lg focus:outline-2 focus:outline-pine";
  return (
    <form action={action}>
      <label htmlFor="email" className="block font-semibold">Email</label>
      <input id="email" name="email" type="email" autoComplete="username" required className={input} />
      <label htmlFor="password" className="mt-4 block font-semibold">Password</label>
      <input id="password" name="password" type="password" autoComplete="current-password" required className={input} />
      {error && <p role="alert" className="mt-4 font-semibold text-alarm">{error}</p>}
      <button disabled={pending} className="mt-6 h-12 w-full rounded-full border border-line bg-white/80 text-lg font-semibold hover:bg-white disabled:opacity-60">
        {pending ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
