import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const publicDir = fileURLToPath(new URL("../../jarvis-assistant/public/", import.meta.url));
const svg = await readFile(resolve(publicDir, "jarvis-icon.svg"), "utf8");
for (const [name, size, maskable] of [
  ["jarvis-192.png", 192, false],
  ["jarvis-512.png", 512, false],
  ["jarvis-maskable.png", 512, true],
]) {
  const image = await loadImage(Buffer.from(maskable ? svg.replace('rx="105"', 'rx="0"') : svg));
  const canvas = createCanvas(size, size);
  canvas.getContext("2d").drawImage(image, 0, 0, size, size);
  await writeFile(resolve(publicDir, name), canvas.toBuffer("image/png"));
}
