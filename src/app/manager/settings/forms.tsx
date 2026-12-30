"use client";
import { useActionState, useState, useTransition } from "react";
import { removeWorkerTypeAction, saveSettingsAction, saveWorkerTypeAction } from "../admin-actions.ts";
import { Feedback, Field, field, keep, link, primary, type FormState } from "../ui.tsx";
import type { Settings } from "@/lib/settings.ts";
import { US_TIMEZONES } from "../../setup/setup-form.tsx";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const h = (min: number | null) => (min === null ? "" : String(+(min / 60).toFixed(2)));
const box = "mt-6 grid gap-4 glass rounded-2xl p-5";
const num = `${field} w-28`;

// Locations, worker types and the organization's rules: one form, one Save. Read access (level 1): shown, nothing can be changed.
// `was`: how the page shows each part, sent along so a Save never undoes someone else's newer change (admin.saveSettingsPage).
export function SettingsForm({ name, timezone, s, locations, types, following, level, was }: {
  name: string; timezone: string; s: Settings; locations: Location[]; types: (WorkerType & { was: string })[]; following: Record<string, number>; level: number; was: string;
}) {
  const [state, action, pending] = useActionState(saveSettingsAction, null);
  const [daily, setDaily] = useState(s.dailyOvertimeAfterMinutes !== null);
  const [moving, setMoving] = useState(0), [answered, setAnswered] = useState(state);
  if (answered !== state) { setAnswered(state); if (state?.ok) setMoving(0); } // saved: the limits shown are the new usual ones
  const zones = US_TIMEZONES.some(([z]) => z === timezone) ? US_TIMEZONES : [[timezone, timezone] as const, ...US_TIMEZONES];
  // People whose weekly limit this Save also changes: their type's usual limit was changed, with "change it for them" ticked.
  const count = (f: HTMLFormElement) => types.reduce((n, t) => {
    const hours = f.elements.namedItem(`type.${t.id}.weeklyHours`) as HTMLInputElement | null, apply = f.elements.namedItem(`type.${t.id}.apply`) as HTMLInputElement | null;
    return apply?.checked && hours && Math.round(Number(hours.value) * 60) !== t.defaultWeeklyLimitMinutes ? n + (following[t.id] ?? 0) : n;
  }, 0);

  return (
    <form onSubmit={keep(action)} onChange={(e) => setMoving(count(e.currentTarget))}
      data-confirm={moving ? `Save settings? This also changes the weekly limit for ${moving === 1 ? "1 person" : `${moving} people`}.` : undefined}>
      <input type="hidden" name="organization.was" value={was} />
      <fieldset disabled={level < 2} className="m-0 min-w-0 border-0 p-0">
      <section className="mt-6">
        <h2 className="text-xl font-bold">Locations</h2>
        <p className="mt-1 text-ink-2">Each person belongs to one location, and can still work a shift at another.</p>
        <ul className="mt-3 divide-y divide-line glass rounded-2xl">
          {locations.map((c) => <LocationRow key={c.id} c={c} />)}
          {level >= 2 && <LocationRow key={`new-${locations.length}`} c={null} />}
        </ul>
      </section>
      <section className="mt-10">
        <h2 className="text-xl font-bold">Worker types</h2>
        <p className="mt-1 text-ink-2">The kinds of people who use the clock: employees, security guards, contractors. Each person has one type. A type someone has had is turned off instead of removed, so their records keep it. External types (agency staff, for example) only clock in and out with a photo: no schedule, no portal, not in the payroll file.</p>
        <ul className="mt-3 divide-y divide-line glass rounded-2xl">
          {types.map((t) => <WorkerTypeRow key={`${t.id}-${t.active}-${t.name}`} t={t} following={following[t.id] ?? 0} level={level} />)}
          {level >= 2 && <WorkerTypeRow key={`new-${types.length}`} t={null} following={0} level={level} />}
        </ul>
      </section>

      <section className={box}>
        <h2 className="text-lg font-bold">Organization</h2>
        <div className="flex flex-wrap gap-4">
          <Field label="Organization name"><input name="name" required defaultValue={name} className={`${field} w-72`} /></Field>
          <Field label="Time zone" hint="Changing it moves which day late-night punches fall on.">
            <select name="timezone" defaultValue={timezone} className={field}>{zones.map(([z, l]) => <option key={z} value={z}>{l}</option>)}</select>
          </Field>
        </div>
      </section>

      <section className={box}>
        <h2 className="text-lg font-bold">Weeks</h2>
        <Field label="Week starts on" hint="Week totals, the weekly hour limit and overtime count from this day.">
          <select name="workweekStartDay" defaultValue={s.workweekStartDay} className={`${field} w-48`}>{DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select>
        </Field>
      </section>

      <section className={box}>
        <h2 className="text-lg font-bold">Overtime</h2>
        <Field label="Weekly overtime after (hours)" hint="Federal rule: 40.">
          <input name="weeklyOvertimeAfterHours" type="number" min={1} step="0.25" required defaultValue={h(s.weeklyOvertimeAfterMinutes)} className={num} />
        </Field>
        <label className="flex items-center gap-2 font-semibold">
          <input type="checkbox" name="dailyOvertime" checked={daily} onChange={(e) => setDaily(e.target.checked)} /> Daily overtime
        </label>
        {daily && (
          <div className="flex flex-wrap gap-4 border-l-2 border-flag pl-4">
            <p className="w-full text-sm text-flag">Only some states require this (California, for example). Check with your payroll provider before turning it on.</p>
            <Field label="Daily overtime after (hours)"><input name="dailyOvertimeAfterHours" type="number" min={1} step="0.25" required defaultValue={h(s.dailyOvertimeAfterMinutes ?? 480)} className={num} /></Field>
            <Field label="Double time after (hours)" hint="Blank for none."><input name="dailyDoubleTimeAfterHours" type="number" min={1} step="0.25" defaultValue={h(s.dailyDoubleTimeAfterMinutes)} className={num} /></Field>
          </div>
        )}
      </section>

      <section className={box}>
        <h2 className="text-lg font-bold">Rounding</h2>
        <Field label="Round punches to" hint="Rounds up as often as down.">
          <select name="roundingMinutes" defaultValue={s.roundingMinutes} className={`${field} w-64`}>
            <option value={0}>Exact minute (no rounding)</option>
            {[5, 6, 10, 15].map((m) => <option key={m} value={m}>Nearest {m} minutes</option>)}
          </select>
        </Field>
      </section>

      <section className={box}>
        <h2 className="text-lg font-bold">Alerts and kiosk</h2>
        <div className="flex flex-wrap gap-4">
          <Field label="Flag shifts longer than (hours)"><input name="longShiftHours" type="number" min={1} step="0.25" required defaultValue={h(s.longShiftMinutes)} className={num} /></Field>
          <Field label="Alert managers after (hours on shift)"><input name="alertAfterHours" type="number" min={1} step="0.25" required defaultValue={h(s.alertAfterMinutes)} className={num} /></Field>
          <Field label="Clock out automatically after (hours)" hint="Always flagged; pays nothing until fixed."><input name="autoClockOutHours" type="number" min={1} step="0.25" required defaultValue={h(s.autoClockOutMinutes)} className={num} /></Field>
          <Field label="Keep punch photos (days)"><input name="photoRetentionDays" type="number" min={1} required defaultValue={s.photoRetentionDays} className={num} /></Field>
        </div>
      </section>

      <section className={box}>
        <h2 className="text-lg font-bold">Kiosk screensaver</h2>
        <label className="flex items-center gap-2">
          <input type="checkbox" name="screensaver" defaultChecked={s.screensaver} className="size-4 accent-pine" /> Fill the screen with the logo when nobody is using the kiosk
        </label>
        <Field label="Start after (seconds without a touch)" hint="15 to 3600. Touching the screen brings the kiosk back. Every kiosk picks up a change within about a minute.">
          <input name="screensaverAfterSeconds" type="number" min={15} max={3600} required defaultValue={s.screensaverAfterSeconds} className={num} />
        </Field>
      </section>

      </fieldset>
      {level >= 2 && (
        <div className="glass sticky bottom-3 mt-6 flex items-center gap-4 rounded-2xl px-5 py-3">
          <button disabled={pending} className={primary}>Save settings</button>
          <Feedback state={state} />
        </div>
      )}
    </form>
  );
}

type Location = { id: string; name: string };
type WorkerType = { id: string; name: string; idLabel: string; defaultWeeklyLimitMinutes: number; portalAccess: boolean; inPayExport: boolean; external?: boolean; active: boolean };

// One location's name. A null location is the empty row to add one (left blank, nothing is added).
function LocationRow({ c }: { c: Location | null }) {
  const label = c ? c.name : "new location";
  return (
    <li className="px-5 py-3">
      <div role="group" aria-label={c ? `Location ${c.name}` : "Add a location"}>
        {c && <input type="hidden" name={`location.${c.id}.was`} value={c.name} />}
        <Field label={c ? "Location" : "New location"}>
          <input name={`location.${c?.id ?? "new"}`} required={!!c} maxLength={60} defaultValue={c?.name} className={`${field} w-56`} aria-label={`Name of ${label}`} />
        </Field>
      </div>
    </li>
  );
}

// One kind of worker (Employee, Security guard...). A null type is the empty row to add one (left blank, nothing is added).
// Its fields are saved with the whole form; Turn off and Remove act at once (each asks first). `following`: how many people
// have its usual weekly limit now.
function WorkerTypeRow({ t, following, level }: { t: (WorkerType & { was: string }) | null; following: number; level: number }) {
  const [state, setState] = useState<FormState>(null);
  const [pending, start] = useTransition();
  const label = t ? t.name : "new worker type", n = (f: string) => `type.${t?.id ?? "new"}.${f}`;
  const send = (act: (s: FormState, d: FormData) => Promise<FormState>, fields: Record<string, string | false | undefined>) => start(async () => {
    const d = new FormData();
    for (const [k, v] of Object.entries(fields)) if (v) d.set(k, v);
    setState(await act(null, d));
  });
  return (
    <li className="px-5 py-3">
      <div role="group" className="flex flex-wrap items-end gap-3" aria-label={t ? `Worker type ${t.name}` : "Add a worker type"}>
        {t && <input type="hidden" name={n("was")} value={t.was} />}
        <Field label={t ? "Worker type" : "New worker type"}>
          <input name={n("name")} required={!!t} maxLength={60} defaultValue={t?.name} placeholder={t ? undefined : "Security guard"} className={`${field} w-52`} aria-label={`Name of ${label}`} />
        </Field>
        <Field label="Their ID is called">
          <input name={n("idLabel")} maxLength={30} defaultValue={t?.idLabel ?? "Employee ID"} className={`${field} w-36`} aria-label={`ID name for ${label}`} />
        </Field>
        <Field label="Usual weekly limit (hours)">
          <input name={n("weeklyHours")} type="number" min={1} max={60} step="0.5" required defaultValue={t ? t.defaultWeeklyLimitMinutes / 60 : 40} className={`${field} w-24`} aria-label={`Usual weekly limit for ${label}`} />
        </Field>
        <label className="flex h-10 items-center gap-2 text-sm font-semibold">
          <input type="checkbox" name={n("portalAccess")} defaultChecked={t?.portalAccess ?? false} /> Can sign in to see their schedule
        </label>
        <label className="flex h-10 items-center gap-2 text-sm font-semibold">
          <input type="checkbox" name={n("inPayExport")} defaultChecked={t?.inPayExport ?? true} /> In the payroll Excel file
        </label>
        <label className="flex h-10 items-center gap-2 text-sm font-semibold">
          <input type="checkbox" name={n("external")} defaultChecked={t?.external ?? false} /> External: clock in and out with a photo only
        </label>
        {t && !t.active && <span className="h-10 content-center text-sm font-semibold text-ink-2">Turned off</span>}
        {t && following > 0 && (
          <label className="flex w-full items-center gap-2 text-sm">
            <input type="checkbox" name={n("apply")} defaultChecked />
            If the usual weekly limit changes, change it for the {following === 1 ? "person" : `${following} people`} of this type who have it now too
          </label>
        )}
      </div>
      {t && level >= 2 && (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <button type="button" disabled={pending} className={link} data-confirm={t.active ? `Turn off ${t.name}? Nobody new can be given it until it's turned back on.` : undefined}
            onClick={() => send(saveWorkerTypeAction, { id: t.id, name: t.name, idLabel: t.idLabel, weeklyHours: String(t.defaultWeeklyLimitMinutes / 60), active: t.active ? "0" : "1",
              portalAccess: t.portalAccess && "on", inPayExport: t.inPayExport && "on", external: t.external && "on" })}>{t.active ? "Turn off" : "Turn on"}</button>
          {t.active && level >= 3 && (
            <button type="button" disabled={pending} className={link} aria-label={`Remove ${t.name}`} onClick={() => send(removeWorkerTypeAction, { id: t.id })}
              data-confirm={`Remove ${t.name}? If nobody ever had it, it's deleted for good; otherwise it's only turned off.`}>Remove</button>
          )}
          <Feedback state={state} />
        </div>
      )}
    </li>
  );
}
