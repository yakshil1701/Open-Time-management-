// Kiosk photos: a local folder (PHOTOS_PATH), or a private Cloud Storage bucket (PHOTOS_BUCKET) on Firebase.
// Only the server reads or writes them (the bucket is private, with public access prevention), and only managers can view one.
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path";
import { getApps, initializeApp } from "firebase-admin/app";
import { getStorage } from "firebase-admin/storage";

export interface PhotoStore {
  save(rel: string, jpeg: Buffer): Promise<void>;
  read(rel: string): Promise<Buffer | null>;
  deleteOlderThan(cutoff: number): Promise<number>;
}

// "2026/11/<uuid>.jpg" and nothing else, so a crafted name can't reach another file.
export const validPhotoPath = (rel: string) => /^\d{4}\/\d{2}\/[A-Za-z0-9-]{1,80}\.jpg$/.test(rel);

export function localPhotos(dir: string): PhotoStore {
  const file = (rel: string) => join(dir, normalize(rel));
  return {
    async save(rel, jpeg) {
      await mkdir(dirname(file(rel)), { recursive: true });
      await writeFile(file(rel), jpeg);
    },
    async read(rel) {
      return validPhotoPath(rel) ? readFile(file(rel)).catch(() => null) : null;
    },
    async deleteOlderThan(cutoff) {
      let deleted = 0;
      const walk = async (d: string) => {
        for (const entry of await readdir(d, { withFileTypes: true }).catch(() => [])) {
          const p = join(d, entry.name);
          if (entry.isDirectory()) {
            await walk(p);
            if (!(await readdir(p)).length) await rm(p, { recursive: true });
          } else if (entry.name.endsWith(".jpg") && (await stat(p)).mtimeMs < cutoff) {
            await rm(p);
            deleted++;
          }
        }
      };
      await walk(dir);
      return deleted;
    },
  };
}

export function bucketPhotos(bucketName: string): PhotoStore {
  const bucket = getStorage(getApps()[0] ?? initializeApp()).bucket(bucketName);
  return {
    async save(rel, jpeg) {
      await bucket.file(`photos/${rel}`).save(jpeg, { contentType: "image/jpeg", resumable: false, metadata: { cacheControl: "private, no-store" } });
    },
    async read(rel) {
      if (!validPhotoPath(rel)) return null;
      const [buf] = await bucket.file(`photos/${rel}`).download().catch(() => [null]);
      return buf;
    },
    async deleteOlderThan(cutoff) {
      // Tip: a bucket lifecycle rule (age = retention days) does the same without the app; this keeps the app's setting in charge.
      const [files] = await bucket.getFiles({ prefix: "photos/" });
      let deleted = 0;
      for (const f of files) {
        if (Date.parse(f.metadata.timeCreated ?? "") < cutoff) { await f.delete({ ignoreNotFound: true }); deleted++; }
      }
      return deleted;
    },
  };
}

const g = globalThis as { __timeclockPhotos?: PhotoStore };
export function getPhotos(): PhotoStore {
  // On App Hosting (Cloud Run) the disk is wiped on every restart, so a local folder would lose photos.
  if (!g.__timeclockPhotos && process.env.K_SERVICE && !process.env.PHOTOS_BUCKET) throw new Error("PHOTOS_BUCKET is not set (see apphosting.yaml).");
  return (g.__timeclockPhotos ??= process.env.PHOTOS_BUCKET ? bucketPhotos(process.env.PHOTOS_BUCKET) : localPhotos(process.env.PHOTOS_PATH ?? "data/photos"));
}
export const setPhotos = (p: PhotoStore | undefined) => { g.__timeclockPhotos = p; };
