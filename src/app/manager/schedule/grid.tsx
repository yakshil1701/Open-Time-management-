"use client";
import { useActionState, useRef, useState, useTransition, type FormEvent } from "react";
import type { ScheduleView } from "@/server/schedule.ts";
import { plusDays } from "@/lib/hours.ts";
import { clock, day, groupByType } from "@/lib/format.ts";
import { danger, Feedback, Field, field, keep, primary, secondary, TypedOptions, type FormState } from "../ui.tsx";
import { copyWeekAction, deleteShiftAction, saveShiftAction } from "./actions.ts";

type Person = ScheduleView["people"][number];
type Shift = Person["shifts"][number];
type Open = { person: Person | null; date: string; shift: Shift | null };
// With two or more locations, each shift says where it is: a person can work at any location.
const where = (view: ScheduleView, x: Shift) => (view.locations.length > 1 && x.location ? ` at ${x.location}` : "");
const hours = (min: number) => `${+(min / 60).toFixed(2)}h`;
const shiftClass = "rounded-xl border px-1.5 py-1 text-left hover:brightness-95 disabled:hover:brightness-100";

// Ten clearly different job colors: a soft background with dark text and border, readable on the glass.
// ponytail: a job's color is its place in the job list by id, so an 11th job shares the 1st one's color, and a new job can shift
// the colors of jobs listed after it. A color field per job if that ever matters.
const PALETTE = [["#d7f0e8", "#0f5a4b"], ["#dce7fb", "#1d4b8f"], ["#fbefcf", "#6f4b00"], ["#fbe0e4", "#8b2035"], ["#ebe2fa", "#4f2d8c"],
  ["#e1f2d3", "#365f12"], ["#fde3d0", "#853a0a"], ["#d5eff6", "#11586c"], ["#f7dcef", "#7f1f5b"], ["#ebeadb", "#545012"]];
const colorOf = (view: ScheduleView, roleId: string) => PALETTE[Math.max(0, view.jobs.findIndex((j) => j.id === roleId)) % PALETTE.length];
const jobStyle = (view: ScheduleView, roleId: string) => { const [bg, fg] = colorOf(view, roleId); return { background: bg, borderColor: fg }; };
const Online = () => <span className="ml-1 rounded-full bg-white/90 px-1.5 text-[11px] font-semibold text-pine">Online</span>;

// Which color is which job, for the jobs on screen.
export function JobLegend({ view }: { view: ScheduleView }) {
  const shown = new Set(view.people.flatMap((s) => s.shifts.map((x) => x.roleId)));
  const jobs = view.jobs.filter((j) => shown.has(j.id));
  if (!jobs.length) return null;
  return (
    <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-sm" aria-label="Job colors">
      {jobs.map((j) => (
        <li key={j.id} className="flex items-center gap-1.5"><span aria-hidden className="size-3.5 rounded border" style={jobStyle(view, j.id)} />{j.name}</li>
      ))}
    </ul>
  );
}

// The dialog for adding and editing shifts, shared by the week and month views.
function useShiftDialog(view: ScheduleView) {
  const [open, setOpen] = useState<Open | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const show = (o: Open) => { setOpen(o); dialog.current?.showModal(); };
  const element = (
    <dialog ref={dialog} aria-label={open?.shift ? "Edit shift" : "Add a shift"} onClose={() => setOpen(null)}
      className="m-auto w-full max-w-md glass-pop rounded-3xl p-6 text-ink backdrop:bg-ink/30 backdrop:backdrop-blur-sm">
      {open && <ShiftForm key={`${open.person?.id}-${open.date}-${open.shift?.id}`} open={open} view={view} done={() => dialog.current?.close()} />}
    </dialog>
  );
  return { show, element };
}

