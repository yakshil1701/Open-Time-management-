import { DateTime } from "luxon";

// 2495 -> "41h 35m". Minutes may be fractional (exact seconds); round only for display.
export function hm(minutes: number) {
  const m = Math.round(minutes);
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

export const clock = (at: number, tz: string) => DateTime.fromMillis(at, { zone: tz }).toFormat("h:mm a");
export const clockZone = (at: number, tz: string) => DateTime.fromMillis(at, { zone: tz }).toFormat("h:mm a ZZZZ"); // 1:30 AM EDT
export const day = (date: string) => DateTime.fromISO(date).toFormat("ccc, MMM d"); // Mon, Nov 2
export const dateTime = (at: number, tz: string) => DateTime.fromMillis(at, { zone: tz }).toFormat("MMM d, h:mm a");
export const range = (start: string, end: string) =>
  `${DateTime.fromISO(start).toFormat("MMM d")} to ${DateTime.fromISO(end).toFormat("MMM d, yyyy")}`;
// How a day, week or month is named on screen: "Mon, Nov 2, 2026", "Nov 1 to Nov 7, 2026", "November 2026".
export const rangeLabel = (by: "day" | "week" | "month", r: { start: string; end: string }) =>
  by === "day" ? DateTime.fromISO(r.start).toFormat("ccc, MMM d, yyyy") : by === "month" ? DateTime.fromISO(r.start).toFormat("LLLL yyyy") : range(r.start, r.end);
// Any two dates: one day, a whole month by its name, or "Nov 3 to Nov 17, 2026".
export const datesLabel = (r: { start: string; end: string }) =>
  rangeLabel(r.start === r.end ? "day" : r.start.endsWith("-01") && DateTime.fromISO(r.start).endOf("month").toISODate() === r.end ? "month" : "week", r);

// A list under a heading per worker type, by name; people without a type come last. `on` false: one group with no heading.
export function groupByType<T extends { workerType: string }>(list: T[], on = true) {
  if (!on) return [{ type: "", rows: list }];
  const names = [...new Set(list.map((x) => x.workerType))].sort((a, b) => Number(!a) - Number(!b) || a.localeCompare(b));
  return names.map((name) => ({ type: name || "No worker type", rows: list.filter((x) => x.workerType === name) }));
}

// An address's query string. A list becomes the name repeated (?location=a&location=b); empty values are left out.
export const query = (o: Record<string, string | string[] | null | undefined>) =>
  new URLSearchParams(Object.entries(o).flatMap(([k, v]) => [v ?? []].flat().filter(Boolean).map((x) => [k, x]))).toString();
