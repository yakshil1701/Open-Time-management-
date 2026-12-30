"use client";
import { useActionState } from "react";
import { changePasswordAction } from "../admin-actions.ts";
import { Feedback, Field, field, primary } from "../ui.tsx";

export function PasswordForm() {
  const [state, action, pending] = useActionState(changePasswordAction, null);
  return (
    <form action={action} className="mt-6 grid gap-4 glass rounded-2xl p-5">
      <Field label="Current password"><input name="current" type="password" required autoComplete="current-password" className={field} /></Field>
      <Field label="New password" hint="At least 10 characters."><input name="next" type="password" required minLength={10} autoComplete="new-password" className={field} /></Field>
      <Field label="New password again"><input name="repeat" type="password" required minLength={10} autoComplete="new-password" className={field} /></Field>
      <Feedback state={state} />
      <button disabled={pending} className={`${primary} w-fit`}>Change password</button>
    </form>
  );
}
