import { DateTime } from "luxon";

type LocalTime =
  | { ok: true; at: number }
  | { ok: false; error: "invalid" | "gap" }
  | { ok: false; error: "ambiguous"; options: [number, number] }; // earlier first

// A date + clock time typed by a manager, in the organization's timezone, to an exact instant.
// The night clocks fall back, 1:30 AM happens twice ("ambiguous"); the night they spring
// forward, 2:30 AM never happens ("gap"). Both need a human decision, never a guess.
export function localToUtc(date: string, time: string, tz: string): LocalTime {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date), t = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!d || !t) return { ok: false, error: "invalid" };
  const wall = DateTime.fromObject({ year: +d[1], month: +d[2], day: +d[3], hour: +t[1], minute: +t[2] }, { zone: "utc" });
  if (!wall.isValid) return { ok: false, error: "invalid" };

  const label = wall.toFormat("yyyy-MM-dd HH:mm");
  const offsets = new Set([-12, 12].map((h) => DateTime.fromMillis(wall.toMillis() + h * 3600_000, { zone: tz }).offset));
  const matches = [...offsets]
    .map((offset) => wall.toMillis() - offset * 60_000)
    .filter((at) => DateTime.fromMillis(at, { zone: tz }).toFormat("yyyy-MM-dd HH:mm") === label)
    .sort((a, b) => a - b);

  if (matches.length === 2) return { ok: false, error: "ambiguous", options: [matches[0], matches[1]] };
  if (matches.length === 1) return { ok: true, at: matches[0] };
  return { ok: false, error: "gap" };
}

export const localDate = (at: number, tz: string) => DateTime.fromMillis(at, { zone: tz }).toISODate()!;
export const localClock = (at: number, tz: string) => DateTime.fromMillis(at, { zone: tz }).toFormat("HH:mm");
