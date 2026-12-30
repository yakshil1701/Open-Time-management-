import Link from "next/link";

type Type = { id: string; name: string; active: boolean };

// One worker type at a time, or everyone: above the other filters on every page that lists people. Hidden until the
// organization has more than one type. `count` is how many are listed for a type (null: all of them).
export function TypeTabs({ types, value, count, href }: { types: Type[]; value: string[]; count: (typeId: string | null) => number; href: (typeId: string | null) => string }) {
  if (types.length < 2) return null;
  const tab = (id: string | null, name: string) => {
    const current = id ? value.length === 1 && value[0] === id : !value.length;
    return (
      <Link key={name} href={href(id)} aria-current={current ? "page" : undefined}
        className={`rounded-full border px-5 py-2 font-semibold ${current ? "border-pine bg-pine text-white" : "border-line bg-white/80 hover:bg-white"}`}>
        {name} <span className={`font-normal tabular-nums ${current ? "" : "text-ink-2"}`}>{count(id)}</span>
      </Link>
    );
  };
  return (
    <nav aria-label="Worker types" className="mt-4 flex flex-wrap gap-2 print:hidden">
      {tab(null, "All")}
      {types.filter((t) => t.active || value.includes(t.id) || count(t.id) > 0).map((t) => tab(t.id, t.name))}
    </nav>
  );
}

// Keeps the open tab when the filters below it are applied.
export const KeepType = ({ value }: { value: string[] }) => value.map((id) => <input key={id} type="hidden" name="type" value={id} />);

export const TypeHeading = ({ type, count }: { type: string; count: number }) =>
  <h3 className="mt-4 font-semibold">{type} <span className="font-normal text-ink-2">({count})</span></h3>;
