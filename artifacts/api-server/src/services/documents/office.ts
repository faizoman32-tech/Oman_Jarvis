import { inflateRawSync } from "node:zlib";

/**
 * Text from Office and OpenDocument files, read without any extra package: a small,
 * size-limited zip reader (Node's zlib) plus XML and RTF text extraction.
 * Every limit below stops a crafted file from using more memory or time than a normal one.
 */

export class OfficeReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OfficeReadError";
  }
}

/** Most decompressed bytes read from one archive. */
export const MAX_UNPACKED_BYTES = 20 * 1024 * 1024;
const MAX_ENTRIES = 2_000;
const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

export type OfficeKind = "pptx" | "xlsx" | "odt" | "ods" | "rtf";

const KIND_BY_MIME: Record<string, OfficeKind> = {
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.oasis.opendocument.text": "odt",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "application/rtf": "rtf",
  "text/rtf": "rtf",
};
const EXTENSION = /\.(pptx|xlsx|odt|ods|rtf)$/i;

/** The Office or OpenDocument kind of a file, from its type or its name. */
export function officeKindOf(mimeType: string, filename: string): OfficeKind | null {
  const byMime = KIND_BY_MIME[mimeType];
  if (byMime) return byMime;
  const ext = EXTENSION.exec(filename)?.[1]?.toLowerCase();
  return (ext as OfficeKind | undefined) ?? null;
}

/** Reads the named entries of a zip archive. Refuses archives that are malformed or too large. */
export function readZipEntries(archive: Buffer, wanted: (name: string) => boolean): Map<string, Buffer> {
  if (archive.length < 22 || archive.readUInt32LE(0) !== 0x04034b50) throw new OfficeReadError("The file is not a valid Office archive.");
  // The end-of-central-directory record is within the last 64 KB (plus its comment).
  let eocd = -1;
  for (let index = archive.length - 22; index >= Math.max(0, archive.length - 65_557); index -= 1) {
    if (archive.readUInt32LE(index) === EOCD_SIGNATURE) { eocd = index; break; }
  }
  if (eocd < 0) throw new OfficeReadError("The Office archive has no directory, so it is damaged.");
  const count = archive.readUInt16LE(eocd + 10);
  const directoryOffset = archive.readUInt32LE(eocd + 16);
  if (count > MAX_ENTRIES) throw new OfficeReadError("The Office archive has too many parts to read safely.");

  const entries = new Map<string, Buffer>();
  let cursor = directoryOffset;
  let unpacked = 0;
  for (let i = 0; i < count; i += 1) {
    if (cursor + 46 > archive.length || archive.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) throw new OfficeReadError("The Office archive directory is damaged.");
    const method = archive.readUInt16LE(cursor + 10);
    const compressedSize = archive.readUInt32LE(cursor + 20);
    const declaredSize = archive.readUInt32LE(cursor + 24);
    const nameLength = archive.readUInt16LE(cursor + 28);
    const extraLength = archive.readUInt16LE(cursor + 30);
    const commentLength = archive.readUInt16LE(cursor + 32);
    const localOffset = archive.readUInt32LE(cursor + 42);
    const name = archive.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    cursor += 46 + nameLength + extraLength + commentLength;
    if (!wanted(name)) continue;

    if (localOffset + 30 > archive.length || archive.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) throw new OfficeReadError("The Office archive is damaged.");
    const localName = archive.readUInt16LE(localOffset + 26);
    const localExtra = archive.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localName + localExtra;
    const packed = archive.subarray(dataStart, dataStart + compressedSize);
    if (packed.length !== compressedSize) throw new OfficeReadError("The Office archive is damaged.");

    unpacked += declaredSize;
    if (unpacked > MAX_UNPACKED_BYTES) throw new OfficeReadError("The document is too large to read safely.");
    try {
      if (method === 0) entries.set(name, Buffer.from(packed));
      else if (method === 8) entries.set(name, inflateRawSync(packed, { maxOutputLength: Math.max(declaredSize, 1) }));
      else throw new OfficeReadError("The document uses a compression method that cannot be read.");
    } catch (error) {
      if (error instanceof OfficeReadError) throw error;
      throw new OfficeReadError("The Office archive contains damaged data.");
    }
  }
  return entries;
}

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** Decodes XML character references and the five named entities. */
export function decodeXml(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => safeChar(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => safeChar(parseInt(dec, 10)))
    .replace(/&([a-z]+);/g, (match, name: string) => XML_ENTITIES[name] ?? match);
}

function safeChar(code: number): string {
  return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
}

const slideOrder = (name: string) => Number(/(\d+)\.xml$/.exec(name)?.[1] ?? 0);

