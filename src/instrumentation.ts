// Runs once when the server starts: background jobs run in this process, every minute.
// JOBS=off turns them off (browser tests). Not on Firebase App Hosting, where instances stop when idle: there Cloud Scheduler calls /api/jobs (docs/FIREBASE.md).
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.K_SERVICE || process.env.JOBS === "off") return;
  const { startScheduler } = await import("./server/scheduler.ts");
  startScheduler();
}
