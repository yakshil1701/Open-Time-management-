"use client";
import { useRef, useState } from "react";
import { field } from "../ui.tsx";

export type JobOption = { id: string; name: string; department: string };
type Picked = { roleId: string; rate: string };
const DEFAULT_RATE = "10.00"; // starting hourly pay for a newly ticked job

// Jobs and hourly rates for one person: every job is listed, tick the ones they do. Sent to the server as JSON in a hidden "jobs" field.
export function JobsEditor({ options, initial }: { options: JobOption[]; initial?: { roleId: string; rateCents: number; isPrimary: boolean }[] }) {
  // In the order they were ticked: with no main job marked, the first ticked is the main one.
  const [picked, setPicked] = useState<Picked[]>(() => (initial ?? []).map((j) => ({ roleId: j.roleId, rate: (j.rateCents / 100).toFixed(2) })));
  const [main, setMain] = useState(initial?.find((j) => j.isPrimary)?.roleId ?? null);
  const primary = picked.some((p) => p.roleId === main) ? main : picked[0]?.roleId;
  const depts = [...new Set(options.map((o) => o.department))];
  // A job unticked and ticked again gets its rate back; DEFAULT_RATE only for a job that never had one.
  const rates = useRef(new Map(picked.map((p) => [p.roleId, p.rate])));
  const toggle = (id: string, on: boolean) => setPicked((ps) => (on ? [...ps, { roleId: id, rate: rates.current.get(id) ?? DEFAULT_RATE }] : ps.filter((p) => p.roleId !== id)));
  const setRate = (id: string, rate: string) => { rates.current.set(id, rate); setPicked((ps) => ps.map((p) => (p.roleId === id ? { ...p, rate } : p))); };

  return (
    <fieldset className="grid gap-3">
      <legend className="mb-1 text-sm font-semibold">Jobs and hourly pay</legend>
      <input type="hidden" name="jobs" value={JSON.stringify(picked.map(({ roleId, rate }) => ({ roleId, rate, isPrimary: roleId === primary })))} />
      {depts.map((d) => (
        <div key={d} className="grid gap-1.5">
          {depts.length > 1 && <p className="text-xs font-semibold tracking-wide text-ink-2 uppercase">{d}</p>}
          {options.filter((o) => o.department === d).map((o) => {
            const p = picked.find((x) => x.roleId === o.id);
            return (
              <div key={o.id} className="flex min-h-10 flex-wrap items-center gap-x-4 gap-y-1">
                <label className="flex min-w-56 items-center gap-2"><input type="checkbox" checked={!!p} onChange={(e) => toggle(o.id, e.target.checked)} className="size-4 accent-pine" />{o.name}</label>
                {p && (
                  <span className="flex items-center gap-1">$
                    <input aria-label={`Hourly rate for ${o.name}`} inputMode="decimal" value={p.rate} onChange={(e) => setRate(o.id, e.target.value)} placeholder="10.00" className={`${field} w-24`} />/h
                  </span>
                )}
                {p && picked.length > 1 && (
                  <label className="flex items-center gap-1.5 text-sm">
                    <input type="radio" name="primary-job" aria-label={`Main job: ${o.name}`} checked={primary === o.id} onChange={() => setMain(o.id)} />Main job
                  </label>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </fieldset>
  );
}
