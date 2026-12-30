import Link from "next/link";
import { DateTime } from "luxon";
import type { RangeView } from "@/server/timesheets.ts";
import type { PunchType } from "@/lib/hours.ts";
import { clock, dateTime, day, hm } from "@/lib/format.ts";
import { localClock, localDate } from "@/lib/time.ts";
import { AddPunch, FixPunch, ScrollToHash } from "./forms.tsx";
import { FlagChip } from "./flags.tsx";

const PUNCH_LABEL: Record<PunchType, string> = { in: "In", break_start: "Break", break_end: "Back", out: "Out" };
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

type Row = RangeView["rows"][number];

export function TimeCard({ row, v, closeHref }: { row: Row; v: RangeView; closeHref: string }) {
  const tz = v.timezone;
  const byId = new Map(row.history.map((p) => [p.id, p]));
  const removed = row.history.filter((p) => p.voided);
  const roles = row.jobs.map((j) => ({ id: j.roleId, name: j.role }));
  const t = row.sheet.totals;
  // The missing half of a shift, and the times that fit: after the punch before it and before the punch after it.
  const missingHalf = (i: number) => {
    const { shifts } = row.sheet, sh = shifts[i], isIn = sh.inAt === null;
    if (!isIn && sh.outAt !== null) return null;
    const near = byId.get((isIn ? sh.punches[0] : sh.punches.at(-1)!).id)!, beside = isIn ? shifts[i - 1]?.punches.at(-1) : shifts[i + 1]?.punches[0];
    const at = beside && byId.get(beside.id)!.at, limit = at !== undefined && Math.abs(at - near.at) < 24 * 3600_000 ? at : null;
    const [from, to] = isIn ? [limit, near.at] : [near.at, limit], word = isIn ? "clock-in" : "clock-out";
    // Times are typed in whole minutes: is there one in between?
    if (from !== null && to !== null && Math.floor((to - 1) / 60_000) * 60_000 <= from)
      return <p className="text-sm text-ink-2">There&apos;s no time left for a {word}: the {isIn ? "punch before" : "next punch"} is at {dateTime(limit!, tz)}. If this punch is a mistake, use Fix to remove it.</p>;
    const when = from === null ? `Before ${dateTime(to!, tz)}.` : to === null ? `After ${dateTime(from, tz)}.` : `Between ${dateTime(from, tz)} and ${dateTime(to, tz)}.`;
    return <AddPunch employeeId={row.employee.id} type={isIn ? "in" : "out"} to={{ id: near.id, at: near.at, roleId: sh.roleId, when }} roles={roles} date={localDate(near.at, tz)} label={`Add ${word}`} />;
  };

  return (
    <>
      {/* Clicking beside the card closes it, like the X. */}
      <Link href={closeHref} aria-hidden tabIndex={-1} className="fixed inset-0 z-10 bg-ink/20" />
      <aside className="fixed inset-y-0 right-0 z-20 h-dvh w-[28rem] max-w-full shrink-0 overflow-y-auto glass-pop rounded-l-3xl px-6 py-8"
        aria-label={`${row.employee.firstName} ${row.employee.lastName} time card`}>
        <ScrollToHash key={row.employee.id} />
        <div className="flex items-start justify-between">
          <h2 className="text-2xl font-bold">{row.employee.firstName} {row.employee.lastName}</h2>
          <Link href={closeHref} aria-label="Close time card" className="px-2 text-2xl leading-none text-ink-2">×</Link>
        </div>
        <p className="text-ink-2">{row.jobs.map((j) => `${j.role} ${money(j.rateCents)}/h`).join(", ")}</p>

        <dl className="mt-5 grid grid-cols-3 gap-2 rounded-2xl bg-pine/5 p-3 text-center tabular-nums">
          <div><dt className="text-sm text-ink-2">Regular</dt><dd className="font-bold">{hm(t.regular)}</dd></div>
          <div><dt className="text-sm text-ink-2">Overtime</dt><dd className="font-bold text-pine">{hm(t.overtime)}</dd></div>
          <div><dt className="text-sm text-ink-2">Total</dt><dd className="font-bold">{hm(t.regular + t.overtime + t.doubleTime)}</dd></div>
        </dl>
        {row.jobs.length > 1 && (
          <p className="mt-2 text-sm text-ink-2">
            {row.jobs.map((j) => { const b = row.sheet.byRole[j.roleId]; return b ? `${j.role}: ${hm(b.regular)} regular${b.overtime ? `, ${hm(b.overtime)} overtime` : ""}` : null; })
              .filter(Boolean).join(". ")}. Overtime counts hours from all jobs together.
          </p>
        )}

        {row.sheet.shifts.length === 0 && <p className="mt-6 text-ink-2">No shifts for these dates.</p>}
        {row.sheet.shifts.length > 0 && (
          <ol className="mt-6 divide-y divide-line border-y border-line">
            {row.sheet.shifts.map((sh, i) => (
              <li key={i} id={`shift-${sh.workday}`} className="scroll-mt-4 py-3 target:bg-flag-bg/40">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-semibold">{day(sh.workday)} <span className="font-normal text-ink-2">{v.roleNames[sh.roleId ?? ""] ?? ""}</span></span>
                  <span className="tabular-nums">{sh.open ? "On shift now" : hm(sh.paidMinutes)}</span>
                </div>
                {sh.flags.length > 0 && <div className="mt-1 flex flex-wrap gap-1">{sh.flags.map((f) => <FlagChip key={f} flag={f} />)}</div>}
                <ul className="mt-2 grid gap-1.5 text-[15px]">
                  {sh.punches.map((sp) => {
                    const p = byId.get(sp.id)!;
                    const before = p.replacesId ? byId.get(p.replacesId) : undefined;
                    return (
                      <li key={p.id}>
                        <div className="grid grid-cols-[3.5rem_1fr_auto] items-baseline gap-2">
                          <span className="text-ink-2">{PUNCH_LABEL[p.type]}</span>
                          <span className="tabular-nums">
                            <span className={p.source === "manager" ? "font-semibold text-pen" : p.source === "system" ? "text-alarm" : ""}>{clock(p.at, tz)}</span>
                            {localDate(p.at, tz) !== sh.workday && <span className="text-ink-2"> ({DateTime.fromMillis(p.at, { zone: tz }).toFormat("ccc")})</span>}
                            {before && <span className="ml-2 text-sm text-ink-2 line-through">was {clock(before.at, tz)}</span>}
                            {p.source === "system" && <span className="ml-2 text-sm text-alarm">automatic</span>}
                            {p.offline && <span className="ml-2 text-sm text-ink-2">offline</span>}
                            {p.source === "portal" && <span className="ml-2 text-sm font-semibold text-pine">Online</span>}
                            {p.photo && p.at >= v.photoCutoff && <a href={`/api/photos/${p.photo}`} target="_blank" className="ml-2 text-sm text-pine underline underline-offset-2">photo</a>}
                          </span>
                          <FixPunch punchId={p.id} date={localDate(p.at, tz)} time={localClock(p.at, tz)} label={`${PUNCH_LABEL[p.type]} ${day(localDate(p.at, tz))} ${clock(p.at, tz)}`} />
                        </div>
                        {p.source !== "kiosk" && p.reason && (
                          <p className={`mt-1 ml-[3.5rem] border-l-2 pl-2 text-sm ${p.source === "manager" ? "border-pen text-pen" : "border-alarm text-alarm"}`}>
                            {p.source === "manager" ? `${v.editors[p.editedBy ?? ""] ?? "Manager"}: ` : ""}{p.reason}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {(sh.open || sh.flags.includes("missing_in") || sh.flags.includes("missing_out") || sh.flags.includes("auto_clock_out") || sh.flags.includes("online_auto_out")) && (
                  <div className="mt-2 ml-[3.5rem]">
                    {missingHalf(i)}
                    {sh.flags.includes("auto_clock_out") && <p className="text-sm text-ink-2">Fix the automatic clock-out time above to pay this shift.</p>}
                    {sh.flags.includes("online_auto_out") && <p className="text-sm text-flag">They didn&apos;t clock out of this online shift. It&apos;s paid up to its scheduled end; fix the time above if they stopped earlier.</p>}
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}

        {removed.length > 0 && (
          <section className="mt-6">
            <h3 className="font-semibold">Removed punches</h3>
            <ul className="mt-2 grid gap-2 text-sm">
              {removed.map((r) => {
                const orig = byId.get(r.replacesId ?? "");
                return (
                  <li key={r.id} className="border-l-2 border-pen pl-2 text-pen">
                    <span className="text-ink-2 line-through">{orig ? `${PUNCH_LABEL[orig.type]} ${day(localDate(orig.at, tz))} ${clock(orig.at, tz)}` : "Punch"}</span>
                    {" "}{v.editors[r.editedBy ?? ""] ?? "Manager"}: {r.reason}
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <div className="mt-6">
          <AddPunch employeeId={row.employee.id} roles={roles} date={v.range.start === v.range.end ? v.range.start : ""} label="Add a missing punch" />
        </div>
      </aside>
    </>
  );
}
