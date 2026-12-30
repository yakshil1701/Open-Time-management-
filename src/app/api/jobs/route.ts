// Cloud Scheduler calls this every minute (POST, with the JOBS_SECRET as a bearer token) to run the background jobs:
// automatic clock-outs, long-shift alerts, and once a day the tamper check and photo clean-up.
import { timingSafeEqual } from "node:crypto";
import { tick } from "@/server/scheduler.ts";

function authorized(req: Request) {
  const secret = process.env.JOBS_SECRET;
  if (!secret || secret.length < 32) return false; // not set up: nobody can run the jobs from outside
  const given = Buffer.from(req.headers.get("authorization") ?? ""), expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function POST(req: Request) {
  if (!authorized(req)) return new Response("Not allowed.", { status: 401 });
  await tick();
  return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
}
