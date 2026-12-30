"use client";
import { useActionState, useState } from "react";
import { addDepartmentAction, addJobAction, removeDepartmentAction, removeJobAction, updateDepartmentAction, updateJobAction } from "../admin-actions.ts";
import { danger, Feedback, field, keep, link, primary, secondary } from "../ui.tsx";

// Short one-field forms: React clears them after each submit, ready for the next one.
export function AddDepartment() {
  const [state, action, pending] = useActionState(addDepartmentAction, null);
  return (
    <form action={action} className="mt-8 flex flex-wrap items-end gap-2">
      <label className="grid gap-1 text-sm font-semibold">New department<input name="name" required placeholder="e.g. Kitchen" className={field} /></label>
      <button disabled={pending} className={primary}>Add department</button>
      <div className="w-full"><Feedback state={state} /></div>
    </form>
  );
}

export function AddJob({ departmentId, department }: { departmentId: string; department: string }) {
  const [state, action, pending] = useActionState(addJobAction, null);
  return (
    <form action={action} className="mt-3 flex flex-wrap items-center gap-2">
      <input type="hidden" name="departmentId" value={departmentId} />
      <input name="name" required aria-label={`New job in ${department}`} placeholder="New job, e.g. Front desk agent" className={`${field} w-72`} />
      <button disabled={pending} className={secondary}>Add job</button>
      <div className="w-full"><Feedback state={state} /></div>
    </form>
  );
}

// A department or job: rename, remove, or bring back a removed one. The page keys it by name+active, so it resets after a change.
export function Item({ kind, id, name, active, heading }: { kind: "department" | "job"; id: string; name: string; active: boolean; heading?: boolean }) {
  const update = kind === "department" ? updateDepartmentAction : updateJobAction;
  const [state, action, pending] = useActionState(update, null);
  const [removed, remove, removing] = useActionState(kind === "department" ? removeDepartmentAction : removeJobAction, null);
  const [mode, setMode] = useState<"" | "rename" | "remove">("");
  if (mode === "rename") return (
    <form onSubmit={keep(action)} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="id" value={id} />
      <input name="name" required defaultValue={name} aria-label={`Rename ${name}`} className={field} />
      <button disabled={pending} className={primary}>Save</button>
      <button type="button" onClick={() => setMode("")} data-leave className="px-2 text-ink-2">Cancel</button>
      <div className="w-full"><Feedback state={state} /></div>
    </form>
  );
  if (mode === "remove") return (
    <form onSubmit={keep(remove)} data-no-confirm className="flex flex-wrap items-center gap-2">{/* the question is this form */}
      <input type="hidden" name="id" value={id} />
      <span>Remove <strong>{name}</strong>{kind === "department" && " and its jobs"}? Past hours keep the name.</span>
      <button disabled={removing} className={danger}>Yes, remove</button>
      <button type="button" onClick={() => setMode("")} className="px-2 text-ink-2">Cancel</button>
      <div className="w-full"><Feedback state={removed} /></div>
    </form>
  );
  return (
    <form onSubmit={keep(action)} className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="id" value={id} />
      <span className={heading ? "text-lg font-bold" : ""}>{name}</span>
      {active ? (
        <>
          <button type="button" onClick={() => setMode("rename")} className={link} aria-label={`Rename ${name}`}>Rename</button>
          <button type="button" onClick={() => setMode("remove")} className={`${link} text-alarm!`} aria-label={`Remove ${name}`}>Remove</button>
        </>
      ) : (
        <>
          <input type="hidden" name="active" value="1" />
          <button disabled={pending} className={link} aria-label={`Bring back ${name}`}>Bring back</button>
        </>
      )}
      <Feedback state={state?.ok ? null : state} />
    </form>
  );
}
