import { beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { makeDb, type DB } from "./db/client.ts";
import { SqliteStore } from "./db/sqlite.ts";
import { insertPunch } from "./access.ts";
import { headHash } from "./chain.ts";
import { backupStatus, copyDatabase, dailyJobs, folderAnchors, matchesManifest, snapshotChains } from "./backup.ts";
import { localPhotos } from "./photos.ts";
import { tamper, seededDb } from "./test-db.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "timeclock-backup-"));
const NOW = Date.parse("2026-11-12T07:30:00Z");
let db: DB, photos: string;

// Someone changing a stored punch straight in the database, around the app.
const editFifthPunch = async () => {
  const fifth = (await db.find("punches", { orderBy: [["seq", "asc"]], limit: 5 })).at(-1)!;
  await tamper(db, "punches", fifth.id, { at: fifth.at + 60_000 });
};

beforeEach(async () => {
  db = await seededDb();
  photos = tmp();
  mkdirSync(join(photos, "2026", "11"), { recursive: true });
  writeFileSync(join(photos, "2026", "11", "a.jpg"), "jpeg");
});

describe("tamper anchor", () => {
  it("records where both chains end, and how long they are", async () => {
    const dir = tmp(), anchors = folderAnchors(dir);
    const { ok, manifest } = await snapshotChains(db, NOW);
    expect(ok).toBe(true);
    await anchors.save(manifest);
    expect(readdirSync(dir)).toEqual(["anchor-2026-11-12-07-30.json"]);
    const m = (await anchors.latest())!;
    expect(m.heads).toEqual({ punches: await headHash(db, "punches"), audit: await headHash(db, "auditLog") });
    expect(m.counts.punches).toBe(207 + 1); // seed punches + the manager's correction
  });

  it("passes while records are only added, and fails if an old one is edited outside the app", async () => {
    const { manifest: m } = await snapshotChains(db, NOW);
    await insertPunch(db, { id: randomUUID(), propertyId: "demo", employeeId: "emp-ana-ruiz", type: "in", at: NOW, source: "kiosk" });
    expect(await matchesManifest(db, m)).toBe(true);
    await editFifthPunch();
    expect(await matchesManifest(db, m)).toBe(false);
  });

  it("fails if the whole chain was rewritten after the anchor (the anchor's last row is gone)", async () => {
    const { manifest: m } = await snapshotChains(db, NOW);
    const head = (await db.find("punches", { orderBy: [["seq", "desc"]], limit: 1 }))[0];
    await tamper(db, "punches", head.id, { hash: "rewritten" });
    expect(await matchesManifest(db, m)).toBe(false);
  });
});

describe("daily jobs", () => {
  it("warns managers when the tamper check isn't set up", async () => {
    await dailyJobs(db, { anchors: null, photos: localPhotos(photos), now: NOW });
    expect((await db.first("alerts", { eq: { kind: "backup_missing" } }))?.message).toMatch(/ANCHOR_BUCKET/);
    expect(await backupStatus(db, NOW)).toMatchObject({ name: "daily", ok: false });
  });

  it("checks once a day, and alerts if records were changed since the last check", async () => {
    const dir = tmp(), anchors = folderAnchors(dir);
    await dailyJobs(db, { anchors, photos: localPhotos(photos), now: NOW });
    await dailyJobs(db, { anchors, photos: localPhotos(photos), now: NOW + 3600_000 }); // too soon: nothing
    expect(readdirSync(dir)).toHaveLength(1);
    expect(await backupStatus(db, NOW)).toMatchObject({ ok: true, stale: false });
    expect(await backupStatus(db, NOW + 49 * 3600_000)).toMatchObject({ stale: true });

    await editFifthPunch();
    await dailyJobs(db, { anchors, photos: localPhotos(photos), now: NOW + 24 * 3600_000 });
    expect((await db.first("alerts", { eq: { kind: "tamper" } }))?.message).toMatch(/no longer match the last backup/);
  });

  it("alerts when the anchor can't be saved, and tries again next run", async () => {
    const broken = { latest: async () => null, save: async () => { throw new Error("bucket unreachable"); } };
    await dailyJobs(db, { anchors: broken, photos: localPhotos(photos), now: NOW });
    expect((await db.first("alerts", { eq: { kind: "backup_failed" } }))?.message).toBe("bucket unreachable");
    expect(await backupStatus(db, NOW)).toMatchObject({ ok: false });
  });
});

describe("photo clean-up", () => {
  it("deletes photos past the retention period and empty folders", async () => {
    const old = join(photos, "2026", "07");
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, "b.jpg"), "jpeg");
    const ninetyOneDaysAgo = (NOW - 91 * 24 * 3600_000) / 1000;
    utimesSync(join(old, "b.jpg"), ninetyOneDaysAgo, ninetyOneDaysAgo);
    utimesSync(join(photos, "2026", "11", "a.jpg"), NOW / 1000, NOW / 1000);
    expect(await localPhotos(photos).deleteOlderThan(NOW - 90 * 24 * 3600_000)).toBe(1);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(join(photos, "2026", "11", "a.jpg"))).toBe(true);
  });

  it("happens in the daily job, by the organization's retention setting", async () => {
    const old = join(photos, "2026", "07");
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, "b.jpg"), "jpeg");
    utimesSync(join(old, "b.jpg"), (NOW - 91 * 24 * 3600_000) / 1000, (NOW - 91 * 24 * 3600_000) / 1000);
    await dailyJobs(db, { anchors: folderAnchors(tmp()), photos: localPhotos(photos), now: NOW });
    expect(existsSync(old)).toBe(false);
  });

  it("never reads outside the photos folder", async () => {
    expect(await localPhotos(photos).read("../../etc/passwd")).toBeNull();
    expect(await localPhotos(photos).read("2026/11/a.jpg")).not.toBeNull();
  });
});

describe("the daily copy of an SQLite database", () => {
  it("can be opened as a database, and only the newest copies are kept", async () => {
    const dir = tmp(), live = makeDb(new SqliteStore(":memory:")), day = 24 * 3600_000;
    await live.insert("properties", { id: "demo", name: "Harborview Hotel", timezone: "America/New_York", settings: {}, createdAt: NOW });
    for (const d of [0, 1, 2]) await copyDatabase(live, dir, NOW + d * day, 2);
    const copies = readdirSync(dir).sort();
    expect(copies).toHaveLength(2);
    const copy = new SqliteStore(join(dir, copies[1]));
    expect(await makeDb(copy).get("properties", "demo")).toMatchObject({ name: "Harborview Hotel" });
    copy.close();
  });
});