export function WeekGrid({ view, grouped }: { view: ScheduleView; grouped: boolean }) {
  const { show, element } = useShiftDialog(view);
  const cell = "border-b border-l border-line p-1.5 align-top";
  return (
    <>
      {view.choices.length > 0 && (
        <button type="button" onClick={() => show({ person: null, date: view.start, shift: null })} className={`${secondary} mt-4 print:hidden`}>Add a shift</button>
      )}
      <div className="mt-4 overflow-x-auto glass rounded-2xl print:overflow-visible">
        <table className="w-full min-w-[58rem] table-fixed border-separate border-spacing-0 text-left text-sm print:min-w-0">
          <thead>
            <tr className="text-ink-2">
              <th className="w-44 border-b border-line px-3 py-2 font-semibold">Person</th>
              {view.days.map((d) => <th key={d} className="border-b border-l border-line px-2 py-2 font-semibold">{day(d)}</th>)}
              <th className="w-24 border-b border-l border-line px-2 py-2 font-semibold">Total</th>
            </tr>
          </thead>
          {groupByType(view.people, grouped).map((g) => <tbody key={g.type}>
            {g.type && <tr><th scope="rowgroup" colSpan={view.days.length + 2} className="border-b border-line bg-pine/5 px-3 py-2 text-[15px] font-semibold">{g.type} <span className="font-normal text-ink-2">({g.rows.length})</span></th></tr>}
            {g.rows.map((s) => (
              <tr key={s.id} data-testid={`row-${s.name}`}>
                <th scope="row" className="border-b border-line px-3 py-2 align-top text-[15px] font-semibold">
                  {s.name}{!s.active && <span className="font-normal text-ink-2"> (past)</span>}
                  <span className="block text-xs font-normal text-ink-2">{s.location}</span>
                </th>
                {view.days.map((d) => (
                  <td key={d} className={cell}>
                    <div className="grid gap-1">
                      {s.shifts.filter((x) => x.date === d).map((x) => (
                        <button key={x.id} type="button" disabled={!s.active} onClick={() => show({ person: s, date: d, shift: x })} style={jobStyle(view, x.roleId)}
                          aria-label={`Edit ${s.name}, ${day(d)}, ${clock(x.startAt, view.timezone)} to ${clock(x.endAt, view.timezone)}${where(view, x)}${x.online ? ", online" : ""}`} className={shiftClass}>
                          <span className="block text-[13px] leading-tight font-semibold tabular-nums"><span className="whitespace-nowrap">{clock(x.startAt, view.timezone)} to</span> <span className="whitespace-nowrap">{clock(x.endAt, view.timezone)}</span>{x.online && <Online />}</span>
                          <span className="mt-0.5 block text-xs leading-tight" style={{ color: colorOf(view, x.roleId)[1] }}>{view.locations.length > 1 && x.location && <span className="font-semibold text-ink">{x.location} </span>}{x.job}{x.note && `: ${x.note}`}</span>
                        </button>
                      ))}
                      {s.active && s.jobs.length > 0 && (
                        <button type="button" onClick={() => show({ person: s, date: d, shift: null })} aria-label={`Add a shift for ${s.name} on ${day(d)}`}
                          className="rounded-md py-1 text-center font-semibold text-ink-2 hover:bg-pine/5 print:hidden">+</button>
                      )}
                    </div>
                  </td>
                ))}
                <td className={`${cell} px-2 tabular-nums ${s.over ? "font-bold text-alarm" : ""}`}>{hours(s.minutes)} <span className="block font-normal text-ink-2">of {hours(s.limit)}</span></td>
              </tr>
            ))}
          </tbody>)}
        </table>
      </div>
      {element}
    </>
  );
}

