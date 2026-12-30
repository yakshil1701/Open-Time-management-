// Forgotten password (also the owner's). Uses the same database as the app:
//   SQLite: on the computer the app runs on:       npm run reset-password -- owner@example.com
//   Firebase: from a computer signed in to Google Cloud (gcloud auth application-default login), with DATABASE=firebase
//   and GCLOUD_PROJECT=<project id> set (docs/FIREBASE.md).
// Prints a temporary password, signs that person out everywhere and lifts a lockout. Logged in the audit trail.
import { getDb } from "../src/server/db/client.ts";
import { Invalid, resetPassword } from "../src/server/admin.ts";

const [address] = process.argv.slice(2);
if (!address) {
  console.error("Give the account's email, e.g. npm run reset-password -- owner@example.com");
  process.exit(1);
}
try {
  console.log(`Temporary password for ${address}: ${await resetPassword(getDb(), address)}`);
  console.log("Give it to them in person. Anyone who knows it can sign in as them.");
  process.exit(0);
} catch (e) {
  if (!(e instanceof Invalid)) throw e;
  console.error(e.message);
  process.exit(1);
}
