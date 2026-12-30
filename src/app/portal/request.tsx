"use client";
import { useActionState } from "react";
import { requestAction } from "./actions.ts";
import { keep } from "../manager/ui.tsx";

const field = "h-11 rounded-xl border border-line bg-white/80 px-3 font-normal focus:outline-2 focus:outline-pine";

// Ask the manager to fix a day of this or last week, like My hours on the kiosk. A new, empty form after each one sent;
// after an error, what they typed stays.
export function RequestForm({ dates, kinds }: { dates: { value: string; label: string }[]; kinds: Record<string, string> }) {
  const [state, action, pending] = useActionState(requestAction, null);
  return (
    <form key={state?.ok ? state.id : "ask"} onSubmit={keep(action)} className="mt-3 grid gap-3 glass rounded-2xl p-4">
      <label className="grid gap-1 font-semibold">Day
        <select name="workDate" required className={field}>{dates.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}</select>
      </label>
      <label className="grid gap-1 font-semibold">What&apos;s wrong
        <select name="kind" required className={field}>{Object.entries(kinds).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      </label>
      <label className="grid gap-1 font-semibold">Note for your manager (optional)
        <textarea name="note" maxLength={300} rows={2} placeholder="e.g. I left at 3:45" className="rounded-xl border border-line bg-white/80 px-3 py-2 font-normal focus:outline-2 focus:outline-pine" />
      </label>
      <button disabled={pending} className="h-11 w-fit rounded-full bg-pine px-6 font-semibold text-white disabled:opacity-60">Send to my manager</button>
      {state?.ok && <p role="status" className="font-semibold text-pine">Sent. Your manager will look at it.</p>}
      {state && !state.ok && <p role="alert" className="font-semibold text-alarm">{state.error}</p>}
    </form>
  );
}
