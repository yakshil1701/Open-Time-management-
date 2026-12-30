// The employee portal: their own upcoming schedule and total hours, phone first. Clock in and out here only for an online
// shift; in person, that's the kiosk.
import Link from "next/link";
import { Suspense } from "react";
import { getDb } from "@/server/db/client.ts";
import { personPortal } from "@/server/schedule.ts";
import { portalRequests } from "@/server/requests.ts";
import { requirePerson } from "@/server/session.ts";
import { clock, dateTime, day, hm, rangeLabel } from "@/lib/format.ts";
import { localDate } from "@/lib/time.ts";
import { logoutAction } from "../login/actions.ts";
import { Logo } from "../logo.tsx";
import { Chevron } from "../chevron.tsx";
import { Refresh } from "../manager/now/refresh.tsx";
import { OnlineClock } from "./clock.tsx";
import { RequestForm } from "./request.tsx";

// The same choices as My hours on the kiosk.
const KINDS: Record<string, string> = { missed_in: "I forgot to clock in", missed_out: "I forgot to clock out", wrong_time: "A time is wrong",
  missing_shift: "A whole shift is missing", other: "Something else" };

export default function PersonPage({ searchParams }: PageProps<"/portal">) {
  return (
    <main className="w-full px-4 py-6 text-ink sm:px-8 sm:py-10 lg:px-12">
      <Suspense fallback={<p className="text-ink-2">Loading your schedule…</p>}><Portal searchParams={searchParams} /></Suspense>
    </main>
  );
}

