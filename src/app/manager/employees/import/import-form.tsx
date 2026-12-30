"use client";
import { useActionState, useState } from "react";
import { csvLine, parseCsv } from "@/lib/csv.ts";
import { COLUMNS, columnOf, type Column } from "@/lib/import-columns.ts";
import { fileToCsv } from "@/lib/xlsx-read.ts";
import { importAction } from "../../admin-actions.ts";
import { Field, field, keep, primary, secondary } from "../../ui.tsx";

// The uploaded file as an editable table. Every column is shown; `as` says what it's imported as (null: left out).
type Sheet = { name: string; columns: { heading: string; as: Column | null }[]; rows: { id: number; cells: string[] }[] }; // id: its row in the file
const ALL = Object.keys(COLUMNS) as Column[];
const names = (list: string[]) => list.join(", ");

async function open(file: File): Promise<Sheet> {
  const all = parseCsv(await fileToCsv(await file.arrayBuffer()));
  const top = Math.max(0, all.findIndex((r) => r.filter(columnOf).length > 1)); // a title above the column names is skipped
  const rows = all.slice(top + 1);
  if (!rows.length) throw new Error("The file has no people in it. The first row should be the column names.");
  const taken = new Set<Column>();
  const columns = Array.from({ length: Math.max(...all.slice(top).map((r) => r.length)) }, (_, i) => {
    const heading = all[top][i]?.trim() ?? "", as = columnOf(heading);
    return { i, heading: heading || `Column ${i + 1}`, as: as && !taken.has(as) ? (taken.add(as), as) : null, empty: !heading && !rows.some((r) => r[i]?.trim()) };
  }).filter((c) => !c.empty);
  return { name: file.name, columns: columns.map(({ heading, as }) => ({ heading, as })), rows: rows.map((r, n) => ({ id: top + n + 2, cells: columns.map((c) => r[c.i]?.trim() ?? "") })) };
}

