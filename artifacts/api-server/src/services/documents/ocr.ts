/**
 * Optical character recognition, run locally with tesseract.js. Images and page
 * renders never leave the machine. Only the language data is downloaded, once,
 * the first time a language is used.
 *
 * One language set cannot read every script well: adding languages to one run
 * lowers accuracy (a French date read as "06" with seven languages at once, "15/03/2026"
 * with French alone). So each document is read with one script group: every group is
 * tried on its first pages, and the group with the highest confidence is used for the rest.
 */

import { mkdirSync } from "node:fs";
import { readWithPaddle } from "./paddle-ocr";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Script groups, Latin first: on a tie the Latin group wins. */
export const OCR_SCRIPT_GROUPS: ReadonlyArray<{ id: string; label: string; languages: string }> = [
  { id: "latin", label: "Latin (English, French)", languages: "eng+fra" },
  { id: "arabic", label: "Arabic", languages: "ara+eng" },
  { id: "devanagari", label: "Devanagari (Hindi)", languages: "hin+eng" },
  { id: "tamil", label: "Tamil", languages: "tam+eng" },
  { id: "bengali", label: "Bengali", languages: "ben+eng" },
  { id: "malayalam", label: "Malayalam", languages: "mal+eng" },
];
/** How many leading pages are used to choose the script group. */
export const OCR_SELECTION_PAGES = 3;
/** Longest OCR may take for one image, including the first-time language download. */
export const OCR_TIMEOUT_MS = 120_000;
/** Longest OCR may take for a whole scanned PDF. */
export const OCR_PDF_TIMEOUT_MS = 300_000;
/** Below this average word confidence the text is too unreliable to store as read. */
export const MIN_OCR_CONFIDENCE = 40;

/** Most pixels an image may have (40 megapixels). A small file can declare far more, which would exhaust memory when decoded. */
export const MAX_IMAGE_PIXELS = 40_000_000;

/** Width and height from the PNG or JPEG header, without decoding the image. Null when the header cannot be read. */
export function imageSize(content: Buffer): { width: number; height: number } | null {
  if (content.length > 24 && content.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    // The first chunk of a PNG must be its 13-byte header; a decoder rejects anything else.
    if (content.readUInt32BE(8) !== 13 || content.toString("ascii", 12, 16) !== "IHDR") return null;
    return { width: content.readUInt32BE(16), height: content.readUInt32BE(20) };
  }
  if (content.length > 4 && content[0] === 0xff && content[1] === 0xd8) return jpegSize(content);
  return null;
}

/**
 * Reads a JPEG's frame size the way a decoder walks the file, so this check and the decoder agree
 * on which size counts: markers are walked segment by segment (no byte-by-byte scanning into segment
 * data such as an embedded thumbnail), standalone markers have no length, and the header ends at the
 * start of the image data. Anything ambiguous returns null, and the caller refuses the file: a
 * missing frame header, a second one, a lost marker, or a length that does not fit.
 */
function jpegSize(content: Buffer): { width: number; height: number } | null {
  let frame: { width: number; height: number } | null = null;
  let index = 2;
  while (index + 2 <= content.length) {
    if (content[index] !== 0xff) return null;
    let marker = content[index + 1]!;
    // Any number of 0xFF fill bytes may precede a marker.
    while (marker === 0xff && index + 2 < content.length) {
      index += 1;
      marker = content[index + 1]!;
    }
    if (marker === 0x00 || marker === 0xff) return null;
    index += 2;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // standalone: no length
    if (marker === 0xd9) break; // end of image
    if (index + 2 > content.length) return null;
    const length = content.readUInt16BE(index);
    if (length < 2 || index + length > content.length) return null;
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      if (frame || length < 8) return null; // a second frame header is invalid
      frame = { height: content.readUInt16BE(index + 3), width: content.readUInt16BE(index + 5) };
    }
    if (marker === 0xda) return frame; // image data starts: the header is complete
    index += length;
  }
  return frame;
}

export type OcrResult = { text: string; confidence: number };
export type OcrBatch = { results: OcrResult[]; script: string; scriptLabel: string };