/** Text of a PowerPoint file: each slide in order, one line per paragraph. */
function readPptx(archive: Buffer): string {
  const parts = readZipEntries(archive, (name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
  const slides = [...parts.keys()].sort((a, b) => slideOrder(a) - slideOrder(b));
  if (slides.length === 0) throw new OfficeReadError("The presentation contains no slides.");
  return slides.map((name, index) => {
    const xml = parts.get(name)!.toString("utf8");
    const lines = xml.split("</a:p>").map((paragraph) => {
      const runs = [...paragraph.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)].map((match) => decodeXml(match[1]!));
      return runs.join("");
    }).filter((line) => line.trim().length > 0);
    return `Slide ${index + 1}:\n${lines.join("\n")}`;
  }).join("\n\n");
}

/** Text of an Excel workbook: each sheet as tab-separated rows. */
function readXlsx(archive: Buffer): string {
  const parts = readZipEntries(archive, (name) => name === "xl/sharedStrings.xml" || /^xl\/worksheets\/sheet\d+\.xml$/.test(name));
  const shared: string[] = [];
  const sharedXml = parts.get("xl/sharedStrings.xml")?.toString("utf8") ?? "";
  for (const item of sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    shared.push([...item[1]!.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((match) => decodeXml(match[1]!)).join(""));
  }
  const sheets = [...parts.keys()].filter((name) => name.startsWith("xl/worksheets/")).sort((a, b) => slideOrder(a) - slideOrder(b));
  if (sheets.length === 0) throw new OfficeReadError("The workbook contains no sheets.");
  return sheets.map((name, index) => {
    const xml = parts.get(name)!.toString("utf8");
    const rows = [...xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map((row) => {
      const cells = [...row[1]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((cell) => {
        const attributes = cell[1] ?? "";
        const body = cell[2] ?? "";
        const type = /\st="([^"]+)"/.exec(attributes)?.[1];
        if (type === "s") return shared[Number(/<v>(\d+)<\/v>/.exec(body)?.[1])] ?? "";
        if (type === "inlineStr") return decodeXml([...body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((match) => match[1]).join(""));
        return decodeXml(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "");
      });
      return cells.join("\t").replace(/\t+$/, "");
    }).filter((line) => line.trim().length > 0);
    return `Sheet ${index + 1}:\n${rows.join("\n")}`;
  }).join("\n\n");
}

/** Text of an OpenDocument file (.odt or .ods), from its content part. */
function readOpenDocument(archive: Buffer): string {
  const parts = readZipEntries(archive, (name) => name === "content.xml");
  const xml = parts.get("content.xml");
  if (!xml) throw new OfficeReadError("The OpenDocument file has no content.");
  // Layout whitespace between tags is not content. Cells are handled before paragraphs so a row stays on one line.
  const compact = xml.toString("utf8").replace(/>\s+</g, "><");
  const text = compact
    .replace(/<table:table-cell\b[^>]*?(?:\/>|>([\s\S]*?)<\/table:table-cell>)/g, (_m, inner: string | undefined) => `${(inner ?? "").replace(/<\/text:p>|<\/text:h>/g, " ")}\t`)
    .replace(/<\/table:table-row>/g, "\n")
    .replace(/<text:tab\/>/g, "\t")
    .replace(/<text:s\/>/g, " ")
    .replace(/<\/text:p>|<\/text:h>/g, "\n")
    .replace(/<[^>]+>/g, "");
  const lines = decodeXml(text)
    .split("\n")
    .map((line) => line.replace(/ +\t/g, "\t").replace(/^[\t ]+|[\t ]+$/g, ""))
    .filter((line) => line.length > 0);
  return lines.join("\n");
}

const RTF_SKIP_DESTINATIONS = new Set(["fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "fldinst", "header", "footer", "*"]);
const CP1252_HIGH: Record<number, string> = {
  0x80: "€", 0x85: "…", 0x91: "‘", 0x92: "’", 0x93: "“", 0x94: "”", 0x96: "–", 0x97: "—",
};

/** Plain text of an RTF file: control words removed, paragraphs kept, formatting groups skipped. */
export function readRtf(content: Buffer): string {
  const source = content.toString("latin1");
  if (!source.startsWith("{\\rtf")) throw new OfficeReadError("The file is not an RTF document.");
  let out = "";
  const stack: boolean[] = [];
  let skipping = false;
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === "{") {
      stack.push(skipping);
      i += 1;
      // A group whose first word is a skippable destination is dropped.
      const word = /^\\\*?([a-zA-Z]+)|^\\\*/.exec(source.slice(i, i + 40));
      if (word && (RTF_SKIP_DESTINATIONS.has(word[1] ?? "*") || source[i + 1] === "*")) skipping = true;
      continue;
    }
    if (ch === "}") {
      skipping = stack.pop() ?? false;
      i += 1;
      continue;
    }
    if (ch === "\\") {
      const hex = /^\\'([0-9a-fA-F]{2})/.exec(source.slice(i, i + 4));
      if (hex) {
        if (!skipping) {
          const code = parseInt(hex[1]!, 16);
          out += CP1252_HIGH[code] ?? String.fromCharCode(code);
        }
        i += 4;
        continue;
      }
      const control = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(source.slice(i, i + 40));
      if (control) {
        const word = control[1]!;
        if (!skipping) {
          if (word === "par" || word === "line") out += "\n";
          else if (word === "tab") out += "\t";
          else if (word === "u" && control[2]) out += String.fromCodePoint(Number(control[2]) < 0 ? Number(control[2]) + 65536 : Number(control[2]));
        }
        i += control[0].length;
        continue;
      }
      // Escaped symbol such as \\ \{ \}
      if (!skipping && /[\\{}]/.test(source[i + 1] ?? "")) out += source[i + 1];
      i += 2;
      continue;
    }
    if (!skipping && ch !== "\r" && ch !== "\n") out += ch;
    i += 1;
  }
  return out.replace(/\n{3,}/g, "\n\n");
}

/** Reads the text of one Office or OpenDocument file. Throws OfficeReadError with a plain reason. */
export function readOfficeText(content: Buffer, kind: OfficeKind): string {
  switch (kind) {
    case "pptx": return readPptx(content);
    case "xlsx": return readXlsx(content);
    case "odt":
    case "ods": return readOpenDocument(content);
    case "rtf": return readRtf(content);
  }
}
