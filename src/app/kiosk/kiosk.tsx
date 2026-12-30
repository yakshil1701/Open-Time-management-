"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { PunchType } from "@/lib/hours.ts";
import { STRINGS, type Lang, type Strings } from "./strings.ts";
import { enqueue, queued, sync } from "./queue.ts";
import { MyHours } from "./my-hours.tsx";
import { Screensaver } from "./screensaver.tsx";
import { Logo } from "../logo.tsx";
import { useCamera } from "../camera.ts";

type Who = {
  ticket: string; employee: { firstName: string; lastName: string };
  state: "out" | "in" | "break"; since: number | null; actions: PunchType[]; roles: { id: string; name: string }[];
};
type Screen =
  | { name: "loading" }
  | { name: "setup"; error?: boolean }
  | { name: "types"; message?: string } // one tile per worker type, when there is more than one
  | { name: "pin"; message?: string; typeId?: string }
  | { name: "actions"; who: Who; pin: string }
  | { name: "offline"; pin: string }
  | { name: "hours"; who: Who }
  | { name: "confirm"; type: PunchType; at: number; who?: string; role?: string | null; offline?: boolean };
type Status = { propertyName: string; timezone: string; types?: { id: string; name: string }[]; screensaverSeconds?: number };
type Btn = { key: string; type: PunchType; label: string; roleId?: string };

const STATUS_KEY = "kiosk-status";
// The organization's name, worker types and screensaver setting, kept on the iPad for when it starts without a connection. null: not registered.
async function loadStatus(): Promise<Status | null> {
  const s = await fetch("/api/kiosk/status").then((r) => r.json());
  if (!s.registered) return null;
  const st: Status = { propertyName: s.propertyName, timezone: s.timezone, types: s.types, screensaverSeconds: s.screensaverSeconds };
  try { localStorage.setItem(STATUS_KEY, JSON.stringify(st)); } catch { /* storage blocked */ }
  return st;
}
const COLOR: Record<PunchType, string> = { in: "bg-in", out: "bg-out", break_start: "bg-break", break_end: "bg-break" };
const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
type Sent =
  | { ok: true; at: number; offline: boolean; employee?: { firstName: string; lastName: string }; roleName?: string | null }
  | { ok: false; error: string };

// Online: send with the ticket from the PIN check. No ticket, no connection, or server trouble:
// save on the iPad with the same id, so a punch that did arrive is never stored twice.
async function sendPunch(p: { type: PunchType; roleId?: string; pin: string; ticket?: string; photo: string | null }): Promise<Sent> {
  const id = crypto.randomUUID(), deviceAt = Date.now();
  const saveOffline = async (): Promise<Sent> => {
    await enqueue({ id, type: p.type, pin: p.pin, deviceAt, offline: true, photo: p.photo });
    return { ok: true, at: deviceAt, offline: true };
  };
  if (!p.ticket) return saveOffline();
  const res = await post("/api/kiosk/punch", { id, type: p.type, roleId: p.roleId, ticket: p.ticket, offline: false, photo: p.photo }).catch(() => null);
  const r = res ? await res.json().catch(() => null) : null;
  if (!res || res.status >= 500 || !r) return saveOffline();
  return r.ok ? { ok: true, at: r.at, offline: false, employee: r.employee ?? undefined, roleName: r.roleName } : { ok: false, error: r.error };
}

