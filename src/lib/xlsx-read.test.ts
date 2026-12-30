import { describe, expect, it } from "vitest";
import { deflateRawSync } from "node:zlib";
import { parseCsv } from "./csv.ts";
import { dateCell, xlsx } from "./xlsx.ts";
import { fileToCsv } from "./xlsx-read.ts";

const buf = (b: Uint8Array) => new Uint8Array(b).buffer;
const rows = async (b: Uint8Array) => parseCsv(await fileToCsv(buf(b)));

// A zip as Excel lays one out: extra fields, and names with a prefix are allowed in the XML.
function zip(files: Record<string, string>) {
  const parts: Buffer[] = [], dir: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(text)), n = Buffer.from(name), extra = Buffer.alloc(8);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(n.length, 26); local.writeUInt16LE(extra.length, 28);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(data.length, 20); entry.writeUInt16LE(n.length, 28); entry.writeUInt32LE(at, 42);
    parts.push(local, n, extra, data); dir.push(entry, n);
    at += 38 + n.length + data.length;
  }
  const d = Buffer.concat(dir), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(dir.length / 2, 10); end.writeUInt32LE(d.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, end]);
}

describe("reading a picked file", () => {
  it("reads the first visible sheet the way Excel stores it", async () => {
    const file = zip({
      "xl/workbook.xml": '<workbook><sheets><sheet name="Old" sheetId="1" state="hidden" r:id="rId1"/><sheet name="People" sheetId="2" r:id="rId2"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
      "xl/styles.xml": '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="00000"/></numFmts><cellStyleXfs><xf numFmtId="0"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="164"><alignment/></xf></cellXfs></styleSheet>',
      "xl/sharedStrings.xml": "<sst><si><t>First name</t></si><si><t>ID</t></si><si><t>Phone</t></si><si><r><t>Jos</t></r><r><rPr><b/></rPr><t>é &amp; &quot;Al&quot;, Jr</t></r><rPh><t>x</t></rPh></si></sst>",
      "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>',
      "xl/worksheets/sheet2.xml": '<x:worksheet><x:cols><x:col min="1" max="1"/></x:cols><x:sheetData><x:row r="1"><x:c r="A1" t="s"><x:v>0</x:v></x:c><x:c r="B1" t="s"><x:v>1</x:v></x:c><x:c r="D1" t="s"><x:v>2</x:v></x:c></x:row>'
        + '<x:row r="2"><x:c r="A2" s="0"/><x:c r="B2" s="1"/></x:row><x:row r="3"><x:c r="A3" t="s"><x:v>3</x:v></x:c><x:c r="B3" s="1"><x:v>123</x:v></x:c><x:c r="C3" s="1"/><x:c r="D3"><x:v>2.125550101E9</x:v></x:c></x:row></x:sheetData></x:worksheet>',
    });
    expect(await rows(file)).toEqual([["First name", "ID", "", "Phone"], ['José & "Al", Jr', "00123", "", "2125550101"]]);
  });

  it("reads our own Excel files, and CSVs in either of Excel's encodings", async () => {
    expect(await rows(xlsx([{ name: "A", widths: [9], rows: [["Name", "Rate"], ["é 学生", 10.5], [dateCell("2026-01-01")]] }]))).toEqual([["Name", "Rate"], ["é 学生", "10.5"], ["1/1/2026"]]);
    expect(await rows(Buffer.from("name\nJosé\n", "utf8"))).toEqual([["name"], ["José"]]);
    expect(await rows(Buffer.from("name\nJosé\n", "latin1"))).toEqual([["name"], ["José"]]);
  });

  it("says so when the file is something else", async () => {
    await expect(fileToCsv(buf(Buffer.from([0xd0, 0xcf, 0x11, 0xe0])))).rejects.toThrow(/Save As/); // .xls, or with a password
    await expect(fileToCsv(buf(Buffer.from("PK\x03\x04 cut short")))).rejects.toThrow(/Save As/);
    await expect(fileToCsv(buf(zip({ "word/document.xml": "<w/>" })))).rejects.toThrow(/Save As/);
  });
});
