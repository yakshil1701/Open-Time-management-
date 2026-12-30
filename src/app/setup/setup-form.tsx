"use client";
import { useActionState } from "react";
import { setupAction } from "./actions.ts";
import { Feedback, Field, field, keep, primary } from "../manager/ui.tsx";

export const US_TIMEZONES = [
  ["America/New_York", "Eastern"], ["America/Chicago", "Central"], ["America/Denver", "Mountain"], ["America/Phoenix", "Arizona"],
  ["America/Los_Angeles", "Pacific"], ["America/Anchorage", "Alaska"], ["Pacific/Honolulu", "Hawaii"], ["America/Puerto_Rico", "Puerto Rico"],
] as const;

export function SetupForm() {
  const [state, action, pending] = useActionState(setupAction, null);
  return (
    <form onSubmit={keep(action)} className="glass grid w-full max-w-lg gap-5 rounded-3xl p-8">
      <div>
        <h1 className="text-3xl font-bold">Set up the time clock</h1>
        <p className="mt-2 text-ink-2">Name the organization and create the owner account. You can add departments, jobs, people and kiosks next.</p>
      </div>
      <Field label="Organization name"><input name="name" required className={field} /></Field>
      <Field label="Time zone" hint="All times and workdays use this.">
        <select name="timezone" required defaultValue="" className={field}>
          <option value="" disabled>Choose…</option>
          {US_TIMEZONES.map(([tz, label]) => <option key={tz} value={tz}>{label}</option>)}
        </select>
      </Field>
      <Field label="Your name"><input name="ownerName" required autoComplete="name" className={field} /></Field>
      <Field label="Your email"><input name="email" type="email" required autoComplete="username" className={field} /></Field>
      <Field label="Password" hint="At least 10 characters."><input name="password" type="password" required minLength={10} autoComplete="new-password" className={field} /></Field>
      <Feedback state={state} />
      <button disabled={pending} className={`${primary} h-12 text-lg`}>{pending ? "Setting up…" : "Finish setup"}</button>
    </form>
  );
}
