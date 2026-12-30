"use client";
import { useActionState, useEffect, useState, type ReactNode } from "react";
import { addAction, correctAction, type FormState } from "../actions.ts";
import { field, keep, link, primary, secondary } from "../ui.tsx";

// "Review" links point at a shift (#shift-2026-11-07); the card streams in after the page loads, so jump once it's there.
export function ScrollToHash() {
  useEffect(() => {
    if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView({ block: "start" });
  }, []);
  return null;
}

function Feedback({ state }: { state: FormState }) {
  if (!state?.error) return null;
  return (
    <div role="alert" className="text-sm font-semibold text-alarm">
      <p>{state.error}</p>
      {state.choose && (
        <div className="mt-2 flex flex-col gap-1 font-normal text-ink">
          {state.choose.map((c) => (
            <label key={c.value} className="flex items-center gap-2"><input type="radio" name="which" value={c.value} required />{c.label}</label>
          ))}
        </div>
      )}
    </div>
  );
}

function Reason({ placeholder }: { placeholder: string }) {
  return (
    <label className="grid gap-1 text-sm font-semibold">
      Reason (required, kept in the record)
      <textarea name="reason" required maxLength={500} rows={2} placeholder={placeholder}
        className="rounded-xl border border-line bg-white/80 px-3 py-2 font-normal focus:outline-2 focus:outline-pine" />
    </label>
  );
}

// Each opening mounts a fresh form (new key): no answer from last time, and the button always works after a save.
function useOpenings() {
  const [round, setRound] = useState(0); // 0: closed
  return { round, open: () => setRound((r) => r + 1), close: () => setRound(0) };
}

type FixProps = { punchId: string; date: string; time: string; label: string };

export function FixPunch(p: FixProps) {
  const { round, open, close } = useOpenings();
  const button = <button onClick={open} aria-label={`Fix ${p.label}`} className={link}>Fix</button>;
  return round ? <FixForm key={round} {...p} button={button} close={close} /> : button;
}

function FixForm({ punchId, date, time, button, close }: FixProps & { button: ReactNode; close: () => void }) {
  const [state, action, pending] = useActionState(correctAction, null);
  if (state?.ok) return button;
  return (
    <form onSubmit={keep(action)} className="col-span-full mt-2 grid gap-3 rounded-2xl border border-line bg-white/60 p-3">
      <input type="hidden" name="punchId" value={punchId} />
      <div className="flex flex-wrap gap-2">
        <input type="date" name="date" defaultValue={date} aria-label="Date" className={field} />
        <input type="time" name="time" defaultValue={time} aria-label="Time" className={field} />
      </div>
      <Reason placeholder="e.g. Forgot to clock out, confirmed with supervisor" />
      <Feedback state={state} />
      <div className="flex flex-wrap gap-2">
        <button name="mode" value="time" disabled={pending} className={primary}>Save new time</button>
        <button name="mode" value="remove" disabled={pending} className={secondary} data-confirm="Remove this punch? It moves to Removed punches on this time card.">Remove punch</button>
        <button type="button" onClick={close} data-leave className="px-2 text-ink-2">Cancel</button>
      </div>
    </form>
  );
}

const TYPES = [["in", "Clock-in"], ["out", "Clock-out"]] as const;

type AddProps = { employeeId: string; date: string; roles: { id: string; name: string }[]; type?: string; to?: { id: string; at: number; roleId: string | null; when: string }; label: string }; // to: the punch it goes with, and the times that fit

export function AddPunch(p: AddProps) {
  const { round, open, close } = useOpenings();
  const button = <button onClick={open} className={link}>{p.label}</button>;
  return round ? <AddForm key={round} {...p} button={button} close={close} /> : button;
}

function AddForm({ employeeId, date, roles, type, to, button, close }: AddProps & { button: ReactNode; close: () => void }) {
  const [state, action, pending] = useActionState(addAction, null);
  if (state?.ok) return button;
  return (
    <form onSubmit={keep(action)} className="mt-2 grid gap-3 rounded-2xl border border-line bg-white/60 p-3">
      <input type="hidden" name="employeeId" value={employeeId} />
      {to && <><input type="hidden" name="near" value={to.at} /><input type="hidden" name="joins" value={to.id} /><p className="text-sm text-ink-2">{to.when}</p></>}
      <div className="flex flex-wrap gap-2">
        {type ? <input type="hidden" name="type" value={type} /> : (
          <select name="type" aria-label="Punch type" className={field}>{TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        )}
        {roles.length > 1 && (
          <select name="roleId" aria-label="Job" defaultValue={to?.roleId ?? undefined} className={field}>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
        )}
        {roles.length === 1 && <input type="hidden" name="roleId" value={roles[0].id} />}
        <input type="date" name="date" required defaultValue={date} aria-label="Date" className={field} />
        <input type="time" name="time" required aria-label="Time" className={field} />
      </div>
      <Reason placeholder="e.g. Left at 3:30, confirmed with them" />
      <Feedback state={state} />
      <div className="flex gap-2">
        <button disabled={pending} className={primary}>Add punch</button>
        <button type="button" onClick={close} data-leave className="px-2 text-ink-2">Cancel</button>
      </div>
    </form>
  );
}
