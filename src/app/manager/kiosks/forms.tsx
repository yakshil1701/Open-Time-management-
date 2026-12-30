"use client";
import { useActionState, useState } from "react";
import { addKioskAction, newCodeAction, revokeKioskAction } from "../admin-actions.ts";
import { danger, Feedback, field, keep, primary, secondary } from "../ui.tsx";

const until = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function SetupCode({ name, code, expiresAt }: { name: string; code: string; expiresAt: number }) {
  return (
    <div role="status" className="rounded-xl border-2 border-pine bg-pine/5 p-4">
      <p className="font-semibold">Setup code for {name}</p>
      <p className="mt-1 font-mono text-4xl font-bold tracking-widest" data-testid="setup-code">{code}</p>
      <p className="mt-2 text-sm text-ink-2">On the iPad, open the kiosk page and type this code. It works once, until {until(expiresAt)}.</p>
    </div>
  );
}

export function AddKiosk() {
  const [state, action, pending] = useActionState(addKioskAction, null);
  return (
    <div className="mt-6 grid gap-4">
      <form onSubmit={keep(action)} className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-sm font-semibold">Kiosk name<input name="name" required placeholder="e.g. Front desk iPad" className={`${field} w-72`} /></label>
        <button disabled={pending} className={primary}>Add kiosk</button>
        <div className="w-full"><Feedback state={state?.ok ? null : state} /></div>
      </form>
      {state?.ok && state.code && <SetupCode name={state.name!} code={state.code} expiresAt={state.expiresAt!} />}
    </div>
  );
}

export function KioskActions({ id, name }: { id: string; name: string }) {
  const [code, codeAction, codePending] = useActionState(newCodeAction, null);
  const [revoked, revokeAction, revokePending] = useActionState(revokeKioskAction, null);
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="grid justify-items-end gap-2">
      <div className="flex gap-2">
        <form onSubmit={keep(codeAction)} data-confirm={`Make a new setup code for ${name}? Any earlier code stops working.`}><input type="hidden" name="id" value={id} />
          <button disabled={codePending} className={secondary}>New setup code</button></form>
        {!confirming ? <button onClick={() => setConfirming(true)} className={danger}>Remove</button> : (
          <form onSubmit={keep(revokeAction)} data-no-confirm className="flex gap-2">{/* the question is this form */}<input type="hidden" name="id" value={id} />
            <button type="button" onClick={() => setConfirming(false)} className={secondary}>Keep it</button>
            <button disabled={revokePending} className={danger}>Yes, remove {name}</button></form>
        )}
      </div>
      <Feedback state={revoked} />
      {code?.ok && code.code ? <SetupCode name={name} code={code.code} expiresAt={code.expiresAt!} /> : <Feedback state={code} />}
    </div>
  );
}
