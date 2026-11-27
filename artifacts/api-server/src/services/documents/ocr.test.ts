import { strict as assert } from "node:assert";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, describe, it } from "node:test";
import { eq } from "drizzle-orm";
import { db, documentsTable, memoryEventsTable } from "@workspace/db";
import { DocumentStore, extractText, isImageFile } from "./index";
import { readWithPaddle } from "./paddle-ocr";
import { MAX_OCR_SIDE, OcrTimeoutError, imageSize, recognizeImageText, shrinkImage } from "./ocr";

// Real images made for these tests (rendered text, not mocks). They sit next to the intelligence tests.
const FIXTURES = new URL("./intelligence/fixtures/", import.meta.url);
const fixture = (name: string) => readFileSync(new URL(name, FIXTURES));

describe("OCR of images", () => {
  it("reads an English scan, with the dates and words exact", async () => {
    const result = await extractText(fixture("scan-education.png"), "image/png", "scan-education.png");
    assert.equal(result.status, "extracted");
    assert.equal(result.origin, "ocr");
    assert.ok(result.text?.includes("Chapter 3 assignment is due on 15/03/2026"), `got: ${result.text}`);
    assert.ok(result.error?.includes("Read by OCR"), "the reader is told the text came from OCR and should be checked");
  });

  it("reads a JPEG scan (file bytes checked, not only the name)", async () => {
    const result = await extractText(fixture("scan-finance.jpg"), "image/jpeg", "scan-finance.jpg");
    assert.equal(result.status, "extracted");
    assert.ok(result.text?.includes("Total amount due AED 3,200.50"));
    assert.ok(result.text?.includes("2026-12-05"));
  });

  it("reports a blank image as having no readable text, never as read", async () => {
    const result = await extractText(fixture("blank-page.png"), "image/png", "blank-page.png");
    assert.equal(result.status, "failed");
    assert.equal(result.text, null);
    assert.match(result.error ?? "", /found no readable text/);
  });

  it("refuses bytes that are not a real PNG or JPEG, whatever the name says", async () => {
    const result = await extractText(Buffer.from("this is not an image"), "image/png", "photo.png");
    assert.equal(result.status, "failed");
    assert.match(result.error ?? "", /not a valid PNG or JPEG image/);
  });

  it("reads an image's size from its header, without decoding it", () => {
    assert.deepEqual(imageSize(fixture("scan-finance.jpg")), { width: 1400, height: 300 });
    assert.deepEqual(imageSize(fixture("scan-education.png")), { width: 1400, height: 420 });
    assert.equal(imageSize(Buffer.from("not an image at all")), null);
  });

  describe("JPEG headers are read the way a decoder reads them", () => {
    const sof = (height: number, width: number) => Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);
    const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x12, 0x34]);
    const soi = Buffer.from([0xff, 0xd8]);
    const eoi = Buffer.from([0xff, 0xd9]);
    const app1 = (payload: Buffer) => Buffer.concat([Buffer.from([0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 255]), payload]);

    it("reads the size of a plain JPEG", () => {
      assert.deepEqual(imageSize(Buffer.concat([soi, sof(300, 1400), sos, eoi])), { width: 1400, height: 300 });
    });

    it("refuses a JPEG with two frame headers (a small decoy and a huge real one)", async () => {
      const decoy = Buffer.concat([soi, sof(10, 10), sof(60_000, 60_000), sos, eoi]);
      assert.equal(imageSize(decoy), null);
      const result = await extractText(decoy, "image/jpeg", "decoy.jpg");
      assert.equal(result.status, "failed");
      assert.match(result.error ?? "", /size could not be read/);
    });

    it("refuses a JPEG whose frame header only appears after the image data starts", () => {
      assert.equal(imageSize(Buffer.concat([soi, sos, sof(1, 1), eoi])), null);
    });

    it("does not read a thumbnail embedded in a metadata segment as the image size", () => {
      const withThumbnail = Buffer.concat([soi, app1(sof(8, 8)), sof(100, 200), sos, eoi]);
      assert.deepEqual(imageSize(withThumbnail), { width: 200, height: 100 });
    });

    it("walks past standalone markers, which have no length", () => {
      assert.deepEqual(imageSize(Buffer.concat([soi, Buffer.from([0xff, 0xd0]), Buffer.from([0xff, 0x01]), sof(300, 1400), sos, eoi])), { width: 1400, height: 300 });
    });

    it("accepts fill bytes before a marker, and refuses a file that loses its place", () => {
      assert.deepEqual(imageSize(Buffer.concat([soi, Buffer.from([0xff, 0xff]), sof(300, 1400), sos, eoi])), { width: 1400, height: 300 });
      assert.equal(imageSize(Buffer.concat([soi, Buffer.from([0x12, 0x34, 0x56]), sof(300, 1400), sos, eoi])), null);
    });

    it("refuses a segment whose declared length runs past the end of the file", () => {
      assert.equal(imageSize(Buffer.concat([soi, Buffer.from([0xff, 0xe1, 0xff, 0xff, 0x00]), sof(300, 1400)])), null);
    });
  });

  it("refuses a PNG whose first chunk is not its header", () => {
    const png = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
    png.writeUInt32BE(13, 8);
    png.write("tEXt", 12, "ascii");
    png.writeUInt32BE(10, 16);
    png.writeUInt32BE(10, 20);
    assert.equal(imageSize(png), null);
  });

  it("refuses a small PNG that declares an enormous image (a decompression bomb)", async () => {
    const header = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
    header.writeUInt32BE(13, 8);
    header.write("IHDR", 12, "ascii");
    header.writeUInt32BE(100_000, 16);
    header.writeUInt32BE(100_000, 20);
    const started = Date.now();
    const result = await extractText(header, "image/png", "bomb.png");
    assert.equal(result.status, "failed");
    assert.match(result.error ?? "", /too large to read safely/);
    assert.ok(Date.now() - started < 5_000, "refused before any decoding or OCR starts");
  });

  it("refuses a JPEG whose header declares more pixels than allowed", async () => {
    // SOI, then an SOF0 segment declaring 60,000 x 60,000 pixels.
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0xea, 0x60, 0xea, 0x60, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9]);
    const result = await extractText(jpeg, "image/jpeg", "bomb.jpg");
    assert.equal(result.status, "failed");
    assert.match(result.error ?? "", /too large to read safely/);
  });

  it("refuses an image whose size cannot be read", async () => {
    const result = await extractText(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]), "image/png", "cut.png");
    assert.equal(result.status, "failed");
    assert.match(result.error ?? "", /size could not be read/);
  });

  it("stops OCR at the time limit and says so", async () => {
    await assert.rejects(recognizeImageText(fixture("scan-education.png"), 1), OcrTimeoutError);
    const result = await extractText(fixture("scan-education.png"), "image/png", "scan-education.png", 1);
    assert.equal(result.status, "failed");
    assert.match(result.error ?? "", /took too long/);
  });

  it("recognises image files by type or extension", () => {
    assert.equal(isImageFile("image/png", "x"), true);
    assert.equal(isImageFile("application/octet-stream", "photo.JPEG"), true);
    assert.equal(isImageFile("application/pdf", "a.pdf"), false);
  });
});

