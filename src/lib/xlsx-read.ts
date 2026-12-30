// The file someone picked for an import, as CSV text: an Excel workbook (.xlsx) or a CSV. Runs in the browser, so only text
// reaches the server, and the page can show what was read. No dependency: an .xlsx is a zip of XML files, and the browser can inflate.

import { csvLine } from "./csv.ts";

const NOT_READABLE = "This file can't be read. In Excel, open it and use File > Save As > Excel Workbook (.xlsx) or CSV, without a password.";

export async function fileToCsv(file: ArrayBuffer) {
  const b = new Uint8Array(file);
  if (b[0] === 0x50 && b[1] === 0x4b) return firstSheet(file); // "PK": a zip
  if (b[0] === 0xd0 && b[1] === 0xcf) throw new Error(NOT_READABLE); // an old .xls, or one with a password
  // Excel's plain "CSV" is saved in Windows' own encoding, where José isn't valid UTF-8.
  try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch { return new TextDecoder("windows-1252").decode(b); }
}

// A zip's directory is at its end, before an optional comment.
function unzip(file: ArrayBuffer) {
  const v = new DataView(file), name = new TextDecoder(), found = new Map<string, { method: number; size: number; at: number }>();
  let end = file.byteLength - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error(NOT_READABLE);
  for (let i = 0, p = v.getUint32(end + 16, true); i < v.getUint16(end + 10, true); i++) {
    const n = v.getUint16(p + 28, true);
    found.set(name.decode(new Uint8Array(file, p + 46, n)), { method: v.getUint16(p + 10, true), size: v.getUint32(p + 20, true), at: v.getUint32(p + 42, true) });
    p += 46 + n + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return async (path: string) => {
    const f = found.get(path);
    if (!f) return "";
    const data = new Blob([new Uint8Array(file, f.at + 30 + v.getUint16(f.at + 26, true) + v.getUint16(f.at + 28, true), f.size)]);
    return new Response(f.method ? data.stream().pipeThrough(new DecompressionStream("deflate-raw")) : data).text();
  };
}

// Enough XML for the files Excel and Google Sheets write: every <name> element's attributes and inside, with or without a prefix.
const tags = (xml: string, name: string) =>
  [...xml.matchAll(new RegExp(`<(?:\\w+:)?${name}(\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${name}>)`, "g"))].map(([, a = "", inside = ""]) => ({ a, inside }));
const attr = (a: string, name: string) => plain(a.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? "");
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const plain = (s: string) => s.replace(/&(?:#x([\da-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (_, hex, dec, named) => (named ? NAMED[named.toLowerCase()] : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(dec))));
// A text can come in differently styled pieces. <rPh> is a reading aid, not part of it.
const words = (xml: string) => tags(xml.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, ""), "t").map((t) => plain(t.inside)).join("");

async function firstSheet(file: ArrayBuffer) {
  const read = unzip(file);
  const sheet = tags(await read("xl/workbook.xml"), "sheet").find((s) => !/hidden/i.test(attr(s.a, "state")));
  const target = tags(await read("xl/_rels/workbook.xml.rels"), "Relationship").find((r) => attr(r.a, "Id") === attr(sheet?.a ?? "", "r:id"));
  if (!target) throw new Error(NOT_READABLE);
  const path = attr(target.a, "Target"), xml = await read(path.startsWith("/") ? path.slice(1) : `xl/${path}`);
  const shared = tags(await read("xl/sharedStrings.xml"), "si").map((s) => words(s.inside));

  // A cell's look decides what its number means. An ID shown as 00123 by a "00000" format is stored as 123: put the zeros back.
  // A date is stored as a day count: write it as 1/31/2026.
  const styles = await read("xl/styles.xml"), formats = new Map(tags(styles, "numFmt").map((f) => [attr(f.a, "numFmtId"), attr(f.a, "formatCode")]));
  const looks = tags(tags(styles, "cellXfs")[0]?.inside ?? "", "xf").map((x) => {
    const id = attr(x.a, "numFmtId"), format = (formats.get(id) ?? "").replace(/\[[^\]]*\]|"[^"]*"|\\./g, ""); // without colors and fixed text
    return { zeros: format.match(/^0+$/)?.[0].length ?? 0, date: /^(1[4-7]|22)$/.test(id) || /[dy]/i.test(format) };
  });
  const number = (v: string, look?: { zeros: number; date: boolean }) =>
    look?.date ? new Date((Number(v) - 25_569) * 86_400_000).toLocaleDateString("en-US", { timeZone: "UTC" }) : String(Number(v)).padStart(look?.zeros ?? 0, "0");

  return tags(xml, "row").map((row) => {
    const cells: string[] = [];
    for (const c of tags(row.inside, "c")) {
      const letters = attr(c.a, "r").match(/^[A-Z]+/)?.[0], type = attr(c.a, "t"), v = plain(tags(c.inside, "v")[0]?.inside ?? "");
      const at = letters ? [...letters].reduce((n, l) => n * 26 + l.charCodeAt(0) - 64, 0) - 1 : cells.length; // "B" -> 1; empty cells are left out of the file
      while (cells.length < at) cells.push("");
      cells.push(type === "s" ? shared[Number(v)] ?? "" : type === "inlineStr" ? words(c.inside) : type === "e" ? "" : type || v === "" ? v
        : number(v, looks[Number(attr(c.a, "s"))]));
    }
    return csvLine(cells);
  }).filter((line) => /[^,]/.test(line)).join("\n");
}
