import { MIN_OCR_CONFIDENCE, OCR_PDF_TIMEOUT_MS, OcrTimeoutError, recognizeImages } from "./ocr";

/** A scanned PDF is read page by page. Longer scans are cut off, and the reader is told so. */
export const OCR_MAX_PDF_PAGES = 20;
/** 2x scale is about 144 dpi: enough for printed text, without huge images. */
const RENDER_SCALE = 2;
/** Most pixels one rendered page may have (25 megapixels). Larger pages are scaled down to fit. */
export const MAX_RENDER_PIXELS = 25_000_000;
/** A page that would need to be shrunk below this scale to fit is refused: its text would not be readable. */
const MIN_RENDER_SCALE = 0.25;

export type ScannedPdfResult =
  | { ok: true; text: string; confidence: number; pagesRead: number; pageCount: number; scriptLabel: string }
  | { ok: false; reason: "render" | "toolarge" | "unclear" | "empty" | "timeout" };

class PageTooLargeError extends Error {
  constructor() {
    super("page too large");
    this.name = "PageTooLargeError";
  }
}

/** The scale to render a page at: the normal scale, reduced so the page stays within the pixel budget. */
export function renderScaleFor(width: number, height: number): number {
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) throw new PageTooLargeError();
  const scale = Math.min(RENDER_SCALE, Math.sqrt(MAX_RENDER_PIXELS / (width * height)));
  if (scale < MIN_RENDER_SCALE) throw new PageTooLargeError();
  return scale;
}

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new OcrTimeoutError()), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

/**
 * Renders the first pages of a PDF to PNG images. Needs @napi-rs/canvas (an approved package).
 * The document is opened once, and each page's size is read first so a crafted page size cannot
 * make the renderer allocate an enormous image.
 */
async function renderPages(content: Buffer, pageCount: number): Promise<Buffer[]> {
  const { getDocumentProxy, renderPageAsImage } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(content));
  try {
    const pages: Buffer[] = [];
    for (let number = 1; number <= pageCount; number += 1) {
      const page = await pdf.getPage(number);
      const size = page.getViewport({ scale: 1 });
      const scale = renderScaleFor(size.width, size.height);
      const png = await renderPageAsImage(pdf, number, { canvasImport: () => import("@napi-rs/canvas"), scale });
      pages.push(Buffer.from(png));
    }
    return pages;
  } finally {
    await pdf.loadingTask.destroy().catch(() => undefined);
  }
}

/**
 * Reads a PDF that has no text layer by rendering its pages and running OCR on them.
 * Pages are read in order, up to OCR_MAX_PDF_PAGES, and rendering and OCR share one time limit.
 * Each outcome is reported honestly.
 */
export async function readScannedPdf(content: Buffer, pageCount: number): Promise<ScannedPdfResult> {
  const pagesToRead = Math.min(pageCount, OCR_MAX_PDF_PAGES);
  const deadline = Date.now() + OCR_PDF_TIMEOUT_MS;
  let images: Buffer[];
  try {
    images = await withDeadline(renderPages(content, pagesToRead), OCR_PDF_TIMEOUT_MS);
  } catch (error) {
    if (error instanceof OcrTimeoutError) return { ok: false, reason: "timeout" };
    if (error instanceof PageTooLargeError) return { ok: false, reason: "toolarge" };
    return { ok: false, reason: "render" };
  }
  let batch;
  try {
    batch = await recognizeImages(images, Math.max(1, deadline - Date.now()));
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