describe("multilingual OCR: one script group per document", () => {
  // Each sample is a rendered image with known text. The script group is chosen by confidence, never by file name.
  const samples: Array<{ file: string; script: string; expect: string[] }> = [
    { file: "scan-education.png", script: "latin", expect: ["Chapter 3 assignment is due on 15/03/2026"] },
    { file: "scan-french.png", script: "latin", expect: ["Résumé du rapport financier", "échéance le 15/03/2026"] },
    { file: "scan-arabic.png", script: "arabic", expect: ["شهادة الدراسة"] },
    { file: "scan-hindi.png", script: "devanagari", expect: ["नमस्ते दुनिया"] },
    { file: "scan-tamil.png", script: "tamil", expect: ["வகுப்பு"] },
    { file: "scan-bengali.png", script: "bengali", expect: ["বাংলা পাঠ"] },
    { file: "scan-malayalam.png", script: "malayalam", expect: ["ജോലി മലയാളം"] },
  ];
  for (const sample of samples) {
    it(`reads ${sample.file} with the ${sample.script} group`, async () => {
      const result = await recognizeImageText(fixture(sample.file));
      assert.equal(result.scriptLabel.toLowerCase().split(" ")[0], sample.script);
      for (const expected of sample.expect) assert.ok(result.text.includes(expected), `expected "${expected}" in: ${result.text}`);
    });
  }

  it("keeps English on the Latin group when another group ties", async () => {
    const result = await recognizeImageText(fixture("scan-education.png"));
    assert.match(result.scriptLabel, /^Latin/);
  });
});

describe("OCR text in the document store (database)", () => {
  const owner = `ocr-test-${randomUUID()}`;
  const store = new DocumentStore({ ownerKey: owner, source: "test" });

  after(async () => {
    await db.delete(documentsTable).where(eq(documentsTable.ownerKey, owner));
    await db.delete(memoryEventsTable).where(eq(memoryEventsTable.ownerKey, owner));
  });

  it("stores OCR text with its origin, and the classification and dates from it", async () => {
    const { document, created } = await store.register({
      filename: "scan-finance.jpg", mimeType: "image/jpeg", contentBase64: fixture("scan-finance.jpg").toString("base64"),
    });
    assert.equal(created, true);
    assert.equal(document.extractionStatus, "extracted");
    const intelligence = document.intelligence as {
      textOrigin: string; classification: { categoryId: string }; facts: { deadlines: Array<{ value: string }> };
    };
    assert.equal(intelligence.textOrigin, "ocr");
    assert.equal(intelligence.classification.categoryId, "finance");
    assert.ok(intelligence.facts.deadlines.some((fact) => fact.value === "2026-12-05"));
  });
});

