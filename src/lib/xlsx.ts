// A small Excel (.xlsx) writer: a zip of XML files. Server only; no dependency.
// Text is written as plain text cells, never formulas, so a name like "=HYPERLINK(...)" can't run.
import { crc32, deflateRawSync } from "node:zlib";

// Index into cellXfs below.
const STYLES = { plain: 0, bold: 1, hours: 2, money: 3, date: 4, warn: 5, boldHours: 6, boldMoney: 7, header: 8 } as const;

export type Cell = string | number | null | { v: string | number; style: keyof typeof STYLES };
type Sheet = { name: string; widths: number[]; rows: Cell[][]; headerRow?: number }; // headerRow (1-based) stays on screen and gets filter buttons

const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006";

// XML can't hold control characters at all, escaped or not.
const esc = (s: string) => s.toWellFormed().replace(/[^\P{Cc}\t\n\r]|[￾￿]/gu, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const column = (i: number): string => (i >= 26 ? column(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26));

// "2026-11-05" -> Excel's day number, so the column sorts and filters as dates.
export const dateCell = (iso: string): Cell => ({ v: Date.parse(`${iso}T00:00:00Z`) / 86_400_000 + 25_569, style: "date" });

const XFS: [format: number, font: number, fill?: number][] = [[0, 0], [0, 1], [2, 0], [164, 0], [165, 0], [0, 2], [2, 1], [164, 1], [0, 1, 2]]; // in STYLES order
const STYLE_XML = `${X}<styleSheet xmlns="${MAIN}"><numFmts count="2"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/><numFmt numFmtId="165" formatCode="ddd, mmm d, yyyy"/></numFmts>`
  + '<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FF9A3412"/><name val="Calibri"/></font></fonts>'
  + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE7EFEA"/></patternFill></fill></fills>'
  + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + `<cellXfs count="${XFS.length}">${XFS.map(([fmt, font, fill = 0]) => `<xf numFmtId="${fmt}" fontId="${font}" fillId="${fill}" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>`).join("")}</cellXfs></styleSheet>`;

function sheetXml({ widths, rows, headerRow }: Sheet) {
  const body = rows.map((row, r) => `<row r="${r + 1}">${row.map((cell, c) => {
    if (cell === null || cell === "") return "";
    const { v, style } = typeof cell === "object" ? cell : { v: cell, style: "plain" as const };
    const at = `r="${column(c)}${r + 1}" s="${STYLES[style]}"`;
    return typeof v === "number" ? `<c ${at}><v>${v}</v></c>` : `<c ${at} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
  }).join("")}</row>`).join("");
  const pane = headerRow ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${headerRow}" topLeftCell="A${headerRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` : "";
  const filter = headerRow && rows.length > headerRow ? `<autoFilter ref="A${headerRow}:${column(widths.length - 1)}${rows.length}"/>` : "";
  return `${X}<worksheet xmlns="${MAIN}">${pane}<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData>${body}</sheetData>${filter}</worksheet>`;
}

export function xlsx(sheets: Sheet[]) {
  const type = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  return zip([
    ["[Content_Types].xml", `${X}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${type}.worksheet+xml"/>`).join("")}</Types>`],
    ["_rels/.rels", `${X}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `${X}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `${X}<Relationships xmlns="${PKG}/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", STYLE_XML],
    ...sheets.map((s, i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]),
  ]);
}

// A plain zip: each file deflated, then the directory. The date is fixed so the same data gives the same bytes.
function zip(files: [name: string, text: string][]) {
  const parts: Buffer[] = [], directory: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of files) {
    const path = Buffer.from(name), raw = Buffer.from(text, "utf8"), data = deflateRawSync(raw);
    const shared = Buffer.alloc(26); // the 26 bytes the local header and the directory entry have in common
    shared.writeUInt16LE(20, 0); // needs zip 2.0
    shared.writeUInt16LE(8, 4); // deflate
    shared.writeUInt16LE(0x21, 8); // Jan 1, 1980
    shared.writeUInt32LE(crc32(raw), 10);
    shared.writeUInt32LE(data.length, 14);
    shared.writeUInt32LE(raw.length, 18);
    shared.writeUInt16LE(path.length, 22);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    directory.push(Buffer.from("PK\x01\x02\x14\x00", "latin1"), shared, tail, path);
    parts.push(Buffer.from("PK\x03\x04", "latin1"), shared, path, data);
    offset += 30 + path.length + data.length;
  }
  const dir = Buffer.concat(directory), end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}
