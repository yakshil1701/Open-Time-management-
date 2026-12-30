"use client";
import { useActionState, useState } from "react";
import { addUserAction, setAccessAction, setUserActiveAction, updateUserEmailAction } from "../admin-actions.ts";
import { LEVELS, SECTIONS, TEMPLATES, type Section } from "@/lib/access-levels.ts";
import { Feedback, Field, field, keep, link, primary, secondary } from "../ui.tsx";

type Person = { id: string; name: string; email: string; active: boolean; fixed: boolean; access: Record<Section, number>; workerTypes: string[] | null };
type TypeChoice = { id: string; name: string };

// Levels per section and the worker types someone sees. A template fills the levels in; any of them can be changed after.
function AccessFields({ access, workerTypes, types, label }: { access: Partial<Record<Section, number>>; workerTypes: string[] | null; types: TypeChoice[]; label: string }) {
  const [levels, setLevels] = useState(access);
  const [all, setAll] = useState(!workerTypes);
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-ink-2">Start from</span>
        {Object.entries(TEMPLATES).map(([name, t]) => (
          <button key={name} type="button" onClick={() => setLevels(t)} className={secondary}>{name}</button>
        ))}
      </div>
      <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2 xl:grid-cols-3">
        {(Object.keys(SECTIONS) as Section[]).map((sec) => (
          <label key={sec} className="flex items-center justify-between gap-3 text-sm">
            <span>{SECTIONS[sec]}</span>
            <select name={`access.${sec}`} value={levels[sec] ?? 0} onChange={(e) => setLevels({ ...levels, [sec]: Number(e.target.value) })}
              className={`${field} w-28`} aria-label={`${SECTIONS[sec]} access for ${label}`}>
              {LEVELS.map((l, i) => <option key={l} value={i}>{l}</option>)}
            </select>
          </label>
        ))}
      </div>
      <fieldset className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        <legend className="mb-1 font-semibold">Worker types they see</legend>
        <label className="flex items-center gap-2"><input type="checkbox" name="allTypes" checked={all} onChange={(e) => setAll(e.target.checked)} /> All</label>
        {!all && types.map((t) => (
          <label key={t.id} className="flex items-center gap-2"><input type="checkbox" name="type" value={t.id} defaultChecked={workerTypes?.includes(t.id)} /> {t.name}</label>
        ))}
      </fieldset>
    </div>
  );
}

const summary = (u: Person, types: TypeChoice[]) => {
  const on = (Object.keys(SECTIONS) as Section[]).filter((s) => u.access[s] > 0);
  if (on.every((s) => u.access[s] === 3) && on.length === Object.keys(SECTIONS).length) return "full access";
  return `${on.length ? on.map((s) => `${SECTIONS[s]} (${LEVELS[u.access[s]].toLowerCase()})`).join(", ") : "no access"}`
    + (u.workerTypes ? `; sees ${types.filter((t) => u.workerTypes!.includes(t.id)).map((t) => t.name).join(", ") || "nobody"}` : "");
};

export function UserRow({ u, self, types, canEdit }: { u: Person; self: boolean; types: TypeChoice[]; canEdit: boolean }) {
  const [state, action, pending] = useActionState(setUserActiveAction, null);
  const [mail, setMail, saving] = useActionState(updateUserEmailAction, null);
  const [acc, saveAccess, savingAccess] = useActionState(setAccessAction, null);
  const [editing, setEditing] = useState<"email" | "access" | null>(null);
  if (editing === "email") return (
    <li className="px-5 py-3">
      <form onSubmit={keep(setMail)} className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="id" value={u.id} />
        <Field label={`New email for ${u.name}`}><input name="email" type="email" required defaultValue={u.email} className={`${field} w-72`} /></Field>
        <button disabled={saving} className={primary}>Save email</button>
        <button type="button" onClick={() => setEditing(null)} data-leave className={secondary}>Cancel</button>
        <div className="w-full"><Feedback state={mail} /></div>
      </form>
    </li>
  );
  if (editing === "access") return (
    <li className="px-5 py-3">
      <form onSubmit={keep(saveAccess)} className="grid gap-4" aria-label={`Access for ${u.name}`}>
        <input type="hidden" name="id" value={u.id} />
        <p className="font-semibold">{u.name}</p>
        <AccessFields access={u.access} workerTypes={u.workerTypes} types={types} label={u.name} />
        <div className="flex gap-3">
          <button disabled={savingAccess} className={primary}>Save access</button>
          <button type="button" onClick={() => setEditing(null)} data-leave className={secondary}>Close</button>
        </div>
        <Feedback state={acc} />
      </form>
    </li>
  );
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
      <span>
        <span className="font-semibold">{u.name}</span> <span className="text-ink-2">{u.email}{u.fixed ? ", the shared admin account: full access, always" : `, ${summary(u, types)}`}{u.active ? "" : ", turned off"}</span>
        {canEdit && !u.fixed && (
          <>
            <button type="button" onClick={() => setEditing("email")} className={`${link} ml-3`} aria-label={`Change email for ${u.name}`}>Change email</button>
            {!self && <button type="button" onClick={() => setEditing("access")} className={`${link} ml-3`} aria-label={`Change access for ${u.name}`}>Change access</button>}
          </>
        )}
      </span>
      {canEdit && !self && !u.fixed && (
        <form onSubmit={keep(action)}>
          <input type="hidden" name="id" value={u.id} /><input type="hidden" name="active" value={u.active ? "0" : "1"} />
          <button disabled={pending} className={secondary} data-confirm={u.active ? `Turn off ${u.name}? They can't sign in until they're turned back on.` : undefined}>{u.active ? "Turn off" : "Turn on"}</button>
          <Feedback state={state} />
        </form>
      )}
    </li>
  );
}

export function AccessForm({ types }: { types: TypeChoice[] }) {
  const [state, action, pending] = useActionState(addUserAction, null);
  return (
    <form action={action} className="mt-6 grid gap-4 glass rounded-2xl p-5" aria-label="Add someone">
      <h2 className="text-lg font-bold">Add someone</h2>
      <div className="flex flex-wrap gap-4">
        <Field label="Name"><input name="name" required className={field} /></Field>
        <Field label="Email" hint="Their Google email: staff sign in with Google."><input name="email" type="email" required className={field} /></Field>
        <Field label="Password (optional)" hint="Only for someone without a Google account. At least 10 characters."><input name="password" type="password" minLength={10} autoComplete="new-password" className={field} /></Field>
      </div>
      <AccessFields access={TEMPLATES.Manager} workerTypes={null} types={types} label="the new person" />
      <Feedback state={state} />
      <button disabled={pending} className={`${primary} w-fit`}>Add</button>
    </form>
  );
}
