import { MUST_FIX } from "@/server/timesheets.ts";
import type { Flag } from "@/lib/hours.ts";

const FLAG_LABEL: Record<Flag, string> = {
  missing_in: "Missing clock-in", missing_out: "Missing clock-out", auto_clock_out: "Auto clocked out",
  unpaired_break: "Break not ended",
  long_shift: "Long shift", offline: "Recorded offline", edited: "Edited", online_auto_out: "Online, auto clocked out (paid)",
};

// Red: pays nothing until fixed. Amber: worth a look. Blue: already corrected by a manager.
export function FlagChip({ flag }: { flag: Flag }) {
  const tone = MUST_FIX.includes(flag) ? "bg-alarm/10 text-alarm" : flag === "edited" ? "bg-pen/10 text-pen"
    : flag === "offline" ? "bg-paper text-ink-2" : "bg-flag-bg text-flag";
  return <span className={`inline-block rounded-md px-2 py-0.5 text-sm font-semibold ${tone}`}>{FLAG_LABEL[flag]}</span>;
}