describe("OCR speed on photos and retrying a failed upload", () => {
  it("shrinks a large image to the OCR size limit, and leaves a small one as it is", async () => {
    const small = fixture("scan-education.png");
    assert.equal(await shrinkImage(small, MAX_OCR_SIDE), small, "a small image is not copied");
    const shrunk = await shrinkImage(fixture("bill-bilingual.jpg"), MAX_OCR_SIDE);
    const size = imageSize(shrunk)!;
    assert.equal(Math.max(size.width, size.height), MAX_OCR_SIDE);
    assert.equal(Math.round((size.width / size.height) * 100), Math.round((2800 / 1100) * 100), "the shape is kept");
  });

  it("reads an English and Arabic bill with both languages, in well under the time limit", async () => {
    const started = Date.now();
    const result = await recognizeImageText(fixture("bill-bilingual.jpg"));
    const seconds = (Date.now() - started) / 1000;
    assert.match(result.scriptLabel, /^Arabic/, "the Arabic group reads both scripts, so it wins on a bilingual bill");
    assert.ok(result.text.includes("DUBAI ELECTRICITY AND WATER AUTHORITY"), result.text);
    assert.ok(result.text.includes("فاتورة ضريبية"), result.text);
    assert.ok(result.text.includes("AED 534.14"), result.text);
    assert.ok(seconds < 60, `took ${seconds.toFixed(1)} s`);
  });
});

describe("uploading the same file again after a failed reading", () => {
  const owner = `ocr-retry-${randomUUID()}`;
  const store = new DocumentStore({ ownerKey: owner, source: "test" });
  after(async () => {
    await db.delete(documentsTable).where(eq(documentsTable.ownerKey, owner));
    await db.delete(memoryEventsTable).where(eq(memoryEventsTable.ownerKey, owner));
  });

  it("reads it again instead of returning the earlier failure", async () => {
    const image = fixture("scan-finance.jpg");
    // As stored after a timeout.
    const [failed] = await db.insert(documentsTable).values({
      ownerKey: owner, filename: "bill.jpg", mimeType: "image/jpeg", sizeBytes: image.length,
      sha256: createHash("sha256").update(image).digest("hex"), source: "upload",
      extractionStatus: "failed", extractionError: "Reading the image took too long, so it was stopped.", extractedText: null,
    }).returning();
    const { document, created } = await store.register({ filename: "bill.jpg", mimeType: "image/jpeg", contentBase64: image.toString("base64") });
    assert.equal(created, false, "it is the same document, not a duplicate");
    assert.equal(document.id, failed!.id);
    assert.equal(document.extractionStatus, "extracted");
    assert.match(document.extractedText ?? "", /AED 3,200\.50/);
    const events = await db.select().from(memoryEventsTable).where(eq(memoryEventsTable.entityId, failed!.id));
    assert.ok(events.some((event) => event.action === "updated"), "the new reading is in the history");
  });

  it("returns a document that was read successfully as it is, without reading it again", async () => {
    const image = fixture("scan-education.png");
    const first = await store.register({ filename: "notes.png", mimeType: "image/png", contentBase64: image.toString("base64") });
    const started = Date.now();
    const second = await store.register({ filename: "notes.png", mimeType: "image/png", contentBase64: image.toString("base64") });
    assert.equal(second.created, false);
    assert.equal(second.document.id, first.document.id);
    assert.ok(Date.now() - started < 3_000, "no second OCR run");
  });
});

describe("PaddleOCR rescue for hard photos", () => {
  it("reads English text locally with PaddleOCR, with a confidence on Tesseract's scale", async () => {
    const reading = await readWithPaddle(fixture("scan-education.png"));
    assert.ok(reading.text.includes("Chapter 3 assignment is due on 15/03/2026"), reading.text);
    assert.ok(reading.confidence > 90 && reading.confidence <= 100, `confidence ${reading.confidence}`);
    assert.ok(reading.lines >= 2);
  });

  it("finds no readable text in a blank image", async () => {
    const reading = await readWithPaddle(fixture("blank-page.png"));
    assert.equal(reading.lines, 0);
  });

  it("does not hand a bilingual (English and Arabic) bill to PaddleOCR, which would drop the Arabic", async () => {
    const result = await recognizeImageText(fixture("bill-bilingual.jpg"));
    assert.match(result.scriptLabel, /^Arabic/);
    assert.ok(result.text.includes("فاتورة ضريبية"), result.text);
  });

  it("keeps clean scans on Tesseract, which reads them exactly", async () => {
    const result = await recognizeImageText(fixture("scan-finance.jpg"));
    assert.doesNotMatch(result.scriptLabel, /PaddleOCR/);
    assert.ok(result.text.includes("AED 3,200.50"), result.text);
  });
});