// A month as a wall calendar: each day lists its shifts by person. Click a shift to edit it, + to add one.
export function MonthGrid({ view }: { view: ScheduleView }) {
  const { show, element } = useShiftDialog(view);
  const shifts = view.people.flatMap((s) => s.shifts.map((x) => ({ ...x, person: s })));
  const only = view.people.length === 1 ? view.people[0] : null; // filtered to one person: + adds for them
  const canAdd = view.choices.length > 0;
  return (
    <>
      <div className="mt-4 overflow-x-auto glass rounded-2xl print:overflow-visible">
        <div className="grid min-w-[58rem] grid-cols-7 text-sm print:min-w-0" role="grid" aria-label="Month">
          {view.days.slice(0, 7).map((d) => <div key={d} role="columnheader" className="border-b border-line px-2 py-2 font-semibold text-ink-2">{day(d).slice(0, 3)}</div>)}
          {view.days.map((d, i) => {
            const inMonth = d >= view.start && d <= view.end;
            return (
              <div key={d} role="gridcell" data-testid={`day-${d}`} className={`min-h-28 border-b border-line p-1.5 ${i % 7 ? "border-l" : ""} ${inMonth ? "" : "bg-paper/60 text-ink-2"}`}>
                <div className="flex items-center justify-between">
                  <span className="font-semibold">{Number(d.slice(8))}</span>
                  {inMonth && canAdd && (
                    <button type="button" onClick={() => show({ person: only?.active ? only : null, date: d, shift: null })} aria-label={`Add a shift on ${day(d)}`}
                      className="rounded-md px-2 font-semibold text-ink-2 hover:bg-pine/5 print:hidden">+</button>
                  )}
                </div>
                <div className="mt-1 grid gap-1">
                  {shifts.filter((x) => x.date === d).map((x) => (
                    <button key={x.id} type="button" disabled={!x.person.active} onClick={() => show({ person: x.person, date: d, shift: x })} style={jobStyle(view, x.roleId)}
                      aria-label={`Edit ${x.person.name}, ${day(d)}, ${clock(x.startAt, view.timezone)} to ${clock(x.endAt, view.timezone)}${where(view, x)}${x.online ? ", online" : ""}`} className={shiftClass}>
                      <span className="block text-xs leading-tight font-semibold">{x.person.name}{x.online && <Online />}</span>
                      <span className="block text-xs leading-tight tabular-nums">{clock(x.startAt, view.timezone)} to {clock(x.endAt, view.timezone)}</span>
                      {view.locations.length > 1 && x.location && <span className="block text-xs leading-tight text-ink-2">{x.location}</span>}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {element}
    </>
  );
}

const REPEAT_LABEL = { none: "Does not repeat", weekly: "Every week", biweekly: "Every 2 weeks" } as const;

function ShiftForm({ open, view, done }: { open: Open; view: ScheduleView; done: () => void }) {
  const { shift } = open;
  const choices = view.choices;
  // A new shift can be for several people at once: one shift each.
  const [ids, setIds] = useState<string[]>(open.person ? [open.person.id] : []);
  // Where they work this shift: the shift's location, else the location being viewed, else the person's own.
  const [locationId, setLocationId] = useState(shift?.locationId ?? view.locationId ?? open.person?.locationId ?? "");
  const [date, setDate] = useState(open.date);
  const [repeat, setRepeat] = useState<keyof typeof REPEAT_LABEL>("none");
  const [state, setState] = useState<FormState>(null);
  const [pending, start] = useTransition();
  const picked = choices.filter((s) => ids.includes(s.id));
  const person = picked.length === 1 ? picked[0] : picked.length ? null : open.person;
  const jobs = person?.jobs ?? []; // one person; several get a job each, below
  const tick = (id: string, on: boolean) => {
    const next = on ? [...ids, id] : ids.filter((x) => x !== id);
    setIds(next);
    // One person: their own location. Several: picked for them all (unless a location is being viewed).
    if (!view.locationId) setLocationId(next.length === 1 ? choices.find((c) => c.id === next[0])?.locationId ?? "" : "");
  };

  const send = (action: (d: FormData) => Promise<FormState>, d: FormData) => start(async () => {
    const r = await action(d);
    if (r?.ok) done(); else setState(r);
  });
  const submit = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); send(saveShiftAction, new FormData(e.currentTarget)); };
  const remove = () => { const d = new FormData(); d.set("id", shift!.id); send(deleteShiftAction, d); };
  return (
    <form onSubmit={submit} className="grid gap-4">
      <h2 className="text-xl font-bold">{shift ? "Edit shift" : "Add a shift"}</h2>
      <input type="hidden" name="id" value={shift?.id ?? ""} />
      {open.person ? (
        <><p className="-mt-2 font-semibold">{open.person.name}</p><input type="hidden" name="employeeId" value={open.person.id} /></>
      ) : (
        <fieldset className="grid gap-1 text-sm">
          <legend className="mb-1 font-semibold">People</legend>
          <div className="grid max-h-48 gap-1 overflow-y-auto rounded-xl border border-line bg-white/80 p-2">
            <TypedOptions options={choices}>{(s) => (
              <label className="flex items-center gap-2">
                <input type="checkbox" name="employeeId" value={s.id} checked={ids.includes(s.id)} onChange={(e) => tick(s.id, e.target.checked)} className="size-4 accent-pine" />
                {s.name}{s.location && <span className="text-ink-2">, {s.location}</span>}
              </label>
            )}</TypedOptions>
          </div>
          {picked.length > 1 && <span className="text-ink-2">{picked.length} people: one shift each.</span>}
        </fieldset>
      )}
      {view.locations.length > 0 && (
        <Field label="Location" hint={person?.location && locationId !== person.locationId ? `${person.name.split(" ")[0]} is usually at ${person.location}.` : undefined}>
          <select name="locationId" required value={locationId} onChange={(e) => setLocationId(e.target.value)} className={field}>
            <option value="" disabled>Pick a location</option>
            {view.locations.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
      )}
      <Field label="Date">
        <input name="date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} className={field} />
      </Field>
      {picked.length > 1 ? (
        // Several people: each works their own job, their main one by default (main jobs come first).
        <fieldset className="grid gap-2 text-sm">
          <legend className="mb-1 font-semibold">Job for each person</legend>
          {picked.map((s) => (
            <div key={s.id} className="flex items-center justify-between gap-3">
              <span className="font-semibold">{s.name}</span>
              <select name={`roleId.${s.id}`} aria-label={`Job for ${s.name}`} defaultValue={s.jobs[0]?.id} className={`${field} w-56`}>
                {s.jobs.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
              </select>
            </div>
          ))}
        </fieldset>
      ) : (
        <Field label="Job">
          <select key={person?.id} name="roleId" defaultValue={shift?.roleId ?? jobs[0]?.id} className={field}>
            {/* A shift whose job they no longer have keeps it as a choice, so saving never switches it silently (the server then says why it can't be kept). */}
            {shift && !jobs.some((j) => j.id === shift.roleId) && <option value={shift.roleId}>{shift.job} (no longer their job)</option>}
            {jobs.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
          </select>
        </Field>
      )}
      <div className="grid grid-cols-2 gap-4">
        <Field label="Start"><input name="start" type="time" required defaultValue={shift?.start} className={field} /></Field>
        <Field label="End" hint="Earlier than the start: ends the next morning."><input name="end" type="time" required defaultValue={shift?.end} className={field} /></Field>
      </div>
      <Field label="Note (optional)" hint="They see it."><input name="note" maxLength={200} defaultValue={shift?.note ?? ""} className={field} /></Field>
      <div className="grid gap-1 text-sm">
        <label className="flex items-center gap-2 font-semibold"><input type="checkbox" name="online" defaultChecked={shift?.online} className="size-4 accent-pine" />Online shift</label>
        <span className="text-ink-2">They clock in and out on their own page (with a photo), not at a kiosk.</span>
      </div>
      {!shift && (
        <div className="grid grid-cols-2 gap-4">
          <Field label="Repeat">
            <select name="repeat" value={repeat} onChange={(e) => setRepeat(e.target.value as keyof typeof REPEAT_LABEL)} className={field}>
              {Object.entries(REPEAT_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
          {repeat !== "none" && <Field label="Until"><input name="until" type="date" required defaultValue={plusDays(open.date, 7 * 15)} className={field} /></Field>}
        </div>
      )}
      <Feedback state={state} />
      <div className="flex items-center gap-2">
        <button disabled={pending} className={primary}>{picked.length > 1 ? `Save ${picked.length} shifts` : "Save shift"}</button>
        <button type="button" onClick={done} data-leave className={secondary}>Cancel</button>
        {shift && <button type="button" disabled={pending} onClick={remove} data-confirm="Delete this shift? This can't be undone." className={`${danger} ml-auto`}>Delete shift</button>}
      </div>
    </form>
  );
}

export function CopyWeek({ week, location }: { week: string; location: string[] }) {
  const [state, action, pending] = useActionState(copyWeekAction, null);
  return (
    <form onSubmit={keep(action)} data-confirm="Copy this week's shifts to next week?" className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="week" value={week} />
      {location.map((c) => <input key={c} type="hidden" name="location" value={c} />)}
      <button disabled={pending} className={`${secondary} whitespace-nowrap`}>Copy this week to next week</button>
      <Feedback state={state} />
    </form>
  );
}

export const PrintButton = () => <button type="button" onClick={() => window.print()} className={secondary}>Print</button>;
