// One-time setup on your own computer or server: makes .env.local with a random PIN_PEPPER.
//   npm run setup              -> SQLite: the database is a file, nothing else to install
//   npm run setup -- firebase  -> the Firestore emulator, to try Firebase on this computer
// For the real Firebase, settings and secrets go in apphosting.yaml and Secret Manager instead (docs/FIREBASE.md).
import { existsSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

const kind = process.argv[2] ?? "sqlite";
if (kind !== "sqlite" && kind !== "firebase") {
  console.error("Use: npm run setup, or npm run setup -- firebase");
  process.exit(1);
}
if (existsSync(".env.local")) {
  console.log(".env.local already exists. Leaving it alone.");
} else {
  writeFileSync(".env.local", [
    "# Keep a copy of PIN_PEPPER somewhere safe: without it, no PIN works, even after restoring a backup.",
    `PIN_PEPPER=${randomBytes(32).toString("hex")}`,
    `DATABASE=${kind}`,
    ...(kind === "sqlite" ? ["DATABASE_PATH=data/timeclock.db"] : ["FIRESTORE_EMULATOR_HOST=127.0.0.1:8080", "GCLOUD_PROJECT=demo-timeclock"]),
    "PHOTOS_PATH=data/photos",
    "# The daily backup. Better on another disk, or in a folder that is copied to one.",
    "BACKUP_PATH=data/backups",
    "",
  ].join("\n"));
  console.log(`Created .env.local with a new PIN_PEPPER, set up for ${kind === "sqlite" ? "SQLite (data/timeclock.db)" : "the Firestore emulator (start it with npm run emulators)"}.`);
}
