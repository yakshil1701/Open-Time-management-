"use client";
import { useActionState } from "react";
import { setWhoAction } from "./admin-actions.ts";
import { Feedback, field, link, primary } from "./ui.tsx";

// The shared admin account is shared, so the audit log needs a person's name. Asked once per browser session; saves are refused until then.
export function WhoForm({ name }: { name: string | null }) {
  const [state, action, pending] = useActionState(setWhoAction, null);
  if (name && !state?.error) return (
    <form action={action} data-no-confirm className="mt-6 rounded-2xl bg-white/70 p-3 text-sm">
      Changes are logged as <span className="font-semibold">{name}</span>.{" "}
      <button name="who" value="" className={link}>Not you?</button>
    </form>
  );
  return (
    <form action={action} data-no-confirm className="mt-6 grid gap-2 rounded-2xl bg-pen/10 p-3 text-sm" aria-label="Who is making this change?">
      <label className="font-semibold" htmlFor="who">Who is making this change?</label>
      <input id="who" name="who" required minLength={2} maxLength={60} autoComplete="name" className={field} />
      <button disabled={pending} className={primary}>Continue</button>
      <Feedback state={state} />
    </form>
  );
}
