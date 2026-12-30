import { SECTIONS, type Section } from "@/server/access.ts";

// A section this person has no access to. The nav only shows the ones they can open.
export const NoAccess = ({ section }: { section: Section }) => (
  <p className="mt-6 glass rounded-2xl px-5 py-4" data-testid="no-access">
    You don&apos;t have access to {SECTIONS[section]}. Someone who can open Staff access can give it to you.
  </p>
);
