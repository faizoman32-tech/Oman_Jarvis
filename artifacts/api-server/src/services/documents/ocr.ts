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
    return { width: content.readUInt32BE(16), height: content.readUInt32BE(20) };
  }
  if (content.length > 4 && content[0] === 0xff && content[1] === 0xd8) {
    let index = 2;
    while (index + 9 < content.length) {
      if (content[index] !== 0xff) { index += 1; continue; }
      const marker = content[index + 1]!;
      if (marker === 0xff) { index += 1; continue; }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: content.readUInt16BE(index + 5), width: content.readUInt16BE(index + 7) };
      }
      index += 2 + content.readUInt16BE(index + 2);
    }
  }
  return null;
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

/**
 * Reads the text of one document's images. Chooses the script group on the first pages,
 * then reads every image with it, all within one time limit.
 * Throws OcrTimeoutError when the limit is reached.
 */
export async function recognizeImages(images: Buffer[], timeoutMs = OCR_TIMEOUT_MS): Promise<OcrBatch> {
  if (images.length === 0) throw new Error("No images to read.");
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(1, deadline - Date.now());
  const selectionImages = images.slice(0, OCR_SELECTION_PAGES);

  let best: { group: (typeof OCR_SCRIPT_GROUPS)[number]; worker: Worker; results: OcrResult[]; score: number } | null = null;
  try {
    for (const group of OCR_SCRIPT_GROUPS) {
      const worker = await startWorker(group.languages, remaining());
      try {
        const results: OcrResult[] = [];
        for (const image of selectionImages) {
          const { data } = await withLimit(worker.recognize(image), remaining());
          results.push({ text: data.text, confidence: data.confidence });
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
    const results = [...chosen.results];
    for (const image of images.slice(OCR_SELECTION_PAGES)) {
      const { data } = await withLimit(chosen.worker.recognize(image), remaining());
      results.push({ text: data.text, confidence: data.confidence });
    }
    return { results, script: chosen.group.id, scriptLabel: chosen.group.label };
  } finally {
    if (best) await best.worker.terminate().catch(() => undefined);
  }
}

/** Reads the text in one image. */
export async function recognizeImageText(content: Buffer, timeoutMs = OCR_TIMEOUT_MS): Promise<OcrResult & { scriptLabel: string }> {
  const batch = await recognizeImages([content], timeoutMs);
  return { ...batch.results[0]!, scriptLabel: batch.scriptLabel };
}