export function ImportForm({ locations, jobs }: { locations: string[]; jobs: string[] }) {
  const [last, action, pending] = useActionState(importAction, null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [fileError, setFileError] = useState("");
  // The rows as last checked, in order, and those edited since: the answer no longer describes them. "all": something for everyone changed.
  const [sent, setSent] = useState<number[]>([]);
  const [edited, setEdited] = useState<Set<number> | "all">("all");

  if (last?.created?.length) return <Imported people={last.created} />;

  const has = (c: Column) => !!sheet?.columns.some((x) => x.as === c);
  const used = sheet?.columns.flatMap((c, i) => (c.as ? [{ i, as: c.as }] : [])) ?? [];
  const leftOut = sheet?.columns.filter((c) => !c.as).map((c) => c.heading) ?? [];
  // Only the columns we import are sent. A row with nothing in them is skipped.
  const filled = sheet?.rows.filter((r) => used.some((c) => r.cells[c.i])) ?? [];
  const csv = [used.map((c) => c.as), ...filled.map((r) => used.map((c) => r.cells[c.i]))].map(csvLine).join("\n");

  const state = pending || edited === "all" ? null : last;
  const problems = new Map(state?.lines.flatMap((l, i) => (l.errors.length && edited !== "all" && !edited.has(sent[i]) ? [[sent[i], l] as const] : [])));

  const upload = async (file?: File) => {
    if (!file) return;
    setFileError(""); setSheet(null); setEdited("all");
    try { setSheet(await open(file)); } catch (e) { setFileError((e as Error).message); }
  };
  const change = (next: Partial<Sheet>, row?: number) => {
    setSheet((s) => s && { ...s, ...next });
    setEdited((e) => (row === undefined || e === "all" ? "all" : new Set(e).add(row)));
  };
  const setCell = (id: number, i: number, v: string) => change({ rows: sheet!.rows.map((r) => (r.id === id ? { ...r, cells: r.cells.with(i, v) } : r)) }, id);
  // One column per kind of detail: picking it for one takes it from another.
  const setAs = (i: number, as: Column | null) => change({ columns: sheet!.columns.map((c, n) => (n === i ? { ...c, as } : as && c.as === as ? { ...c, as: null } : c)) });
  // For details that differ per person. It starts with what was picked for everyone.
  const addColumn = (as: Column, form: HTMLFormElement) => {
    const v = String(new FormData(form).get(as) ?? "");
    change({ columns: [...sheet!.columns, { heading: COLUMNS[as], as }], rows: sheet!.rows.map((r) => ({ ...r, cells: [...r.cells, v] })) });
  };

  const missing = (["location", "job", "rate"] as const).filter((c) => !has(c) && (c !== "location" || locations.length));
  const question = `Save these changes and import? Only these are saved: ${names([...used.map((c) => COLUMNS[c.as]), ...missing.map((c) => COLUMNS[c])])}.${leftOut.length ? ` Left out: ${names(leftOut)}.` : ""}`;
  const widths = sheet?.columns.map((_, i) => Math.min(36, sheet.rows.reduce((w, r) => Math.max(w, r.cells[i].length), 8))) ?? [];
  const td = "border-b border-line px-1 py-1";

  return (
    <form onSubmit={(e) => { setSent(filled.map((r) => r.id)); setEdited(new Set()); keep(action)(e); }} data-confirm={question} className="mt-6 grid gap-4">
      {/* The file input covers the whole box, so a file can be dropped on it too. It's emptied after each pick: the same file, corrected in Excel, can be picked again. */}
      <label className="relative grid max-w-2xl justify-items-center gap-1 rounded-2xl border-2 border-dashed border-pine/40 bg-white/60 px-6 py-8 text-center focus-within:outline-2 focus-within:outline-pine hover:bg-white/90">
        <span className="rounded-full bg-pine px-5 py-2 font-semibold text-white">{sheet ? "Upload a different file" : "Upload Excel file"}</span>
        <span className="text-sm text-ink-2">{sheet ? <><span className="font-semibold text-ink">{sheet.name}</span>, {sheet.rows.length} {sheet.rows.length === 1 ? "row" : "rows"}</> : "or drop it here (.xlsx or .csv)"}</span>
        <input type="file" aria-label="Upload Excel file" accept=".xlsx,.csv,text/csv" onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ""; }} className="absolute inset-0 cursor-pointer opacity-0" />
      </label>
      {fileError && <p role="alert" className="font-semibold text-alarm">{fileError}</p>}

      {sheet && (
        <>
          <input type="hidden" name="csv" value={csv} />
          {missing.length > 0 && (
            <fieldset onChange={() => setEdited("all")} className="flex flex-wrap items-start gap-4">
              <legend className="mb-2 text-sm text-ink-2">Not in the file, so pick them for everyone in it:</legend>
              {missing.includes("location") && <Field label="Location"><select name="location" defaultValue="" className={field}><option value="">Pick a location</option>{locations.map((c) => <option key={c}>{c}</option>)}</select></Field>}
              {missing.includes("job") && <Field label="Job"><select name="job" defaultValue="" className={field}><option value="">Pick a job</option>{jobs.map((j) => <option key={j}>{j}</option>)}</select></Field>}
              {missing.includes("rate") && <Field label="Hourly pay ($)"><input name="rate" inputMode="decimal" defaultValue="10.00" className={`${field} w-24`} /></Field>}
            </fieldset>
          )}

          <div className="grid gap-1">
            {state?.error && <p role="alert" className="font-semibold text-alarm">{state.error}{state.error.startsWith("Still missing") && " Say which column it is in the list above that column, or add a column."}</p>}
            {state?.ok && edited !== "all" && !edited.size && <p role="status" className="font-semibold text-pine">Ready to import {state.count} {state.count === 1 ? "person" : "people"}.</p>}
            {problems.size > 0 && (
              <div role="alert" className="text-alarm">
                <p className="font-semibold">Fix the rows marked below, then check again. Nothing has been saved.</p>
                <ul className="mt-1 list-disc pl-5">{[...problems].map(([id, l]) => <li key={id}><span className="font-semibold">Row {id}, {l.firstName} {l.lastName}:</span> {l.errors.join("; ")}</li>)}</ul>
              </div>
            )}
            <p className="text-sm text-ink-2">Click any cell to change it. Your own file stays as it is.{leftOut.length > 0 && <> <span className="font-semibold text-ink">Not imported: {names(leftOut)}.</span></>}</p>
          </div>

          <div className="min-w-0 overflow-x-auto glass rounded-2xl">
            <table className="w-full border-separate border-spacing-0 text-left text-[15px]" data-testid="import-preview">
              <thead className="text-sm">
                <tr>
                  <th className="border-b border-line px-3 py-2 text-ink-2">Row</th>
                  {sheet.columns.map((c, i) => (
                    <th key={i} className="border-b border-line px-1 py-2 align-bottom font-semibold">
                      <span className={`block px-2 ${c.as ? "" : "text-ink-2"}`}>{c.heading}</span>
                      <select aria-label={`Import ${c.heading} as`} value={c.as ?? ""} onChange={(e) => setAs(i, (e.target.value || null) as Column | null)}
                        className={`h-8 rounded-lg px-1 font-normal focus:outline-2 focus:outline-pine ${c.as ? "text-pine" : "text-ink-2"}`}>
                        <option value="">Not imported</option>
                        {ALL.map((a) => <option key={a} value={a}>{COLUMNS[a]}</option>)}
                      </select>
                    </th>
                  ))}
                  <th className="border-b border-line px-1 py-2 align-bottom">
                    <select aria-label="Add a column" value="" onChange={(e) => addColumn(e.target.value as Column, e.target.form!)} className="h-8 rounded-lg px-1 font-normal text-ink-2 focus:outline-2 focus:outline-pine">
                      <option value="" disabled>+ Add a column</option>
                      {ALL.filter((a) => !has(a)).map((a) => <option key={a} value={a}>{COLUMNS[a]}</option>)}
                    </select>
                  </th>
                </tr>
              </thead>
              <tbody>
                {sheet.rows.map((r) => (
                  <tr key={r.id} className={problems.has(r.id) ? "bg-alarm/10" : ""}>
                    <td className={`${td} px-3 text-ink-2 tabular-nums`}>{r.id}</td>
                    {sheet.columns.map((c, i) => (
                      <td key={i} className={td}>
                        <input aria-label={`${c.heading}, row ${r.id}`} value={r.cells[i]} onChange={(e) => setCell(r.id, i, e.target.value)} autoComplete="off"
                          style={{ minWidth: `calc(${widths[i]}ch + 1.5rem)` }} list={c.as === "location" || c.as === "job" ? `import-${c.as}` : undefined}
                          className={`h-9 w-full rounded-lg border border-transparent bg-transparent px-2 hover:border-line hover:bg-white/80 focus:bg-white focus:outline-2 focus:outline-pine ${c.as ? "" : "text-ink-2 opacity-60"}`} />
                      </td>
                    ))}
                    <td className={`${td} text-right`}>
                      <button type="button" aria-label={`Leave out row ${r.id}`} title="Leave this row out" onClick={() => change({ rows: sheet.rows.filter((x) => x.id !== r.id) }, r.id)} className="size-8 rounded-full text-ink-2 hover:bg-alarm/10 hover:text-alarm">✕</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <datalist id="import-location">{locations.map((c) => <option key={c} value={c} />)}</datalist>
          <datalist id="import-job">{jobs.map((j) => <option key={j} value={j} />)}</datalist>

          <div className="flex gap-2">
            <button name="mode" value="check" disabled={pending || !filled.length} data-no-confirm className={secondary}>Check file</button>
            <button name="mode" value="import" disabled={pending || !filled.length} className={primary}>Import people</button>
          </div>
        </>
      )}
    </form>
  );
}

type Person = NonNullable<Awaited<ReturnType<typeof importAction>>>["created"][number];
const pinFrom = (p: Person) => p.from === "file" ? "Your file" : p.from === "phone" ? "Last 4 digits of their phone" : p.phone ? "Random: their phone's last 4 digits are taken or too easy to guess" : "Random: no phone number";

function Imported({ people }: { people: Person[] }) {
  const th = "border-b border-line px-4 py-2", td = th;
  return (
    <section className="mt-8" role="status">
      <h2 className="text-xl font-bold">Imported {people.length} {people.length === 1 ? "person" : "people"}</h2>
      <p className="mt-1 text-ink-2">Print or write down these PINs and hand them out. They can&apos;t be shown again.</p>
      <table className="mt-4 w-full border-separate border-spacing-0 overflow-hidden glass rounded-2xl text-left" data-testid="imported-pins">
        <thead className="text-sm text-ink-2"><tr>{["Name", "ID", "PIN", "PIN from"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
        <tbody>
          {people.map((p) => (
            <tr key={p.payrollId}><td className={`${td} font-semibold`}>{p.name}</td><td className={td}>{p.payrollId}</td>
              <td className={`${td} font-mono text-lg tracking-widest`}>{p.from === "file" ? "(from file)" : p.pin}</td><td className={`${td} text-sm text-ink-2`}>{pinFrom(p)}</td></tr>
          ))}
        </tbody>
      </table>
      <button onClick={() => window.print()} className={`${secondary} mt-4`}>Print PINs</button>
    </section>
  );
}
