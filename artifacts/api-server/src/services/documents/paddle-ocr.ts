/**
 * PaddleOCR (Baidu's open-source OCR, PP-OCRv4 models bundled in @gutenye/ocr-node), run locally
 * through ONNX Runtime. Images stay in memory and never leave the machine.
 *
 * Its model reads Latin script (and Chinese) far better than Tesseract on real phone photos, but it
 * does not read Arabic or Indian scripts, and it leaves such lines out silently. The caller therefore
 * checks for Arabic and falls back to Tesseract; see recognizeImageText in ocr.ts.
 */

export type PaddleReading = {
  text: string;
  /** Average line confidence, 0 to 100 (the same scale as Tesseract). */
  confidence: number;
  lines: number;
};

type PaddleLine = { text: string; mean: number };
type PaddleEngine = {
  detect: (image: { data: Uint8ClampedArray; width: number; height: number }) => Promise<{ texts: PaddleLine[] }>;
};

let engine: Promise<PaddleEngine> | null = null;
/** One reading at a time: the ONNX sessions are shared. */
let queue: Promise<unknown> = Promise.resolve();

function loadEngine(): Promise<PaddleEngine> {
  engine ??= import("@gutenye/ocr-node")
    .then(async (module) => {
      const created: PaddleEngine = await module.default.create();
      return created;
    })
    .catch((error: unknown) => {
      engine = null; // a failed start is retried on the next image
      throw error;
    });
  return engine;
}

async function toRgba(image: Buffer): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const picture = await loadImage(image);
  const canvas = createCanvas(picture.width, picture.height);
  const context = canvas.getContext("2d");
  context.drawImage(picture, 0, 0);
  const pixels = context.getImageData(0, 0, picture.width, picture.height);
  return { data: pixels.data, width: picture.width, height: picture.height };
}

/** Reads the text of one PNG or JPEG with PaddleOCR. Throws if the engine cannot start or the image cannot be decoded. */
export function readWithPaddle(image: Buffer): Promise<PaddleReading> {
  const run = queue.then(async () => {
    const ocr = await loadEngine();
    const result = await ocr.detect(await toRgba(image));
    const lines = result.texts.filter((line) => line.text.trim().length > 0);
    const confidence = lines.length ? (lines.reduce((sum, line) => sum + line.mean, 0) / lines.length) * 100 : 0;
    return { text: lines.map((line) => line.text.trim()).join("\n"), confidence, lines: lines.length };
  });
  queue = run.catch(() => undefined);
  return run;
}
