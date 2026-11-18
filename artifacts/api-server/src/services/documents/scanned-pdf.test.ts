import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, describe, it } from "node:test";
import { eq } from "drizzle-orm";
import { db, documentsTable, memoryEventsTable } from "@workspace/db";
import { DocumentStore, PDF_TYPE, extractText } from "./index";
import { MAX_RENDER_PIXELS, OCR_MAX_PDF_PAGES, readScannedPdf, renderScaleFor } from "./scanned-pdf";

const FIXTURES = new URL("./intelligence/fixtures/", import.meta.url);
const fixture = (name: string) => readFileSync(new URL(name, FIXTURES));

/** Width and height from a JPEG's SOF marker, so the PDF's image dictionary matches the picture. */
function jpegSize(jpeg: Buffer): { width: number; height: number } {
  for (let index = 2; index < jpeg.length - 9; index += 1) {
    if (jpeg[index] !== 0xff) continue;
    const marker = jpeg[index + 1]!;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: jpeg.readUInt16BE(index + 5), width: jpeg.readUInt16BE(index + 7) };
    }
  }
  throw new Error("not a JPEG");
}

/**
 * A real scanned PDF: each page is one JPEG image and there is no text layer.
 * The bytes are a valid PDF; PDF.js reconstructs the missing cross-reference table.
 */
function scannedPdf(jpeg: Buffer, pageCount: number, pageSize?: { width: number; height: number }): Buffer {
  const { width, height } = jpegSize(jpeg);
  const pageWidth = pageSize?.width ?? 612;
  const pageHeight = pageSize?.height ?? Math.round((pageWidth * height) / width);
  const objects: Buffer[] = [];
  const pageIds = Array.from({ length: pageCount }, (_, index) => 3 + index * 2);
  objects[1] = Buffer.from("<< /Type /Catalog /Pages 2 0 R >>");
  objects[2] = Buffer.from(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageCount} >>`);
  const imageBase = 3 + pageCount * 2;
  pageIds.forEach((pageId) => {
    const contentId = pageId + 1;
    objects[pageId] = Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /XObject << /Im1 ${imageBase} 0 R >> >> /Contents ${contentId} 0 R >>`);
    const stream = `q ${pageWidth} 0 0 ${pageHeight} 0 0 cm /Im1 Do Q`;
    objects[contentId] = Buffer.from(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  objects[imageBase] = Buffer.concat([
    Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, "latin1"),
    jpeg,
    Buffer.from("\nendstream"),
  ]);
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n", "latin1")];
  for (let id = 1; id < objects.length; id += 1) {
    if (!objects[id]) continue;
    parts.push(Buffer.from(`${id} 0 obj\n`, "latin1"), objects[id]!, Buffer.from("\nendobj\n", "latin1"));
  }
  parts.push(Buffer.from(`trailer\n<< /Root 1 0 R /Size ${objects.length} >>\n%%EOF\n`, "latin1"));
  return Buffer.concat(parts);
}

describe("scanned PDF OCR", () => {
  const owner = `scan-pdf-${randomUUID()}`;
  after(async () => {
    await db.delete(documentsTable).where(eq(documentsTable.ownerKey, owner));
    await db.delete(memoryEventsTable).where(eq(memoryEventsTable.ownerKey, owner));
  });

  it("reads a scanned PDF page by page, with the amounts and dates exact", async () => {
    const pdf = scannedPdf(fixture("scan-finance.jpg"), 1);
    const result = await extractText(pdf, PDF_TYPE, "scanned-statement.pdf");
    assert.equal(result.status, "extracted", `error: ${result.error}`);
    assert.equal(result.origin, "ocr");
    assert.match(result.text ?? "", /Page 1:\nTotal amount due AED 3,200\.50/);
    assert.match(result.text ?? "", /2026-12-05/);
    assert.match(result.error ?? "", /Read by OCR from a scanned PDF/);
  });

  it("reads each page of a two-page scan in order", async () => {
    const pdf = scannedPdf(fixture("scan-finance.jpg"), 2);
    const result = await readScannedPdf(pdf, 2);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.pagesRead, 2);
    assert.equal([...result.text.matchAll(/Page (\d):/g)].map((match) => match[1]).join(","), "1,2");
  });

  it("reads only the first pages of a long scan, and says so", async () => {
    const pageCount = OCR_MAX_PDF_PAGES + 1;
    const result = await extractText(scannedPdf(fixture("scan-finance.jpg"), pageCount), PDF_TYPE, "long-scan.pdf");
    assert.equal(result.status, "extracted", `error: ${result.error}`);
    assert.match(result.error ?? "", new RegExp(`Only the first ${OCR_MAX_PDF_PAGES} of ${pageCount} pages were read by OCR`));
  });

  it("renders normal pages at full scale and shrinks big ones to the pixel budget", () => {
    assert.equal(renderScaleFor(612, 792), 2);
    const scale = renderScaleFor(10_000, 10_000);
    assert.ok(scale < 2 && scale >= 0.25, `scale ${scale}`);
    assert.ok(10_000 * scale * 10_000 * scale <= MAX_RENDER_PIXELS * 1.001, "the rendered page stays within the pixel budget");
  });

  it("refuses a page whose declared size would need an absurd image, and rejects nonsense sizes", () => {
    assert.throws(() => renderScaleFor(200_000, 200_000), /page too large/);
    assert.throws(() => renderScaleFor(0, 500), /page too large/);
    assert.throws(() => renderScaleFor(Number.NaN, 500), /page too large/);
    assert.throws(() => renderScaleFor(Number.POSITIVE_INFINITY, 500), /page too large/);
  });

  it("does not render a PDF with a huge page size, and says why", async () => {
    // A tiny file that declares a 200,000 x 200,000 point page: rendering it normally would allocate gigabytes.
    const pdf = scannedPdf(fixture("scan-finance.jpg"), 1, { width: 200_000, height: 200_000 });
    const started = Date.now();
    const result = await extractText(pdf, PDF_TYPE, "huge-page.pdf");
    assert.equal(result.status, "failed");
    assert.equal(result.text, null);
    assert.match(result.error ?? "", /too large to render safely/);
    assert.ok(Date.now() - started < 20_000, "it is refused quickly, before any rendering or OCR");
  });

  it("reports a blank scan as not read, never as read", async () => {
    const blank = scannedPdf(fixture("blank-page.jpg"), 1);
    const result = await extractText(blank, PDF_TYPE, "blank-scan.pdf");
    assert.equal(result.status, "failed");
    assert.equal(result.text, null);
  });

  it("stores the OCR text of a scanned PDF with its origin and the classification", async () => {
    const store = new DocumentStore({ ownerKey: owner, source: "test" });
    const { document } = await store.register({
      filename: "scanned-statement.pdf", mimeType: PDF_TYPE, contentBase64: scannedPdf(fixture("scan-finance.jpg"), 1).toString("base64"),
    });
    assert.equal(document.extractionStatus, "extracted");
    const intelligence = document.intelligence as { textOrigin: string; classification: { categoryId: string } };
    assert.equal(intelligence.textOrigin, "ocr");
    assert.equal(intelligence.classification.categoryId, "finance");
  });
});
