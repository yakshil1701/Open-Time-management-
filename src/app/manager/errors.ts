import { Forbidden } from "@/server/access.ts";
import { ConstraintError } from "@/server/db/client.ts";

// Turn a thrown error into a message for the form. Our own errors carry readable messages;
// anything else (a database error, a broken rule in the data layer) gets a generic one and is logged on the server.
export function fail(e: unknown): { error: string } {
  if (e instanceof Forbidden) return { error: e.message || "You don't have access to that." };
  const fromDatabase = e instanceof ConstraintError || (typeof e === "object" && e !== null && "code" in e); // database errors carry a code
  if (e instanceof Error && !fromDatabase) return { error: e.message };
  console.error(e);
  return { error: "Something went wrong. Nothing was changed." };
}
