"use client";
// "My hours" on the kiosk: a person's own shifts for this or last week, and a 3-tap correction request.
import { useEffect, useState } from "react";
import { hm } from "@/lib/format.ts";
import type { Lang, Strings } from "./strings.ts";

type Day = { workday: string; role: string; inAt: number | null; outAt: number | null; paidMinutes: number; unpaidBreakMinutes: number; status: "ok" | "pending" | "open"; edited: boolean };
type Hours = {
  period: { start: string; end: string }; totals: { regular: number; overtime: number; doubleTime: number }; dates: string[]; days: Day[];
  requests: { workDate: string; kind: string; status: string; resolution: string | null }[];
};

const post = (body: unknown) => fetch("/api/kiosk/hours", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const locale = (lang: Lang) => (lang === "es" ? "es-US" : "en-US");
const dayLabel = (date: string, lang: Lang) =>
  new Intl.DateTimeFormat(locale(lang), { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));
const time = (at: number, tz: string | undefined, lang: Lang) =>
  new Intl.DateTimeFormat(locale(lang), { hour: "numeric", minute: "2-digit", timeZone: tz }).format(at);

const tab = (on: boolean) => `rounded-full px-5 py-2 ${on ? "bg-mist font-semibold text-lobby" : "text-mist/80"}`;
const big = "h-16 rounded-2xl px-8 text-2xl font-semibold";

export function MyHours({ ticket, name, t, lang, tz, onDone, onExpired }: {
  ticket: string; name: string; t: Strings; lang: Lang; tz?: string; onDone: () => void; onExpired: () => void;
}) {
  const [which, setWhich] = useState<"current" | "previous">("current");
  const [data, setData] = useState<Hours | null>(null);
  const [asking, setAsking] = useState<{ day?: string } | null>(null); // null: the list; {}: pick a day; {day}: what's wrong
  const [kind, setKind] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [taps, setTaps] = useState(0);
  const [reload, setReload] = useState(0);

  // Closes after 30 seconds without a tap.
  useEffect(() => {
    const id = setTimeout(onDone, 30_000);
    return () => clearTimeout(id);
  }, [taps, onDone]);

  useEffect(() => {
    let alive = true;
    post({ ticket, which }).then(async (r) => {
      if (r.status === 401) return onExpired();
      const d = await r.json();
      if (alive) setData(d);
    }).catch(() => alive && setNotice({ ok: false, text: t.failed }));
    return () => { alive = false; };
  }, [ticket, which, reload, onExpired, t.failed]);

  const show = (w: "current" | "previous") => { setWhich(w); setData(null); setAsking(null); };
  const send = async () => {
    if (!asking?.day || !kind) return;
    const r = await post({ ticket, request: { workDate: asking.day, kind, note: note.trim() || undefined } }).catch(() => null);
    if (!r) return setNotice({ ok: false, text: t.failed });
    if (r.status === 401) return onExpired();
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return setNotice({ ok: false, text: d.error ?? t.failed });
    setAsking(null); setKind(null); setNote("");
    setNotice({ ok: true, text: t.sent });
    setReload((x) => x + 1);
  };
  const requestFor = (date: string) => data?.requests.find((r) => r.workDate === date);
  const openRequest = (date: string) => requestFor(date)?.status === "open";
  const total = data ? data.totals.regular + data.totals.overtime + data.totals.doubleTime : 0;
  const overtime = data ? data.totals.overtime + data.totals.doubleTime : 0;

  return (
    <div onPointerDown={() => setTaps((x) => x + 1)} className="mx-auto flex w-full max-w-4xl flex-1 flex-col px-12 pt-6 pb-8">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <h1 className="text-5xl font-bold">{t.hoursTitle(name)}</h1>
          {data && <p className="mt-2 text-2xl text-mist/80">{dayLabel(data.period.start, lang)} {t.through} {dayLabel(data.period.end, lang)}</p>}
        </div>
        <div className="flex rounded-full bg-lobby-2 p-1 text-lg" role="group" aria-label="Week">
          <button onClick={() => show("current")} aria-pressed={which === "current"} className={tab(which === "current")}>{t.thisPeriod}</button>
          <button onClick={() => show("previous")} aria-pressed={which === "previous"} className={tab(which === "previous")}>{t.lastPeriod}</button>
        </div>
      </div>

      {notice && <p role={notice.ok ? "status" : "alert"} className={`mt-6 rounded-2xl px-5 py-3 text-xl font-semibold ${notice.ok ? "bg-in text-lobby" : "bg-out text-lobby"}`}>{notice.text}</p>}
      {!data && <p className="mt-8 text-2xl text-mist/70">{t.loading}</p>}

      {data && !asking && (
        <>
          <p className="mt-6 text-3xl"><span className="font-bold">{t.worked(hm(total), overtime ? hm(overtime) : null)}</span></p>
          <ul className="mt-4 divide-y divide-mist/15 border-y border-mist/15 overflow-y-auto">
            {data.days.length === 0 && <li className="py-4 text-xl text-mist/70">{t.noShifts}</li>}
            {data.days.map((d, i) => {
              const req = requestFor(d.workday);
              return (
                <li key={i} className="grid grid-cols-[9rem_1fr_auto] items-baseline gap-6 py-3 text-xl">
                  <span className="font-semibold">{dayLabel(d.workday, lang)}</span>
                  <span>
                    <span className="tabular-nums">{d.inAt ? time(d.inAt, tz, lang) : "?"} {t.through} {d.outAt ? time(d.outAt, tz, lang) : "…"}</span>
                    <span className="block text-base text-mist/60">
                      {[d.role, d.unpaidBreakMinutes ? t.meal(Math.round(d.unpaidBreakMinutes)) : null, d.edited ? t.changedByManager : null].filter(Boolean).join(", ")}
                    </span>
                    {req && <span className="block text-base text-brass">{t.requestStatus[req.status]}{req.resolution ? `: ${req.resolution}` : ""}</span>}
                  </span>
                  <span className={`font-semibold tabular-nums ${d.status === "ok" ? "" : "text-out"}`}>
                    {d.status === "open" ? t.onShiftNow : d.status === "pending" ? t.pending : hm(d.paidMinutes)}
                  </span>
                </li>
              );
            })}
          </ul>
          <div className="mt-auto flex items-center justify-between pt-6">
            <button onClick={() => { setNotice(null); setAsking({}); }} disabled={!data.dates.length} className={`${big} bg-lobby-2 disabled:opacity-40`}>{t.requestFix}</button>
            <button onClick={onDone} className={`${big} bg-mist px-10 font-bold text-lobby`}>{t.close}</button>
          </div>
          <p className="mt-3 text-center text-base text-mist/60">{t.closesSoon}</p>
        </>
      )}

      {data && asking && !asking.day && (
        <>
          <h2 className="mt-6 text-3xl font-bold">{t.pickDay}</h2>
          <div className="mt-4 grid grid-cols-4 gap-3">
            {data.dates.map((date) => (
              <button key={date} onClick={() => setAsking({ day: date })} disabled={openRequest(date)}
                className="h-16 rounded-2xl bg-lobby-2 text-xl font-semibold disabled:opacity-40">{dayLabel(date, lang)}</button>
            ))}
          </div>
          <button onClick={() => setAsking(null)} className={`${big} mt-auto w-fit bg-lobby-2`}>{t.back}</button>
        </>
      )}

      {data && asking?.day && (
        <>
          <h2 className="mt-6 text-3xl font-bold">{dayLabel(asking.day, lang)}: {t.whatsWrong}</h2>
          <div className="mt-4 grid grid-cols-2 gap-3">
            {Object.entries(t.kinds).map(([k, label]) => (
              <button key={k} onClick={() => setKind(k)} aria-pressed={kind === k}
                className={`h-16 rounded-2xl text-xl font-semibold ${kind === k ? "bg-mist text-lobby" : "bg-lobby-2"}`}>{label}</button>
            ))}
          </div>
          <label className="mt-5 grid gap-2 text-xl text-mist/80">
            {kind === "other" ? t.noteRequired : t.noteLabel}
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} className="h-14 rounded-2xl bg-mist px-4 text-xl text-lobby select-text" />
          </label>
          <div className="mt-auto flex justify-between pt-6">
            <button onClick={() => { setAsking({}); setKind(null); }} className={`${big} bg-lobby-2`}>{t.back}</button>
            <button onClick={send} disabled={!kind || (kind === "other" && !note.trim())} className={`${big} bg-in font-bold text-lobby disabled:opacity-40`}>{t.send}</button>
          </div>
        </>
      )}
    </div>
  );
}