export class OcrTimeoutError extends Error {
  constructor() {
    super("ocr timeout");
    this.name = "OcrTimeoutError";
  }
}

function withLimit<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new OcrTimeoutError()), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

type Worker = Awaited<ReturnType<typeof import("tesseract.js").createWorker>>;

/**
 * Where downloaded language data is kept. Without this, tesseract writes it into the folder the
 * server was started from. JARVIS_OCR_CACHE_DIR overrides the default (a folder in the system temp directory).
 */
function cacheDirectory(): string {
  const directory = process.env.JARVIS_OCR_CACHE_DIR?.trim() || join(tmpdir(), "jarvis-ocr-cache");
  mkdirSync(directory, { recursive: true });
  return directory;
}

async function startWorker(languages: string, timeoutMs: number): Promise<Worker> {
  const { createWorker } = await import("tesseract.js");
  const starting = createWorker(languages, undefined, { logger: () => undefined, cachePath: cacheDirectory() });
  try {
    return await withLimit(starting, timeoutMs);
  } catch (error) {
    // A worker that finishes starting after the limit must not keep running in the background.
    starting.then((late) => late.terminate()).catch(() => undefined);
    throw error;
  }
}

function averageConfidence(results: OcrResult[]): number {
  return results.reduce((sum, result) => sum + result.confidence, 0) / results.length;
}

/** Images larger than this (longest side, pixels) are shrunk before OCR: phone photos are often 4000 px and read just as well at this size. */
export const MAX_OCR_SIDE = 2_500;
/** The script group is chosen on copies this small (longest side); only the chosen group reads the full image. */
const PREVIEW_SIDE = 1_400;
/** After the Latin and Arabic groups, a score this high is accepted without trying the other scripts. */
const EARLY_ACCEPT_CONFIDENCE = 85;
/** How many groups are always compared before an early accept (Latin and Arabic: an English + Arabic bill reads best with Arabic). */
const ALWAYS_COMPARED = 2;

/** A copy no larger than maxSide on its longest side, as PNG. Returns the image itself when it is already small enough. */
export async function shrinkImage(image: Buffer, maxSide: number): Promise<Buffer> {
  const size = imageSize(image);
  if (!size || Math.max(size.width, size.height) <= maxSide) return image;
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const picture = await loadImage(image);
  const scale = maxSide / Math.max(picture.width, picture.height);
  const canvas = createCanvas(Math.max(1, Math.round(picture.width * scale)), Math.max(1, Math.round(picture.height * scale)));
  canvas.getContext("2d").drawImage(picture, 0, 0, canvas.width, canvas.height);
  return canvas.encode("png");
}

/**
 * Reads the text of one document's images, all within one time limit.
 * 1. Large images are shrunk (MAX_OCR_SIDE).
 * 2. The script group is chosen on small preview copies of the first pages: Latin and Arabic are always compared;
 *    if one of them reads clearly the other scripts are skipped, otherwise every group is tried.
 * 3. Only the chosen group reads the full images.
 * Throws OcrTimeoutError when the limit is reached.
 */
