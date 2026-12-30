import { describe, expect, it } from "vitest";
import { parseCsv } from "./csv.ts";

describe("reading CSV", () => {
  it("handles quotes, commas, line breaks, Windows line ends, an Excel BOM and blank lines", () => {
    const text = '﻿first,last,note\r\n"Ana","Ruiz, Jr.","said ""hi""\nthen left"\r\n\r\nLuis,Ortega,\n';
    expect(parseCsv(text)).toEqual([["first", "last", "note"], ["Ana", "Ruiz, Jr.", 'said "hi"\nthen left'], ["Luis", "Ortega", ""]]);
  });
});
