// The daily job: tamper check against yesterday's anchor, a new anchor, and photo clean-up.
// With SQLite it also copies the whole database (the last 14 days are kept). Firestore makes its own backups, turned on
// once (docs/FIREBASE.md). The anchor is kept outside the database (a folder or a Cloud Storage bucket), so someone who edits
// the database directly, even rewriting a whole hash chain, can't also fix the record of what it looked like yesterday.
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getApps, initializeApp } from "firebase-admin/app";
import { getStorage } from "firebase-admin/storage";
import type { Conn, DB } from "./db/client.ts";
import { headHash, verifyChain } from "./chain.ts";
import { getProperty } from "./access.ts";
import { addAlert } from "./jobs.ts";
import { getPhotos, type PhotoStore } from "./photos.ts";

export type Manifest = {
  createdAt: number;
  heads: { punches: string | null; audit: string | null }; counts: { punches: number; audit: number };
};

export interface AnchorStore {
  latest(): Promise<Manifest | null>;
  save(m: Manifest): Promise<void>;
}

const stampOf = (now: number) => new Date(now).toISOString().slice(0, 16).replace(/[:T]/g, "-"); // UTC, sorts by time
const NAME = /^anchor-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}\.json$/;

// A folder (local runs and tests).
export function folderAnchors(dir: string): AnchorStore {
  return {
    async latest() {
      const last = (await readdir(dir).catch(() => [] as string[])).filter((f) => NAME.test(f)).sort().at(-1);
      return last ? JSON.parse(await readFile(join(dir, last), "utf8")) : null;
    },
    async save(m) {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `anchor-${stampOf(m.createdAt)}.json`), JSON.stringify(m, null, 2));
    },
  };
}

// A Cloud Storage bucket. Turn on object versioning or a retention policy on it so old anchors can't be quietly replaced.
export function bucketAnchors(bucketName: string): AnchorStore {
  const bucket = getStorage(getApps()[0] ?? initializeApp()).bucket(bucketName);
  return {
    async latest() {
      const [files] = await bucket.getFiles({ prefix: "anchors/" });
      const last = files.map((f) => f.name).filter((n) => NAME.test(n.slice("anchors/".length))).sort().at(-1);
      if (!last) return null;
      const [buf] = await bucket.file(last).download();
      return JSON.parse(buf.toString("utf8"));
    },
    async save(m) {
      await bucket.file(`anchors/anchor-${stampOf(m.createdAt)}.json`).save(JSON.stringify(m, null, 2), { contentType: "application/json", resumable: false });
    },
  };
}

export function anchorsFromEnv(env: Record<string, string | undefined> = process.env): AnchorStore | null {
  if (env.ANCHOR_BUCKET) return bucketAnchors(env.ANCHOR_BUCKET);
  if (env.BACKUP_PATH) return folderAnchors(env.BACKUP_PATH);
  return null;
}

// The chains, checked, and where they end now.
export async function snapshotChains(db: DB, now: number) {
  const chains = [await verifyChain(db, "punches"), await verifyChain(db, "auditLog")];
  const manifest: Manifest = {
    createdAt: now,
    heads: { punches: await headHash(db, "punches"), audit: await headHash(db, "auditLog") },
    counts: { punches: await db.count("punches"), audit: await db.count("auditLog") },
  };
  return { ok: chains.every((c) => c.ok), manifest };
}

// Every row the last anchor ended on must still be there with the same fingerprint, and the chains must hold.
// If not, someone changed the data outside the app since then.
export async function matchesManifest(db: DB, m: Manifest) {
  return (await verifyChain(db, "punches")).ok && (await verifyChain(db, "auditLog")).ok && (await anchorRowsPresent(db, m));
}

// The rows the anchor ended on are still there, unchanged (found by their fingerprint).
async function anchorRowsPresent(db: DB, m: Manifest) {
  const has = async (t: "punches" | "auditLog", hash: string | null) => !hash || !!(await db.first(t, { eq: { hash } }));
  return (await has("punches", m.heads.punches)) && (await has("auditLog", m.heads.audit));
}

// SQLite: a copy of the database per day, the newest 14 kept.
export async function copyDatabase(db: DB, dir: string, now: number, keep = 14) {
  if (!db.store.backup) return;
  await mkdir(dir, { recursive: true });
  const file = join(dir, `timeclock-${stampOf(now)}.db`);
  await rm(file, { force: true }); // a second run in the same minute
  await db.store.backup(file);
  const copies = (await readdir(dir)).filter((f) => /^timeclock-[\d-]+\.db$/.test(f)).sort();
  for (const old of copies.slice(0, -keep)) await rm(join(dir, old));
}

const DAILY = "daily";

async function lastRun(db: Conn, name: string) {
  return db.get("jobRuns", name);
}
async function recordRun(db: Conn, name: string, now: number, ok: boolean, detail: string) {
  await db.transaction(async (tx) => {
    if (await tx.get("jobRuns", name)) await tx.update("jobRuns", name, { lastAt: now, ok, detail });
    else await tx.insert("jobRuns", { id: name, lastAt: now, ok, detail });
  });
}

// Once a day (and soon after a missed day): tamper check, new anchor, photo clean-up.
export async function dailyJobs(db: DB, o: { anchors?: AnchorStore | null; photos?: PhotoStore; now?: number } = {}) {
  const now = o.now ?? Date.now(), day = new Date(now).toISOString().slice(0, 10);
  const anchors = o.anchors === undefined ? anchorsFromEnv() : o.anchors;
  const prop = await db.first("properties");
  if (!prop) return;
  const last = await lastRun(db, DAILY);
  if (last && now - last.lastAt < 23 * 3600_000 && last.ok) return;

  try {
    if (!anchors) throw new Error("The daily tamper check isn't set up yet. Set BACKUP_PATH to a folder, or ANCHOR_BUCKET to a Cloud Storage bucket (see the README).");
    const anchor = await anchors.latest();
    const { ok, manifest } = await snapshotChains(db, now);
    // The chains were just read in full once (snapshotChains); only the anchor's rows are looked up again.
    if (!ok || (anchor && !(await anchorRowsPresent(db, anchor)))) {
      await addAlert(db, { propertyId: prop.id, kind: "tamper", dedupeKey: `tamper:${day}`,
        message: "Time records no longer match the last backup. Someone may have edited the database directly. Keep all backups and contact whoever looks after the system." });
    }
    await anchors.save(manifest);
    if (process.env.BACKUP_PATH) await copyDatabase(db, process.env.BACKUP_PATH, now);
    await recordRun(db, DAILY, now, true, `anchor: ${manifest.counts.punches} punches, ${manifest.counts.audit} audit entries`);
  } catch (err) {
    await recordRun(db, DAILY, now, false, (err as Error).message);
    await addAlert(db, { propertyId: prop.id, kind: anchors ? "backup_failed" : "backup_missing", dedupeKey: `backup:${day}`, message: (err as Error).message });
  }
  // ponytail: one organization per project, so its retention setting covers all photos.
  try {
    await (o.photos ?? getPhotos()).deleteOlderThan(now - (await getProperty(db, prop.id)).settings.photoRetentionDays * 24 * 3600_000);
  } catch (err) {
    console.error("[timeclock photos clean-up]", err);
  }
}

export async function backupStatus(db: Conn, now = Date.now()) {
  const last = await lastRun(db, DAILY);
  return last ? { name: last.id, ...last, stale: now - last.lastAt > 48 * 3600_000 } : null; // no check for 2 days
}