export async function recognizeImages(images: Buffer[], timeoutMs = OCR_TIMEOUT_MS, options: { allowPaddle?: boolean } = {}): Promise<OcrBatch> {
  if (images.length === 0) throw new Error("No images to read.");
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(1, deadline - Date.now());
  const pages = await withLimit(Promise.all(images.map((image) => shrinkImage(image, MAX_OCR_SIDE))), remaining());
  const previews = await withLimit(Promise.all(pages.slice(0, OCR_SELECTION_PAGES).map((page) => shrinkImage(page, PREVIEW_SIDE))), remaining());

  let best: { group: (typeof OCR_SCRIPT_GROUPS)[number]; worker: Worker; results: OcrResult[]; score: number } | null = null;
  let confidentArabicWords = 0;
  try {
    for (const [index, group] of OCR_SCRIPT_GROUPS.entries()) {
      if (best && index >= ALWAYS_COMPARED && best.score >= EARLY_ACCEPT_CONFIDENCE) break;
      if (best && index === ALWAYS_COMPARED && options.allowPaddle && pages.length === 1 && best.score < HARD_IMAGE_CONFIDENCE) {
        // Neither Latin nor Arabic reads clearly: a hard photo. PaddleOCR reads Latin text on photos far better.
        const rescued = await paddleRescue(pages[0]!, confidentArabicWords, remaining());
        if (rescued) return { results: [rescued], script: "latin", scriptLabel: "Latin (PaddleOCR)" };
      }
      const worker = await startWorker(group.languages, remaining());
      try {
        const results: OcrResult[] = [];
        for (const preview of previews) {
          const { data } = await withLimit(worker.recognize(preview, {}, { blocks: group.id === "arabic" }), remaining());
          results.push({ text: data.text, confidence: data.confidence });
          if (group.id === "arabic") {
            const words = (data.blocks ?? []).flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines.flatMap((line) => line.words)));
            confidentArabicWords += words.filter((word) => word.confidence >= ARABIC_WORD_CONFIDENCE && ARABIC_WORD.test(word.text)).length;
          }
        }
        const score = averageConfidence(results);
        // Strictly better only: an equal score keeps the earlier (Latin) group.
        if (!best || score > best.score) {
          if (best) await best.worker.terminate().catch(() => undefined);
          best = { group, worker, results, score };
        } else {
          await worker.terminate().catch(() => undefined);
        }
      } catch (error) {
        await worker.terminate().catch(() => undefined);
        throw error;
      }
    }
    const chosen = best!;
    const results: OcrResult[] = [];
    for (const [index, page] of pages.entries()) {
      // A preview that is the page itself (already small) was read in full: its result is reused.
      if (index < previews.length && previews[index] === page) {
        results.push(chosen.results[index]!);
        continue;
      }
      const { data } = await withLimit(chosen.worker.recognize(page), remaining());
      results.push({ text: data.text, confidence: data.confidence });
    }
    return { results, script: chosen.group.id, scriptLabel: chosen.group.label };
  } finally {
    if (best) await best.worker.terminate().catch(() => undefined);
  }
}

/** Below this, after Latin and Arabic, Tesseract is struggling (a real photo rather than a clean scan). */
const HARD_IMAGE_CONFIDENCE = 70;
/** PaddleOCR's reading is used only when it is at least this confident. */
const PADDLE_ACCEPT_CONFIDENCE = 80;
/** Two or more confidently read Arabic words in the Arabic group's preview mean the image has Arabic text, which PaddleOCR would drop. */
const ARABIC_WORD = /[؀-ۿ]{3,}/;
/** An Arabic word counts only when read this confidently: on a noisy photo the Arabic model invents low-confidence "words". */
const ARABIC_WORD_CONFIDENCE = 80;
const ARABIC_WORDS_SEEN = 2;

/**
 * Reads a hard photo with PaddleOCR. Returns null, so Tesseract carries on, when the image has Arabic
 * (PaddleOCR leaves Arabic out silently), when PaddleOCR is not confident, or when it cannot run.
 */
async function paddleRescue(page: Buffer, confidentArabicWords: number, timeoutMs: number): Promise<OcrResult | null> {
  if (confidentArabicWords >= ARABIC_WORDS_SEEN) return null;
  try {
    const reading = await withLimit(readWithPaddle(page), timeoutMs);
    if (reading.lines === 0 || reading.confidence < PADDLE_ACCEPT_CONFIDENCE) return null;
    return { text: reading.text, confidence: reading.confidence };
  } catch (error) {
    if (error instanceof OcrTimeoutError) throw error;
    return null; // PaddleOCR could not run here: Tesseract carries on
  }
}

/** Reads the text in one image. A hard photo may be read by PaddleOCR (see recognizeImages). */
export async function recognizeImageText(content: Buffer, timeoutMs = OCR_TIMEOUT_MS): Promise<OcrResult & { scriptLabel: string }> {
  const batch = await recognizeImages([content], timeoutMs, { allowPaddle: true });
  return { ...batch.results[0]!, scriptLabel: batch.scriptLabel };
}