const fmt = (at: number, tz: string | undefined, lang: Lang, opts: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" }) =>
  new Intl.DateTimeFormat(lang === "es" ? "es-US" : "en-US", { ...opts, timeZone: tz }).format(at);

export function Kiosk() {
  const [status, setStatus] = useState<Status | null>(null);
  const [screen, setScreen] = useState<Screen>({ name: "loading" });
  const [lang, setLang] = useState<Lang>("en");
  const browserOnline = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const [reachable, setOnline] = useState(true); // Wi-Fi can be up while the server is down
  const online = browserOnline && reachable;
  const [waiting, setWaiting] = useState(0);
  const [lockedUntil, setLockedUntil] = useState(0);
  const busy = useRef(false);
  const t = STRINGS[lang];
  const tz = status?.timezone;
  const { videoRef, capture } = useCamera(screen.name === "actions" || screen.name === "offline");

  const types = status?.types ?? [];
  const tiles = types.length > 1;
  // The start screen: the tiles, or straight to the PIN pad when there's only one kind of worker.
  const start = useCallback((message?: string) => setScreen(tiles ? { name: "types", message } : { name: "pin", message }), [tiles]);
  const home = useCallback(() => { start(); setLang("en"); }, [start]);
  const expired = useCallback(() => start(STRINGS.en.expired), [start]);
  const runSync = useCallback(async () => { try { setWaiting(await sync()); } catch { /* try again next time */ } }, []);

  useEffect(() => {
    loadStatus().then((st) => {
      if (!st) return setScreen({ name: "setup" });
      setStatus(st);
      setScreen(st.types && st.types.length > 1 ? { name: "types" } : { name: "pin" });
    }).catch(() => {
      let st: Status | null = null;
      try { st = JSON.parse(localStorage.getItem(STATUS_KEY) ?? "null"); } catch { /* storage blocked */ }
      setStatus(st);
      setOnline(false);
      setScreen(st?.types && st.types.length > 1 ? { name: "types" } : { name: "pin" });
    });
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
    // Settings changed while the kiosk is on: picked up within a minute, no restart.
    const id = setInterval(() => loadStatus().then((st) => { if (st) setStatus(st); }).catch(() => {}), 60_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    queued().then((q) => setWaiting(q.length)).catch(() => {}).finally(runSync);
    const id = setInterval(runSync, 30_000);
    const on = () => { setOnline(true); runSync(); };
    addEventListener("online", on);
    return () => { clearInterval(id); removeEventListener("online", on); };
  }, [runSync]);

  // Screens go back to the start on their own. A message clears after a few seconds; a PIN pad under a tile waits 30.
  useEffect(() => {
    const ms = screen.name === "confirm" ? 5_000 : screen.name === "actions" || screen.name === "offline" ? 20_000
      : (screen.name === "pin" || screen.name === "types") && screen.message ? 6_000 : screen.name === "pin" && screen.typeId ? 30_000 : 0;
    if (!ms) return;
    const id = setTimeout(screen.name === "pin" && screen.message ? () => setScreen({ name: "pin", typeId: screen.typeId })
      : screen.name === "types" ? () => setScreen({ name: "types" }) : home, ms);
    return () => clearTimeout(id);
  }, [screen, home]);

  // The screensaver: only from the start screen, never while someone is clocking in or reading a message. Any touch restarts the wait.
  const [resting, setResting] = useState(false);
  const card = useRef<HTMLSpanElement>(null);
  const seconds = status?.screensaverSeconds ?? 0;
  const idle = !resting && ((screen.name === "types" && !screen.message) || (screen.name === "pin" && !screen.message && !screen.typeId));
  useEffect(() => {
    if (!idle || !seconds) return;
    const rest = () => { home(); setResting(true); };
    let id = setTimeout(rest, seconds * 1000);
    const again = () => { clearTimeout(id); id = setTimeout(rest, seconds * 1000); };
    addEventListener("pointerdown", again);
    addEventListener("keydown", again);
    return () => { clearTimeout(id); removeEventListener("pointerdown", again); removeEventListener("keydown", again); };
  }, [idle, seconds, home]);
  const wake = useCallback(() => setResting(false), []);

  async function submitPin(pin: string) {
    const typeId = screen.name === "pin" ? screen.typeId : undefined;
    const res = await post("/api/kiosk/identify", { pin, workerTypeId: typeId }).catch(() => null);
    const r = res ? await res.json().catch(() => null) : null;
    if (!res || res.status >= 500 || !r) { setOnline(false); return setScreen({ name: "offline", pin }); }
    setOnline(true);
    if (r.ok) return setScreen({ name: "actions", who: r, pin });
    if (r.error === "unregistered") return setScreen({ name: "setup" });
    if (r.error === "locked") { setLockedUntil(r.until); return setScreen({ name: "pin", typeId }); }
    setScreen({ name: "pin", typeId, message: r.error === "wrong_pin" ? t.wrongPin(r.attemptsLeft) : t.failed });
  }

  const punch = async (type: PunchType, roleId?: string) => {
    if (busy.current || (screen.name !== "actions" && screen.name !== "offline")) return;
    busy.current = true;
    try {
      const who = screen.name === "actions" ? screen.who : null;
      const r = await sendPunch({ type, roleId, pin: screen.pin, ticket: who?.ticket, photo: capture() });
      if (!r.ok) return setScreen({ name: "pin", message: r.error === "expired" ? t.expired : r.error === "not_allowed" ? t.notAllowed : t.failed });
      if (r.offline) { setWaiting((w) => w + 1); if (who) setOnline(false); }
      else runSync();
      const name = r.employee ?? who?.employee;
      setScreen({ name: "confirm", type, at: r.at, offline: r.offline, who: name && !r.offline ? `${name.firstName} ${name.lastName}` : undefined, role: r.roleName });
    } finally {
      busy.current = false;
    }
  };

  async function register(token: string) {
    const res = await post("/api/kiosk/register", { token }).catch(() => null);
    if (res?.ok) location.reload();
    else setScreen({ name: "setup", error: true });
  }

  if (screen.name === "confirm") {
    return (
      <main role="status" onClick={home} className={`flex min-h-dvh flex-col items-center justify-center px-8 text-lobby select-none ${COLOR[screen.type]}`}>
        <div className="stamp rounded-[2rem] border-[6px] border-lobby/85 px-14 py-10 text-center outline-2 outline-offset-8 outline-lobby/35">
          <p className="text-4xl font-bold">{t.done[screen.type]}</p>
          <p className="mt-2 text-[7rem] leading-none font-bold tracking-tight tabular-nums">{fmt(screen.at, tz, lang)}</p>
          {screen.who && <p className="mt-4 text-3xl font-semibold">{screen.who}{screen.role ? `, ${screen.role}` : ""}</p>}
        </div>
        <p className="mt-14 max-w-xl text-center text-2xl font-semibold">{screen.offline ? t.savedOffline : t.bye[screen.type]}</p>
        <div className="mt-8 h-2 w-80 overflow-hidden rounded-full bg-lobby/20" aria-hidden><div className="drain h-full rounded-full bg-lobby/70" /></div>
      </main>
    );
  }

  return (
    <div className="flex min-h-dvh flex-col bg-lobby text-mist select-none [-webkit-touch-callout:none] [touch-action:manipulation]">
      {resting && <Screensaver card={card} label={t.wake} onDone={wake} />}
      <header className="flex items-center justify-between gap-4 px-8 pt-6 text-lg">
        {/* White panel: the official logo is made for a light background and would vanish on the dark lobby colour. */}
        <span ref={card} className="rounded-2xl bg-mist px-4 py-2"><Logo className="w-48" /></span>
        <div className="flex items-center gap-6">
          <span className="flex items-center gap-2 text-mist/80" data-testid="connection">
            <span className={`size-2.5 rounded-full ${online ? "bg-in" : "bg-out"}`} aria-hidden />
            {online ? t.online : t.offline}
            {waiting > 0 && <span className="ml-2 text-out">{t.waiting(waiting)}</span>}
          </span>
          <div className="flex rounded-full bg-lobby-2 p-1 text-base" role="group" aria-label="Language">
            {(["en", "es"] as const).map((l) => (
              <button key={l} onClick={() => setLang(l)} aria-pressed={lang === l}
                className={`rounded-full px-4 py-1.5 ${lang === l ? "bg-mist font-semibold text-lobby" : "text-mist/80"}`}>
                {STRINGS[l].langName}
              </button>
            ))}
          </div>
        </div>
      </header>

      <main className="flex flex-1 flex-col">
        {screen.name === "loading" && <div className="flex-1" />}
        {screen.name === "setup" && <Setup t={t} error={screen.error} onSubmit={register} />}
        {screen.name === "types" && (
          <section className="flex flex-1 flex-col items-center justify-center gap-8 px-12 pb-10">
            <h1 className="text-4xl font-semibold">{t.chooseGroup}</h1>
            <p role="alert" className="min-h-8 text-center text-xl font-semibold text-out">{screen.message}</p>
            <div className="grid w-full max-w-4xl gap-5 sm:grid-cols-2">
              {types.map((w) => (
                <button key={w.id} onClick={() => setScreen({ name: "pin", typeId: w.id })}
                  className="min-h-36 rounded-3xl border-b-4 border-black/25 bg-lobby-2 px-8 text-4xl font-semibold active:translate-y-0.5 active:border-b-2 focus-visible:outline-4 focus-visible:outline-brass">
                  {w.name}
                </button>
              ))}
            </div>
          </section>
        )}
        {screen.name === "pin" && (
          <PinScreen key={resting ? "resting" : "in use"} t={t} tz={tz} lang={lang} onSubmit={submitPin} message={screen.message} lockedUntil={lockedUntil}
            group={types.find((w) => w.id === screen.typeId)?.name} onBack={tiles ? home : undefined} />
        )}
        {screen.name === "hours" && (
          <MyHours ticket={screen.who.ticket} name={screen.who.employee.firstName} t={t} lang={lang} tz={tz} onDone={home} onExpired={expired} />
        )}
        {(screen.name === "actions" || screen.name === "offline") && (
          <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col justify-center px-12 pb-10">
            <div className="flex items-start justify-between gap-8">
              <div>
                {screen.name === "actions" ? (
                  <>
                    <h1 className="text-6xl font-bold">{t.hi(screen.who.employee.firstName)}</h1>
                    <p className="mt-4 text-2xl text-mist/80">
                      {screen.who.state === "in" ? t.state.in(fmt(screen.who.since!, tz, lang)) : t.state[screen.who.state]}
                    </p>
                  </>
                ) : (
                  <>
                    <h1 className="text-5xl font-bold">{t.offlineTitle}</h1>
                    <p className="mt-4 max-w-xl text-2xl text-mist/80">{t.offlineBody}</p>
                  </>
                )}
              </div>
              <figure className="shrink-0 text-center">
                <video ref={videoRef} muted playsInline className="h-36 w-48 -scale-x-100 rounded-2xl bg-lobby-2 object-cover" />
                <figcaption className="mt-2 w-48 text-sm text-mist/60">{t.lookAtCamera}</figcaption>
              </figure>
            </div>

            <div className={`mt-10 grid gap-4 ${screen.name === "offline" ? "grid-cols-2" : ""}`}>
              {(screen.name === "offline"
                ? (["in", "out"] as const).map((a): Btn => ({ key: a, type: a, label: t.action[a] }))
                : screen.who.actions.flatMap((a): Btn[] => a === "in" && screen.who.roles.length > 1
                  ? screen.who.roles.map((r) => ({ key: r.id, type: a, label: t.clockInAs(r.name), roleId: r.id }))
                  : [{ key: a, type: a, label: t.action[a] }])
              ).map((b) => (
                <button key={b.key} onClick={() => punch(b.type, b.roleId)}
                  className={`h-24 w-full rounded-3xl border-b-[6px] border-black/25 text-3xl font-bold text-lobby active:translate-y-0.5 active:border-b-2 focus-visible:outline-4 focus-visible:outline-brass ${COLOR[b.type]}`}>
                  {b.label}
                </button>
              ))}
            </div>

            <div className="mt-8 flex items-center justify-between">
              {screen.name === "actions" ? (
                <button onClick={() => setScreen({ name: "hours", who: screen.who })} className="h-16 rounded-2xl bg-lobby-2 px-8 text-2xl font-semibold">{t.myHours}</button>
              ) : <span />}
              <button onClick={home} className="h-16 px-4 text-2xl text-mist/70 underline underline-offset-4">{t.notYou}</button>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

function subscribeOnline(cb: () => void) {
  addEventListener("online", cb);
  addEventListener("offline", cb);
  return () => { removeEventListener("online", cb); removeEventListener("offline", cb); };
}

function subscribeSecond(cb: () => void) {
  const id = setInterval(cb, 1000);
  return () => clearInterval(id);
}
// Current time, ticking each second. null while rendering on the server (no clock mismatch).
const useNow = () => useSyncExternalStore(subscribeSecond, () => Math.floor(Date.now() / 1000) * 1000, () => null);

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "del", "0", "enter"];

function PinScreen({ t, tz, lang, message, lockedUntil, onSubmit, group, onBack }: {
  t: Strings; tz?: string; lang: Lang; message?: string; lockedUntil: number; onSubmit: (pin: string) => void; group?: string; onBack?: () => void;
}) {
  const [pin, setPin] = useState("");
  const now = useNow();
  const locked = now !== null && lockedUntil > now;
  if (locked) message = t.locked(fmt(lockedUntil, tz, lang));

  const press = (k: string) => {
    if (locked) return;
    if (k === "del") setPin((p) => p.slice(0, -1));
    else if (k === "enter") { if (pin.length >= 4) { onSubmit(pin); setPin(""); } }
    else setPin((p) => (p.length < 6 ? p + k : p));
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") press("del");
      else if (e.key === "Enter") press("enter");
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  return (
    <>
      <div className="grid flex-1 gap-8 px-12 pb-6 landscape:grid-cols-2 portrait:content-center">
        <section className="flex flex-col justify-center portrait:items-center portrait:text-center">
          {now !== null && (
            <>
              <p className="text-[8rem] leading-none font-bold tracking-tight tabular-nums">{fmt(now, tz, lang).replace(/\s?[AP]\.?\s?M\.?$/i, "")}
                <span className="ml-3 text-5xl font-semibold text-mist/70">{fmt(now, tz, "en", { hour: "numeric" }).replace(/^\d+\s?/, "")}</span>
              </p>
              <p className="mt-4 text-3xl text-mist/80">{fmt(now, tz, lang, { weekday: "long", month: "long", day: "numeric" })}</p>
            </>
          )}
        </section>
        <section className="flex flex-col items-center justify-center">
          {group && <p className="mb-2 text-xl text-mist/70" data-testid="group">{group}</p>}
          <h1 className="text-3xl font-semibold">{t.enterPin}</h1>
          <div className="mt-5 flex h-6 items-center gap-4" aria-label={`${pin.length} digits entered`}>
            {Array.from({ length: Math.max(4, pin.length) }, (_, i) => (
              <span key={i} className={`size-5 rounded-full ${i < pin.length ? "bg-mist" : "border-2 border-mist/40"}`} />
            ))}
          </div>
          <p role="alert" className="mt-4 min-h-8 max-w-md text-center text-xl font-semibold text-out">{message}</p>
          <div className="mt-4 grid grid-cols-3 gap-4">
            {KEYS.map((k) => (
              <button key={k} onClick={() => press(k)} disabled={locked || (k === "enter" && pin.length < 4)}
                aria-label={k === "del" ? t.del : k === "enter" ? t.enter : k}
                className={`flex size-28 items-center justify-center rounded-2xl border-b-4 border-black/25 active:translate-y-0.5 active:border-b-2 disabled:opacity-40 focus-visible:outline-4 focus-visible:outline-brass ${
                  k === "enter" ? "bg-in text-2xl font-bold text-lobby" : k === "del" ? "bg-lobby-2 text-xl font-semibold" : "bg-lobby-2 text-4xl font-semibold"}`}>
                {k === "del" ? t.del : k === "enter" ? t.enter : k}
              </button>
            ))}
          </div>
          {onBack && <button onClick={onBack} className="mt-6 h-14 rounded-2xl bg-lobby-2 px-8 text-xl font-semibold focus-visible:outline-4 focus-visible:outline-brass">{t.back}</button>}
        </section>
      </div>
      <p className="px-12 pb-6 text-center text-base text-mist/60">{t.photoNote}</p>
    </>
  );
}

function Setup({ t, error, onSubmit }: { t: Strings; error?: boolean; onSubmit: (token: string) => void }) {
  const [code, setCode] = useState("");
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSubmit(code); }} className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center px-8">
      <h1 className="text-5xl font-bold">{t.setupTitle}</h1>
      <p className="mt-4 text-2xl text-mist/80">{t.setupBody}</p>
      <label className="mt-10 text-xl text-mist/70" htmlFor="setup-code">{t.setupCode}</label>
      <input id="setup-code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="ABCD-EFGH"
        className="mt-2 h-16 rounded-2xl bg-mist px-5 text-2xl text-lobby select-text" />
      {error && <p role="alert" className="mt-3 text-xl font-semibold text-out">{t.badCode}</p>}
      <button className="mt-8 h-20 rounded-2xl bg-in text-2xl font-bold text-lobby">{t.setupButton}</button>
    </form>
  );
}
