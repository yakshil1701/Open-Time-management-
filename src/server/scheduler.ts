// Runs the background jobs. On Firebase, Cloud Scheduler calls /api/jobs (docs/FIREBASE.md).
// Everywhere else startScheduler() runs them every minute inside the server process (src/instrumentation.ts).
import { getDb } from "./db/client.ts";
import { runJobs } from "./jobs.ts";
import { dailyJobs } from "./backup.ts";

let running = false;

// One run of everything. Overlapping runs (a slow minute, two instances) are harmless: every job is safe to repeat.
export async function tick() {
  if (running) return;
  running = true;
  try {
    const db = getDb();
    await runJobs(db);
    await dailyJobs(db);
  } catch (err) {
    console.error("[timeclock jobs]", err);
    throw err;
  } finally {
    running = false;
  }
}

const g = globalThis as { __timeclockJobs?: ReturnType<typeof setInterval> };

export function startScheduler() {
  if (g.__timeclockJobs) return; // once per server, even across dev reloads
  const safeTick = () => tick().catch(() => undefined);
  g.__timeclockJobs = setInterval(safeTick, 60_000);
  setTimeout(safeTick, 5_000); // catch up soon after the app starts
}
