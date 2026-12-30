"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Section } from "@/lib/access-levels.ts";

// Simple line icons (24x24, drawn with the text color). Decorative: each link says its name.
const ICONS = {
  now: "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z",
  schedule: "M8 3v4M16 3v4M3 10h18M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z",
  timesheets: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Zm0 0v5h5M9 13h6M9 17h4",
  requests: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10ZM8 9h8M8 13h5",
  people: "M16 20v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM22 20v-1a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8",
  departments: "M12 3 2 8l10 5 10-5-10-5ZM2 13l10 5 10-5M2 18l10 5 10-5",
  kiosks: "M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2ZM11 18h2",
  staff: "M12 3 4 6v6c0 4.5 3.4 7.8 8 9 4.6-1.2 8-4.5 8-9V6l-8-3ZM9 12l2 2 4-4",
  settings: "M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M16 4v4M10 10v4M18 16v4",
  open: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5",
};
function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="size-5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={ICONS[name]} />
    </svg>
  );
}

// Daily work first, then what's set up once and changed now and then. A group with nothing they can open is left out.
const GROUPS = [
  { name: "Every day", links: [
    { href: "/manager/now", label: "Who's working now", icon: "now", section: "now" },
    { href: "/manager/schedule", label: "Schedule", icon: "schedule", section: "schedule" },
    { href: "/manager/timesheets", label: "Timesheets", icon: "timesheets", section: "timesheets" },
    { href: "/manager/requests", label: "Correction requests", icon: "requests", section: "requests" },
  ] },
  { name: "Setup", links: [
    { href: "/manager/employees", label: "People", icon: "people", section: "people" },
    { href: "/manager/departments", label: "Departments and jobs", icon: "departments", section: "departments" },
    { href: "/manager/kiosks", label: "Kiosks", icon: "kiosks", section: "kiosks" },
    { href: "/manager/staff", label: "Staff access", icon: "staff", section: "staff" },
    { href: "/manager/settings", label: "Settings", icon: "settings", section: "settings" },
  ] },
] as const;

const item = "flex items-center gap-3 rounded-full px-3.5 py-2";

// levels: their access per section; a link shows when they can open its section.
export function Nav({ levels, openRequests }: { levels: Record<Section, number>; openRequests: number }) {
  const path = usePathname();
  return (
    <nav className="mt-5 mb-3 flex flex-col gap-1 text-[15px]">
      {GROUPS.map((g) => ({ ...g, links: g.links.filter((l) => levels[l.section] > 0) })).filter((g) => g.links.length).map((g) => (
        <div key={g.name} role="group" aria-label={g.name} className="mb-3 flex flex-col gap-1">
          <p aria-hidden className="px-3.5 text-sm font-semibold text-ink-2">{g.name}</p>
          {g.links.map((l) => {
            const on = path.startsWith(l.href);
            return (
              <Link key={l.href} href={l.href} aria-current={on ? "page" : undefined}
                className={`${item} ${on ? "bg-pine font-semibold text-white shadow-md shadow-pine/25" : "text-ink-2 hover:bg-white/80 hover:text-ink"}`}>
                <Icon name={l.icon} />
                <span className="flex-1">{l.label}</span>
                {l.section === "requests" && openRequests > 0 && <span className="rounded-full bg-pen px-2 text-xs font-bold text-white" aria-label={`${openRequests} waiting`}>{openRequests}</span>}
              </Link>
            );
          })}
        </div>
      ))}
      <a href="/kiosk" className={`${item} text-ink-2 hover:bg-white/80 hover:text-ink`}><Icon name="open" />Open the kiosk</a>
    </nav>
  );
}
