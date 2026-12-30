// For tests only: reads our own Excel files back, checking signatures, sizes and checksums on the way.
import { crc32, inflateRawSync } from "node:zlib";

export function unzip(b: Buffer) {
  const must = (ok: boolean, what: string) => { if (!ok) throw new Error(`Broken zip: ${what}`); };
  const end = b.length - 22, files = new Map<string, string>();
  must(b.readUInt32LE(end) === 0x06054b50, "no end record");
  let p = b.readUInt32LE(end + 16);
  for (let i = 0; i < b.readUInt16LE(end + 10); i++) {
    must(b.readUInt32LE(p) === 0x02014b50, "directory");
    const size = b.readUInt32LE(p + 20), n = b.readUInt16LE(p + 28), at = b.readUInt32LE(p + 42), name = b.toString("utf8", p + 46, p + 46 + n);
    must(b.readUInt32LE(at) === 0x04034b50, name);
    const raw = inflateRawSync(b.subarray(at + 30 + n, at + 30 + n + size));
    must(crc32(raw) === b.readUInt32LE(p + 16) && raw.length === b.readUInt32LE(p + 24), `${name} checksum`);
    files.set(name, raw.toString("utf8"));
    p += 46 + n;
  }
  must(p === end, "directory size");
  return files;
}

// A sheet as rows of plain values (blank cells are "").
export function sheetRows(file: Buffer, n: number) {
  const xml = unzip(file).get(`xl/worksheets/sheet${n}.xml`)!;
  const text = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  return [...xml.matchAll(/<row [^>]*>([\s\S]*?)<\/row>/g)].map(([, row]) => {
    const cells: (string | number)[] = [];
    for (const [, col, v, t] of row.matchAll(/<c r="([A-Z])\d+"[^>]*>(?:<v>(.*?)<\/v>|<is><t[^>]*>([\s\S]*?)<\/t><\/is>)<\/c>/g)) {
      while (cells.length < col.charCodeAt(0) - 65) cells.push("");
      cells.push(v !== undefined ? Number(v) : text(t));
    }
    return cells;
  });
}
