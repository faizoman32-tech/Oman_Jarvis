import { MIN_OCR_CONFIDENCE, OCR_PDF_TIMEOUT_MS, OcrTimeoutError, recognizeImages } from "./ocr";

/** A scanned PDF is read page by page. Longer scans are cut off, and the reader is told so. */
export const OCR_MAX_PDF_PAGES = 20;
/** 2x scale is about 144 dpi: enough for printed text, without huge images. */
const RENDER_SCALE = 2;

export type ScannedPdfResult =
  | { ok: true; text: string; confidence: number; pagesRead: number; pageCount: number; scriptLabel: string }
  | { ok: false; reason: "render" | "unclear" | "empty" | "timeout" };

/** Renders the first pages of a PDF to PNG images. Needs @napi-rs/canvas (an approved package). */
async function renderPages(content: Buffer, pageCount: number): Promise<Buffer[]> {
  const { renderPageAsImage } = await import("unpdf");
  const pages: Buffer[] = [];
  for (let page = 1; page <= pageCount; page += 1) {
    const png = await renderPageAsImage(new Uint8Array(content), page, {
      canvasImport: () => import("@napi-rs/canvas"),
      scale: RENDER_SCALE,
    });
    pages.push(Buffer.from(png));
  }
  return pages;
}

/**
 * Reads a PDF that has no text layer by rendering its pages and running OCR on them.
 * Pages are read in order, up to OCR_MAX_PDF_PAGES. Each outcome is reported honestly.
 */
export async function readScannedPdf(content: Buffer, pageCount: number): Promise<ScannedPdfResult> {
  const pagesToRead = Math.min(pageCount, OCR_MAX_PDF_PAGES);
  let images: Buffer[];
  try {
    images = await renderPages(content, pagesToRead);
  } catch {
    return { ok: false, reason: "render" };
  }
  let batch;
  try {
    batch = await recognizeImages(images, OCR_PDF_TIMEOUT_MS);
  } catch (error) {
    if (error instanceof OcrTimeoutError) return { ok: false, reason: "timeout" };
    return { ok: false, reason: "render" };
  }
  const results = batch.results;
  const withText = results.filter((result) => result.text.trim().length > 0);
  if (withText.length === 0) return { ok: false, reason: "empty" };
  const confidence = results.reduce((sum, result) => sum + result.confidence, 0) / results.length;
  if (confidence < MIN_OCR_CONFIDENCE) return { ok: false, reason: "unclear" };
  const text = results
    .map((result, index) => (result.text.trim() ? `Page ${index + 1}:\n${result.text.trim()}` : null))
    .filter((part): part is string => part !== null)
    .join("\n\n");
  return { ok: true, text, confidence, pagesRead: pagesToRead, pageCount, scriptLabel: batch.scriptLabel };
}
