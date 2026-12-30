"use client";
import Link from "next/link";
import { useActionState, useState } from "react";
import { createEmployeeAction } from "../../admin-actions.ts";
import { LocationField, Feedback, Field, field, keep, PinNotice, primary, TypeField, type WorkerTypeOption } from "../../ui.tsx";
import { JobsEditor, type JobOption } from "../jobs-editor.tsx";

// "Add another" mounts a fresh form (new key), which clears the last result and inputs.
type Location = { id: string; name: string };

export function NewEmployeeForm({ options, locations, types }: { options: JobOption[]; locations: Location[]; types: WorkerTypeOption[] }) {
  const [round, setRound] = useState(0);
  return <OneEmployee key={round} options={options} locations={locations} types={types} again={() => setRound((r) => r + 1)} />;
}

function OneEmployee({ options, locations, types, again }: { options: JobOption[]; locations: Location[]; types: WorkerTypeOption[]; again: () => void }) {
  const [state, action, pending] = useActionState(createEmployeeAction, null);
  // The picked type fills in its usual weekly limit and names the ID field. The oldest active type comes first.
  const [type, setType] = useState(types.filter((t) => t.active)[0] as WorkerTypeOption | undefined);
  if (state?.ok && state.pin && state.name) {
    return (
      <div className="mt-6 grid gap-4">
        <PinNotice name={state.name} pin={state.pin} />
        <div className="flex gap-4">
          <Link href={`/manager/employees/${state.id}`} className="text-pine underline underline-offset-2">Open {state.name}</Link>
          <button onClick={again} className="text-pine underline underline-offset-2">Add another</button>
        </div>
      </div>
    );
  }
  return (
    <form onSubmit={keep(action)} className="mt-6 grid gap-5">
      <div className="grid grid-cols-2 gap-4">
        <Field label="First name"><input name="firstName" required className={field} /></Field>
        <Field label="Last name"><input name="lastName" required className={field} /></Field>
        <TypeField types={types} value={type?.id} onChange={setType} />
        <LocationField locations={locations} />
        <Field label="Google email" hint="They sign in with it to see their schedule and hours."><input name="email" type="email" autoComplete="off" className={field} /></Field>
        <Field label="Weekly hour limit" hint="You're warned when a schedule goes over."><input key={type?.id} name="weeklyHours" type="number" min={1} max={60} step="0.5" required defaultValue={(type?.defaultWeeklyLimitMinutes ?? 1200) / 60} className={field} /></Field>
        <Field label={type?.idLabel ?? "ID"} hint="As in your own records."><input name="payrollId" className={field} /></Field>
        <Field label="Phone" hint="Optional."><input name="phone" type="tel" className={field} /></Field>
      </div>
      <JobsEditor options={options} />
      <Field label="PIN" hint="Leave blank and one will be made for you. 4 to 6 digits, no 1111 or 1234.">
        <input name="pin" inputMode="numeric" pattern="\d{4,6}" maxLength={6} className={`${field} w-32`} />
      </Field>
      <Feedback state={state} />
      <button disabled={pending} className={`${primary} w-fit`}>Add person</button>
    </form>
  );
}
