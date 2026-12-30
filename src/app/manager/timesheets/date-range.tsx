"use client";
import { useRef, useState } from "react";
import { DateTime } from "luxon";
import { range } from "@/lib/format.ts";
import { field } from "../ui.tsx";
import { Chevron } from "../../chevron.tsx";

const plusMonths = (first: string, n: number) => DateTime.fromISO(first).plus({ months: n }).toISODate()!;

// Two dates on one calendar, like booking a trip: the first click is the first day, the second click the last day.
// Sends `from` and `to` with the form. ponytail: no arrow-key moves between days (Tab works); add if keyboard users ask.
export function DateRange({ start, end, today, weekStart }: { start: string; end: string; today: string; weekStart: number }) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(start);
  const [to, setTo] = useState<string | null>(end); // null: waiting for the last day
  const [hover, setHover] = useState<string | null>(null);
  const [month, setMonth] = useState(`${start.slice(0, 7)}-01`);
  const button = useRef<HTMLButtonElement>(null);
  const last = to ?? (hover && hover > from ? hover : from);
  const label = from === last ? DateTime.fromISO(from).toFormat("ccc, MMM d, yyyy") : range(from, last);

  const close = () => { setOpen(false); button.current?.focus(); };
  const pick = (d: string) => {
    if (to !== null || d < from) { setFrom(d); setTo(null); }
    else { setTo(d); close(); }
  };
  const heads = Array.from({ length: 7 }, (_, i) => DateTime.fromISO("2026-11-01").plus({ days: weekStart + i }).toFormat("ccc").slice(0, 2)); // Nov 1, 2026 is a Sunday

  const calendar = (first: string) => {
    const m = DateTime.fromISO(first);
    const blanks = (m.weekday % 7 - weekStart + 7) % 7;
    const days = Array.from({ length: m.daysInMonth! }, (_, i) => m.plus({ days: i }).toISODate()!);
    return (
      <div key={first} className="w-64">
        <h3 className="text-center font-semibold">{m.toFormat("LLLL yyyy")}</h3>
        <div className="mt-2 grid grid-cols-7 gap-y-1 text-center text-sm" onMouseLeave={() => setHover(null)}>
          {heads.map((h) => <span key={h} className="pb-1 text-ink-2">{h}</span>)}
          {Array.from({ length: blanks }, (_, i) => <span key={`blank-${i}`} />)}
          {days.map((d) => {
            const edge = d === from || d === last, inside = d > from && d < last;
            return (
              <button key={d} type="button" onClick={() => pick(d)} onMouseEnter={() => setHover(d)} aria-pressed={edge}
                aria-label={DateTime.fromISO(d).toFormat("ccc, MMM d, yyyy")}
                className={`h-9 tabular-nums ${edge ? "rounded-full bg-pine font-semibold text-white" : inside ? "bg-pine/10" : "rounded-full hover:bg-pine/5"} ${d === today && !edge ? "font-bold text-pine" : ""}`}>
                {Number(d.slice(8))}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="relative grid gap-1 text-sm" onKeyDown={(e) => { if (e.key === "Escape" && open) close(); }}>
      <span className="font-semibold" id="dates-label">Dates</span>
      <button ref={button} type="button" aria-labelledby="dates-label dates-value" aria-expanded={open} onClick={() => setOpen(!open)}
        className={`${field} min-w-64 text-left text-base`}>
        <span id="dates-value">{label}</span>
      </button>
      <input type="hidden" name="from" value={from} />
      <input type="hidden" name="to" value={to ?? from} />
      {open && (
        <>
          <div className="fixed inset-0 z-20" onClick={close} aria-hidden />
          <div role="dialog" aria-label="Pick dates" className="absolute top-full left-0 z-30 mt-2 glass-pop rounded-3xl p-4">
            <p className="mb-3 text-ink-2" aria-live="polite">{to === null ? "Now pick the last day." : "Pick the first day."}</p>
            <div className="flex items-start gap-4">
              <button type="button" onClick={() => setMonth(plusMonths(month, -1))} aria-label="Previous month" className="h-8 w-8 rounded-full text-lg hover:bg-pine/5"><Chevron back /></button>
              {calendar(month)}
              {calendar(plusMonths(month, 1))}
              <button type="button" onClick={() => setMonth(plusMonths(month, 1))} aria-label="Next month" className="h-8 w-8 rounded-full text-lg hover:bg-pine/5"><Chevron /></button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
