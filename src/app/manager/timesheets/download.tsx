"use client";
import { useRouter } from "next/navigation";

// Download Excel: just the table on screen, or the table plus every shift (date, day, in, out). For one person (`one`) there is
// nothing to choose: the file always lists their shifts. The page refreshes afterwards so Recent downloads shows it.
const button = "flex h-10 cursor-pointer list-none items-center rounded-full bg-pine px-5 font-semibold text-white shadow-sm hover:bg-pine/90";
export function DownloadMenu({ href, one }: { href: string; one: boolean }) {
  const router = useRouter();
  const item = (url: string, title: string, note: string) => (
    <a href={url} download className="block rounded-xl px-3 py-2 hover:bg-pine/5"
      onClick={(e) => { e.currentTarget.closest("details")?.removeAttribute("open"); setTimeout(() => router.refresh(), 1500); }}>
      <span className="block font-semibold">{title}</span>
      <span className="block text-sm text-ink-2">{note}</span>
    </a>
  );
  if (one) return <a href={href} download className={button} onClick={() => setTimeout(() => router.refresh(), 1500)}>Download Excel</a>;
  return (
    <details className="relative">
      <summary className={`${button} [&::-webkit-details-marker]:hidden`}>
        Download Excel <span aria-hidden className="ml-2 text-sm">▾</span>
      </summary>
      <div className="absolute right-0 z-20 mt-2 w-80 glass-pop rounded-2xl p-2 text-ink">
        {item(href, "Just this table", "Hours and pay for each person and job.")}
        {item(`${href}&shifts=1`, "This table and every shift", "Opens on each shift's date, clock-in and clock-out. The table is on the Summary tab.")}
      </div>
    </details>
  );
}
