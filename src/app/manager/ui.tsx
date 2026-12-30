"use client";
// Shared form pieces for manager screens.
import { Fragment, startTransition, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { groupByType } from "@/lib/format.ts";

export type FormState = { ok?: boolean; error?: string; message?: string; choose?: { label: string; value: number }[] } | null;

export const field = "h-10 rounded-xl border border-line bg-white/80 px-3 font-normal focus:outline-2 focus:outline-pine";
export const primary = "h-10 rounded-full bg-pine px-5 font-semibold text-white shadow-sm hover:bg-pine/90 disabled:opacity-60";
export const secondary = "h-10 rounded-full border border-line bg-white/80 px-5 font-semibold hover:bg-white disabled:opacity-60";
export const danger = "h-10 rounded-full border border-alarm/40 bg-white/80 px-5 font-semibold text-alarm hover:bg-alarm/5 disabled:opacity-60";
export const link = "text-sm font-semibold text-pine underline underline-offset-2";

// React clears a form after every `action` submit, which would wipe what the manager typed
// whenever the server answers with an error or a question. Submitting this way keeps their input.
export const keep = (action: (data: FormData) => void) => (e: FormEvent<HTMLFormElement>) => {
  e.preventDefault();
  const data = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
  startTransition(() => action(data));
};

export function Feedback({ state }: { state: FormState }) {
  if (state?.error) return <p role="alert" className="text-sm font-semibold text-alarm">{state.error}</p>;
  if (state?.message) return <p role="status" className="text-sm font-semibold text-pine">{state.message}</p>;
  return null;
}

// The hint sits outside the <label>, so the field's accessible name is just the label.
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="grid content-start gap-1 text-sm">
      <label className="grid gap-1 font-semibold">{label}{children}</label>
      {hint && <span className="text-ink-2">{hint}</span>}
    </div>
  );
}

// With cacheComponents, Next keeps a page we navigate away from mounted but hidden (React <Activity>) and shows it again,
// state and all, when we come back. A PIN, setup code or typed password must not come back with it: this remounts its
// children, forgetting everything in them, whenever the page is hidden. (Effects are cleaned up on hide.)
// React's development Strict Mode also cleans up and re-runs effects once, straight away, on first mount: that isn't a
// hide, so the remount waits a tick and the re-run cancels it. Otherwise it wipes what was typed before hydration.
export function Forget({ children }: { children: ReactNode }) {
  const [round, setRound] = useState(0);
  const hide = useRef<ReturnType<typeof setTimeout>>(undefined);
  useLayoutEffect(() => {
    clearTimeout(hide.current);
    return () => { hide.current = setTimeout(() => setRound((r) => r + 1)); };
  }, []);
  return <Fragment key={round}>{children}</Fragment>;
}

// A PIN is shown exactly once: when it's created or reset.
export function PinNotice({ name, pin }: { name: string; pin: string }) {
  return (
    <div role="status" className="rounded-2xl border-2 border-pine bg-pine/5 p-4">
      <p className="font-semibold">{name}&apos;s PIN is <span className="ml-1 font-mono text-2xl tracking-widest" data-testid="new-pin">{pin}</span></p>
      <p className="mt-1 text-sm text-ink-2">Give it to them now. It can&apos;t be shown again; if it&apos;s lost, reset it.</p>
    </div>
  );
}

// People to tick, under a heading per worker type when there's more than one type among them.
export function TypedOptions<T extends { id: string; workerType?: string }>({ options, children }: { options: T[]; children: (o: T) => ReactNode }) {
  const groups = groupByType(options.map((o) => ({ ...o, workerType: o.workerType ?? "" })));
  return groups.map((g) => (
    <Fragment key={g.type}>
      {groups.length > 1 && <p className="mt-1 px-2 text-xs font-semibold text-ink-2">{g.type}</p>}
      {g.rows.map((o) => <Fragment key={o.id}>{children(o)}</Fragment>)}
    </Fragment>
  ));
}