async function Portal({ searchParams }: Pick<PageProps<"/portal">, "searchParams">) {
  const { actor, firstName } = await requirePerson();
  const q = await searchParams;
  const p = await personPortal(getDb(), actor, { by: q.view === "month" ? "month" : "week", date: typeof q.date === "string" ? q.date : undefined }), tz = p.timezone;
  const asks = await portalRequests(getDb(), actor);
  const time = (s: { startAt: number; endAt: number }) => `${clock(s.startAt, tz)} to ${clock(s.endAt, tz)}`;
  const when = (date: string) => (date === p.today ? "Today" : day(date));
  const href = (view: "week" | "month", date?: string) => `/portal?${new URLSearchParams({ view, ...(date && { date }) })}`;
  const unit = p.by === "week" ? "week" : "month";
  const title = p.current ? `This ${unit}` : rangeLabel(p.by, p);
  const tab = (on: boolean) => `rounded-full px-4 py-1.5 font-semibold ${on ? "bg-pine text-white" : "text-ink-2"}`;
  return (
    <>
      <Refresh seconds={60} />
      <header>
        <div className="flex items-center justify-between gap-4">
          <Logo className="w-48 sm:w-56" />
          <form action={logoutAction}><button className="py-1 text-pine underline underline-offset-2">Sign out</button></form>
        </div>
        <h1 className="mt-5 text-2xl font-bold">Hi, {firstName}</h1>
      </header>
      {p.online.length > 0 && <OnlineClock shifts={p.online.map((s) => ({
        id: s.id, time: `${when(localDate(s.startAt, tz))}, ${time(s)}`, job: s.job, canIn: s.canIn, canOut: s.canOut,
        note: s.outAt !== null ? `Clocked out at ${clock(s.outAt, tz)}${s.auto ? ", automatically at the end of the shift" : ""}.`
          : s.canOut ? `Clocked in at ${clock(s.inAt!, tz)}. Clock out when you finish.`
          : s.inAt !== null ? "Clocked out." : s.ended ? "This shift has ended." : s.canIn ? `Clock in by ${clock(s.endAt, tz)}.`
          : s.early ? `Clock in opens at ${clock(s.opensAt, tz)}.` : "Clock out of your other shift first.",
      }))} />}

      {/* Wide screens: next shift and hours on the left, the shift list on the right. Phones: one column. */}
      <div className="lg:grid lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:items-start lg:gap-10">
      <div>
      <section aria-labelledby="next" className="mt-6 rounded-3xl bg-linear-to-br from-pine to-lobby p-6 text-mist shadow-lg shadow-pine/20" data-testid="next-shift">
        <h2 id="next" className="font-semibold text-brass">Next shift</h2>
        {p.nextShift ? (
          <>
            <p className="mt-1 text-2xl font-bold">{when(p.nextShift.date)}</p>
            <p className="text-xl tabular-nums">{time(p.nextShift)}</p>
            <p className="mt-1">{p.nextShift.online ? <span className="font-semibold">Online, </span> : p.nextShift.location && <span className="font-semibold" data-testid="next-location">{p.nextShift.location} location, </span>}{p.nextShift.job}{p.nextShift.note && `: ${p.nextShift.note}`}</p>
          </>
        ) : <p className="mt-1 text-lg">Nothing scheduled yet.</p>}
      </section>

      <nav aria-label="Show" className="mt-8 flex flex-wrap items-center justify-between gap-3">
        <div className="glass flex rounded-full p-1">
          <Link href={href("week")} aria-current={p.by === "week" ? "page" : undefined} className={tab(p.by === "week")}>Week</Link>
          <Link href={href("month")} aria-current={p.by === "month" ? "page" : undefined} className={tab(p.by === "month")}>Month</Link>
        </div>
        <div className="glass flex items-center rounded-full">
          <Link href={href(p.by, p.previous)} className="px-3 py-1.5 text-xl text-ink-2" aria-label={`Previous ${unit}`}><Chevron back /></Link>
          <span className="px-1 font-semibold" data-testid="range">{rangeLabel(p.by, p)}</span>
          <Link href={href(p.by, p.next)} className="px-3 py-1.5 text-xl text-ink-2" aria-label={`Next ${unit}`}><Chevron /></Link>
        </div>
      </nav>

      <section aria-labelledby="hours" className="mt-6">
        <h2 id="hours" className="text-xl font-bold">Total hours worked</h2>
        <dl className="mt-3 glass rounded-2xl" data-testid="hours">
          <Hours label={title} note={p.by === "week" ? `Your limit is ${+(p.limit / 60).toFixed(2)} hours` : rangeLabel("week", p)}
            minutes={p.worked.minutes} alarm={p.by === "week" && p.worked.minutes > p.limit} />
        </dl>
        {p.worked.onShift && <p className="mt-2 text-sm text-ink-2">You&apos;re on shift now. These hours are added when you clock out.</p>}
        {p.worked.waiting > 0 && (
          <p className="mt-2 text-sm text-flag">{p.worked.waiting === 1 ? "1 shift has" : `${p.worked.waiting} shifts have`} a missing clock-in or clock-out and isn&apos;t counted until your manager fixes it.</p>
        )}
      </section>

      <section aria-labelledby="fix" className="mt-8">
        <h2 id="fix" className="text-xl font-bold">Ask for a correction</h2>
        <p className="text-sm text-ink-2">Something wrong with your hours this week or last week? Your manager fixes it and answers here.</p>
        {asks.requests.length > 0 && (
          <ul className="mt-3 divide-y divide-line glass rounded-2xl text-[15px]" data-testid="requests">
            {asks.requests.map((r) => (
              <li key={r.id} className="px-4 py-3">
                <span className="font-semibold">{day(r.workDate)}</span>: {KINDS[r.kind]}.{" "}
                {r.status === "open" ? <span className="text-ink-2">Waiting for your manager.</span>
                  : <span className={r.status === "resolved" ? "text-pine" : "text-ink-2"}>{r.status === "resolved" ? "Fixed" : "No change"}{r.resolution ? `: ${r.resolution}` : "."}</span>}
              </li>
            ))}
          </ul>
        )}
        <RequestForm dates={asks.dates.map((d) => ({ value: d, label: d === p.today ? "Today" : day(d) }))} kinds={KINDS} />
      </section>
      </div>

      <section aria-labelledby="schedule" className="mt-8 lg:mt-6">
        <h2 id="schedule" className="flex justify-between gap-4 text-xl font-bold"><span>Your shifts</span><span className="text-base font-normal text-ink-2 tabular-nums">{hm(p.planned)} planned</span></h2>
        {p.updatedAt && <p className="text-sm text-ink-2">Last changed {dateTime(p.updatedAt, tz)}</p>}
        {p.shifts.length === 0 ? <p className="mt-3 glass rounded-2xl px-4 py-3">No shifts {p.current ? `this ${unit}` : "on these dates"}. Your manager adds them here.</p> : (
          <ul className="mt-3 divide-y divide-line glass rounded-2xl" data-testid="shifts">
            {p.shifts.map((s) => (
              <li key={s.id} className={`flex flex-wrap justify-between gap-x-4 px-4 py-3 ${s.over ? "text-ink-2" : ""}`}>
                <span className="font-semibold">{when(s.date)}{s.over && <span className="font-normal"> (past)</span>}</span>
                <span className="tabular-nums">{time(s)}</span>
                <span className="w-full text-sm text-ink-2">{s.online ? <span className="font-semibold text-pine">Online, </span> : s.location && <span className="font-semibold text-ink">{s.location} location, </span>}{s.job}{s.note && `: ${s.note}`}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      </div>
    </>
  );
}

function Hours({ label, note, minutes, alarm }: { label: string; note: string; minutes: number; alarm?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3">
      <dt><span className="font-semibold">{label}</span><span className="block text-sm text-ink-2">{note}</span></dt>
      <dd className={`text-xl font-bold tabular-nums ${alarm ? "text-alarm" : ""}`}>{hm(minutes)}</dd>
    </div>
  );
}
