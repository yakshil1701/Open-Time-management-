import { describe, expect, it } from "vitest";
import { unzip } from "./unzip.ts";
import { dateCell, xlsx } from "./xlsx.ts";

describe("Excel files", () => {
  const files = unzip(xlsx([
    { name: "A & B", widths: [10, 20], headerRow: 1, rows: [[{ v: "Name", style: "header" }, "Hours"], ['=HYPERLINK("x")&<b>\u0001\ud800', { v: 7.5, style: "hours" }, null, dateCell("2026-11-05")]] },
    { name: "Two", widths: [10], rows: [["é 学生"]] },
  ]));
  const sheet = files.get("xl/worksheets/sheet1.xml")!;

  it("has every part Excel needs, one sheet file per sheet", () => {
    expect([...files.keys()]).toEqual(["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"]);
    expect(files.get("xl/workbook.xml")).toContain('name="A &amp; B"');
    expect(files.get("xl/worksheets/sheet2.xml")).toContain("é 学生");
  });

  it("writes text as text, never a formula, and escapes it", () => {
    expect(sheet).toContain('<c r="A2" s="0" t="inlineStr"><is><t xml:space="preserve">=HYPERLINK(&quot;x&quot;)&amp;&lt;b&gt;�</t></is></c>');
    expect(sheet).not.toContain("<f>");
  });

  it("writes numbers and dates as numbers, with a frozen, filterable header", () => {
    expect(sheet).toContain('<c r="B2" s="2"><v>7.5</v></c>');
    expect(sheet).toContain('<c r="D2" s="4"><v>46331</v></c>'); // what Excel calls Nov 5, 2026
    expect(sheet).toContain('ySplit="1"');
    expect(sheet).toContain('<autoFilter ref="A1:B2"/>');
  });
});
