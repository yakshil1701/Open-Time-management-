"use client";
import { useActionState } from "react";
import { resolveRequestAction } from "../admin-actions.ts";
import { Feedback, field, keep, primary, secondary } from "../ui.tsx";

export function ResolveRequest({ id }: { id: string }) {
  const [state, action, pending] = useActionState(resolveRequestAction, null);
  return (
    <form onSubmit={keep(action)} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="id" value={id} />
      <label className="grid grow gap-1 text-sm font-semibold">
        Answer for them (required if nothing changes)
        <input name="note" maxLength={300} placeholder="e.g. Changed your clock-out to 3:45" className={`${field} w-full`} />
      </label>
      <button name="outcome" value="resolved" disabled={pending} className={primary}>Mark as fixed</button>
      <button name="outcome" value="dismissed" disabled={pending} className={secondary}
        data-confirm="Close this request with nothing changed? They see your answer. This can't be undone.">Nothing to change</button>
      <div className="w-full"><Feedback state={state} /></div>
    </form>
  );
}
