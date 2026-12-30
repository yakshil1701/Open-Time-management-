// Offline punches wait here (IndexedDB survives reloads and restarts) until the server is reachable.
// ponytail: the PIN is stored in plain text until sent; fine on a Guided Access iPad.
// Upgrade path: encrypt it with a server public key (WebCrypto RSA-OAEP).
import type { PunchType } from "@/lib/hours.ts";

type Queued = { id: string; type: PunchType; pin: string; deviceAt: number; offline: true; photo: string | null };

function store<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open("kiosk", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("queue", { keyPath: "id" });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const req = op(open.result.transaction("queue", mode).objectStore("queue"));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    };
  });
}

export const enqueue = (p: Queued) => store("readwrite", (s) => s.put(p));
export const queued = () => store<Queued[]>("readonly", (s) => s.getAll());
const dequeue = (id: string) => store("readwrite", (s) => s.delete(id));

let syncing = false;
// Send waiting punches in order. Stops at the first network/server problem and tries again later.
// Returns how many are still waiting.
export async function sync() {
  if (syncing) return (await queued()).length;
  syncing = true;
  try {
    for (const p of (await queued()).sort((a, b) => a.deviceAt - b.deviceAt)) {
      const res = await fetch("/api/kiosk/punch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(p) })
        .catch(() => null);
      if (!res || res.status >= 500 || res.status === 401) break; // offline, server down, or kiosk unregistered: keep it
      await dequeue(p.id); // saved, already saved, or rejected (the server logs rejected ones for the manager)
    }
  } finally {
    syncing = false;
  }
  return (await queued()).length;
}
