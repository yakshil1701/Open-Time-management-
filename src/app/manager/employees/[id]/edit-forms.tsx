"use client";
import { useActionState, useState } from "react";
import { deleteEmployeeAction, resetPinAction, restoreEmployeeAction, saveEmployeeAction } from "../../admin-actions.ts";
import { LocationField, danger, Feedback, Field, field, keep, PinNotice, primary, secondary, TypeField, type WorkerTypeOption } from "../../ui.tsx";
import { JobsEditor, type JobOption } from "../jobs-editor.tsx";

type E = { id: string; firstName: string; lastName: string; payrollId: string | null; phone: string | null; email: string | null; weeklyLimitMinutes: number; locationId: string | null; workerTypeId: string | null };

type Jobs = { roleId: string; rateCents: number; isPrimary: boolean }[];

// Details, jobs and pay: one form, one Save, saved together.
export function EditForm({ e, locations, types, options, jobs }: { e: E; locations: { id: string; name: string }[]; types: WorkerTypeOption[]; options: JobOption[]; jobs: Jobs }) {
  const [state, action, pending] = useActionState(saveEmployeeAction, null);
  const [type, setType] = useState(types.find((t) => t.id === e.workerTypeId));
  return (
    <form onSubmit={keep(action)} className="grid gap-4">
      <input type="hidden" name="id" value={e.id} />
      <div className="grid grid-cols-2 gap-4">
        <Field label="First name"><input name="firstName" required defaultValue={e.firstName} className={field} /></Field>
        <Field label="Last name"><input name="lastName" required defaultValue={e.lastName} className={field} /></Field>
        <TypeField types={types} value={e.workerTypeId} onChange={setType} />
        <LocationField locations={locations} value={e.locationId} />
        <Field label="Google email" hint="They sign in with it to see their schedule and hours."><input name="email" type="email" defaultValue={e.email ?? ""} autoComplete="off" className={field} /></Field>
        <Field label="Weekly hour limit" hint="You're warned when a schedule goes over."><input name="weeklyHours" type="number" min={1} max={60} step="0.5" required defaultValue={e.weeklyLimitMinutes / 60} className={field} /></Field>
        <Field label={type?.idLabel ?? "ID"}><input name="payrollId" defaultValue={e.payrollId ?? ""} className={field} /></Field>
        <Field label="Phone"><input name="phone" type="tel" defaultValue={e.phone ?? ""} className={field} /></Field>
      </div>
      <h2 className="mt-4 text-lg font-bold">Jobs and pay</h2>
      <JobsEditor options={options} initial={jobs} />
      <p className="text-sm text-ink-2">Payroll uses the rate set here for every download, earlier months too. Hours already worked keep their job.</p>
      <Feedback state={state} />
      <button disabled={pending} className={`${primary} w-fit`}>Save changes</button>
    </form>
  );
}

export function PinForm({ id, name }: { id: string; name: string }) {
  const [state, action, pending] = useActionState(resetPinAction, null);
  if (state?.ok && state.pin) return <PinNotice name={name} pin={state.pin} />;
  return (
    <form onSubmit={keep(action)} className="flex flex-wrap items-end gap-3">
      <input type="hidden" name="id" value={id} />
      <Field label="New PIN (optional)" hint="Blank: one is made for you.">
        <input name="pin" inputMode="numeric" pattern="\d{4,6}" maxLength={6} className={`${field} w-32`} />
      </Field>
      <button disabled={pending} className={secondary}>Give a new PIN</button>
      <div className="w-full"><Feedback state={state} /></div>
    </form>
  );
}

export function DeleteForm({ id, name }: { id: string; name: string }) {
  const [state, action, pending] = useActionState(deleteEmployeeAction, null);
  const [asking, setAsking] = useState(false);
  if (!asking) return <button type="button" onClick={() => setAsking(true)} className={danger}>Delete person</button>;
  return (
    <form onSubmit={keep(action)} data-no-confirm className="grid gap-3">{/* asked just above */}
      <input type="hidden" name="id" value={id} />
      <p className="font-semibold">Delete {name}?</p>
      <div className="flex gap-2">
        <button disabled={pending} className={danger}>Yes, delete</button>
        <button type="button" onClick={() => setAsking(false)} className={secondary}>Cancel</button>
      </div>
      <Feedback state={state} />
    </form>
  );
}

export function RestoreForm({ id }: { id: string }) {
  const [state, action, pending] = useActionState(restoreEmployeeAction, null);
  return (
    <form onSubmit={keep(action)} className="grid gap-3">
      <input type="hidden" name="id" value={id} />
      <p className="text-ink-2">Their PIN will work again. Add their Google email again to give them the employee portal.</p>
      <Feedback state={state} />
      <button disabled={pending} className={`${primary} w-fit`}>Restore person</button>
    </form>
  );
}
