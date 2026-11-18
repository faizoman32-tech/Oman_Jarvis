import { strict as assert } from "node:assert";
import { deflateRawSync } from "node:zlib";
import { describe, it } from "node:test";
import { extractText } from "./index";
import { MAX_UNPACKED_BYTES, OfficeReadError, officeKindOf, readOfficeText, readRtf, readZipEntries } from "./office";

/** Builds a real zip archive (local headers, central directory, end record), as Office writes them. */
function makeZip(entries: Array<{ name: string; data: string; store?: boolean; declaredSize?: number }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const raw = Buffer.from(entry.data, "utf8");
    const packed = entry.store ? raw : deflateRawSync(raw);
    const method = entry.store ? 0 : 8;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(entry.declaredSize ?? raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, packed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(entry.declaredSize ?? raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const slide = (...lines: string[]) =>
  `<?xml version="1.0"?><p:sld><p:cSld><p:spTree>${lines.map((line) => `<a:p><a:r><a:t>${line}</a:t></a:r></a:p>`).join("")}</p:spTree></p:cSld></p:sld>`;

describe("Office and OpenDocument text", () => {
  it("reads a PowerPoint presentation slide by slide, in order", () => {
    const archive = makeZip([
      { name: "ppt/slides/slide2.xml", data: slide("Second slide & more") },
      { name: "ppt/slides/slide1.xml", data: slide("Title: Quarterly review", "Revenue up &amp; costs down") },
    ]);
    const text = readOfficeText(archive, "pptx");
    assert.match(text, /Slide 1:\nTitle: Quarterly review\nRevenue up & costs down\n\nSlide 2:\nSecond slide & more/);
  });

  it("reads an Excel workbook: shared strings, inline text and numbers, row by row", () => {
    const archive = makeZip([
      { name: "xl/sharedStrings.xml", data: `<sst><si><t>Name</t></si><si><t>Visa expiry</t></si><si><t>Omar</t></si></sst>` },
      { name: "xl/worksheets/sheet1.xml", data: `<worksheet><sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
        <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>45000</v></c><c r="C2" t="inlineStr"><is><t>Renewed</t></is></c></row>
      </sheetData></worksheet>` },
    ]);
    const text = readOfficeText(archive, "xlsx");
    assert.equal(text, "Sheet 1:\nName\tVisa expiry\nOmar\t45000\tRenewed");
  });

  it("reads an OpenDocument text file's paragraphs and headings", () => {
    const archive = makeZip([{
      name: "content.xml",
      data: `<office:document-content><office:body><office:text>
        <text:h>Chapter 3</text:h><text:p>Cell division &amp; growth.</text:p><text:p>Due<text:s/>Friday</text:p>
      </office:text></office:body></office:document-content>`,
    }]);
    const text = readOfficeText(archive, "odt");
    assert.match(text, /Chapter 3\nCell division & growth\.\nDue Friday/);
  });

  it("reads an OpenDocument spreadsheet, rows and cells", () => {
    const archive = makeZip([{
      name: "content.xml",
      data: `<office:document-content><table:table><table:table-row>
        <table:table-cell><text:p>Item</text:p></table:table-cell><table:table-cell><text:p>Cost</text:p></table:table-cell>
      </table:table-row><table:table-row>
        <table:table-cell><text:p>Paper</text:p></table:table-cell><table:table-cell><text:p>AED 40</text:p></table:table-cell>
      </table:table-row></table:table></office:document-content>`,
    }]);
    const text = readOfficeText(archive, "ods");
    assert.match(text, /Item\tCost\nPaper\tAED 40/);
  });

  it("reads RTF text, drops formatting tables, and decodes accented characters", () => {
    const rtf = String.raw`{\rtf1\ansi{\fonttbl{\f0 Arial;}}{\info{\title Secret title}}\f0 Caf\'e9 study notes.\par Second line\tab done.}`;
    const text = readRtf(Buffer.from(rtf, "latin1"));
    assert.equal(text, "Café study notes.\nSecond line\tdone.");
    assert.ok(!text.includes("Secret title"), "document properties are not read as text");
    assert.ok(!text.includes("Arial"), "the font table is not read as text");
  });

  it("chooses the reader from the type or the extension", () => {
    assert.equal(officeKindOf("application/vnd.openxmlformats-officedocument.presentationml.presentation", "x"), "pptx");
    assert.equal(officeKindOf("application/octet-stream", "budget.XLSX"), "xlsx");
    assert.equal(officeKindOf("text/plain", "notes.txt"), null);
  });

  it("refuses an archive that is not a zip file", () => {
    assert.throws(() => readZipEntries(Buffer.from("not a zip at all, just some text here"), () => true), OfficeReadError);
  });

  it("refuses an archive whose declared size is larger than allowed", () => {
    const archive = makeZip([{ name: "ppt/slides/slide1.xml", data: "x", declaredSize: MAX_UNPACKED_BYTES + 1, store: true }]);
    assert.throws(() => readZipEntries(archive, () => true), /too large/);
  });

  it("refuses a compressed part that does not match its declared size (a zip bomb)", () => {
    const real = Buffer.from("A".repeat(10_000));
    const archive = makeZip([{ name: "ppt/slides/slide1.xml", data: real.toString("utf8"), declaredSize: 100 }]);
    assert.throws(() => readZipEntries(archive, () => true), OfficeReadError);
  });

  it("reports a presentation without slides as having no readable content", () => {
    assert.throws(() => readOfficeText(makeZip([{ name: "docProps/app.xml", data: "<x/>" }]), "pptx"), /no slides/);
  });

  it("extracts text through the document pipeline, with the failure reason when a file is damaged", async () => {
    const good = makeZip([{ name: "ppt/slides/slide1.xml", data: slide("Pipeline check") }]);
    const extracted = await extractText(good, "application/vnd.openxmlformats-officedocument.presentationml.presentation", "deck.pptx");
    assert.equal(extracted.status, "extracted");
    assert.match(extracted.text ?? "", /Pipeline check/);
    const damaged = await extractText(Buffer.from("PK broken"), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "book.xlsx");
    assert.equal(damaged.status, "failed");
    assert.ok(damaged.error, "the reason is reported");
  });
});