// A filter on manager screens where any number can be ticked; none ticked = all. Each ticked box is sent as `name`
// (?location=a&location=b). Options with a `workerType` go under a heading per worker type. A small popover, so a long list of people doesn't push the page down. Key it on `value`.
export function CheckFilter({ label, name, all, options, value }: { label: string; name: string; all: string; options: { id: string; name: string; workerType?: string }[]; value: string[] }) {
  const [picked, setPicked] = useState(value);
  const names = options.filter((o) => picked.includes(o.id)).map((o) => o.name);
  return (
    <fieldset className="grid content-start gap-1 text-sm">
      <legend className="mb-1 font-semibold">{label}</legend>
      {/* Escape closes it, like other pop-ups. */}
      <details className="relative" onKeyDown={(e) => { if (e.key === "Escape" && e.currentTarget.open) { e.currentTarget.open = false; e.currentTarget.querySelector("summary")?.focus(); } }}>
        <summary className={`${field} flex min-w-44 cursor-pointer list-none items-center justify-between gap-2 [&::-webkit-details-marker]:hidden`}>
          <span className="max-w-56 truncate">{!names.length ? all : names.length < 3 ? names.join("; ") : `${names.length} picked`}</span><span aria-hidden className="text-xs">▾</span>
        </summary>
        <div className="absolute z-20 mt-1 grid max-h-80 min-w-56 gap-1 overflow-y-auto glass-pop rounded-xl p-2">
          <TypedOptions options={options}>{(o) => (
            <label key={o.id} className="flex items-center gap-2 rounded-lg px-2 py-1 hover:bg-pine/5">
              <input type="checkbox" name={name} value={o.id} checked={picked.includes(o.id)} className="size-4 accent-pine"
                onChange={(e) => setPicked((p) => (e.target.checked ? [...p, o.id] : p.filter((x) => x !== o.id)))} />{o.name}
            </label>
          )}</TypedOptions>
          {picked.length > 0 && <button type="button" onClick={() => setPicked([])} className="px-2 py-1 text-left font-semibold text-pine underline underline-offset-2">Untick all</button>}
        </div>
      </details>
    </fieldset>
  );
}

// The location filter on manager screens. Hidden while the organization has no locations.
export function LocationSelect({ locations, value, label = "Location" }: { locations: { id: string; name: string }[]; value: string[]; label?: string }) {
  if (!locations.length) return null;
  return <CheckFilter key={value.join()} label={label} name="location" all="All locations" options={locations} value={value} />;
}

// Which location a person belongs to, on the add and edit forms. Required once the organization has locations.
export function LocationField({ locations, value }: { locations: { id: string; name: string }[]; value?: string | null }) {
  if (!locations.length) return null;
  return (
    <Field label="Location">
      <select name="locationId" required defaultValue={value ?? ""} className={field}>
        <option value="" disabled>Pick a location</option>
        {locations.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
    </Field>
  );
}

// ---------- Worker types (Employee, Security guard...) ----------

export type WorkerTypeOption = { id: string; name: string; idLabel: string; defaultWeeklyLimitMinutes: number; active: boolean };

// Which type a person is, on the add and edit forms. With one type there's nothing to pick, so it's sent hidden.
// Turned-off types can't be picked for anyone new; someone who already has one keeps it.
export function TypeField({ types, value, onChange }: { types: WorkerTypeOption[]; value?: string | null; onChange?: (t: WorkerTypeOption | undefined) => void }) {
  const choices = types.filter((t) => t.active || t.id === value);
  if (choices.length < 2) return <input type="hidden" name="workerTypeId" value={value ?? choices[0]?.id ?? ""} />;
  return (
    <Field label="Worker type">
      <select name="workerTypeId" required defaultValue={value ?? choices[0].id} onChange={(e) => onChange?.(choices.find((t) => t.id === e.target.value))} className={field}>
        {choices.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
    </Field>
  );
}
