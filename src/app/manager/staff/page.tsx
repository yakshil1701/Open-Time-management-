import { Suspense } from "react";
import { getDb } from "@/server/db/client.ts";
import { levelOf } from "@/server/access.ts";
import { listUsers, listWorkerTypes } from "@/server/admin.ts";
import { requireUser } from "@/server/session.ts";
import { AccessForm, UserRow } from "./forms.tsx";
import { NoAccess } from "../no-access.tsx";

export default function StaffPage() {
  return (
    <main className="w-full px-10 py-8">
      <h1 className="text-3xl font-bold">Staff access</h1>
      <Suspense fallback={null}><Staff /></Suspense>
    </main>
  );
}

async function Staff() {
  const { actor } = await requireUser();
  const level = levelOf(actor, "staff");
  if (!level) return <NoAccess section="staff" />;
  const db = getDb();
  const people = await listUsers(db, actor);
  const types = (await listWorkerTypes(db, actor)).filter((t) => t.active).map((t) => ({ id: t.id, name: t.name }));
  return (
    <>
      <p className="mt-2 text-ink-2">What each person can see and change, section by section, and which worker types they look after. Staff sign in with Google; a password is only for someone without a Google account. Every change is logged.</p>
      <ul className="mt-6 divide-y divide-line glass rounded-2xl">
        {people.map((u) => <UserRow key={`${u.id}-${u.active}-${u.email}`} u={u} self={u.id === actor.userId} types={types} canEdit={level >= 2} />)}
      </ul>
      {level >= 2 && <AccessForm types={types} />}
    </>
  );
}
