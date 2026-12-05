// Copies the OCR engine (tesseract.js worker, wasm cores, English model) into public/ocr so the app
// serves it from its own origin (the CSP only allows 'self'). Runs before dev/build; output is git-ignored.
import { cpSync, mkdirSync, existsSync } from "node:fs";
const out = "public/ocr";
const need = [
  ["node_modules/tesseract.js/dist/worker.min.js", `${out}/worker.min.js`],
  ["node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js", `${out}/core/tesseract-core-lstm.wasm.js`],
  ["node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js", `${out}/core/tesseract-core-simd-lstm.wasm.js`],
  ["node_modules/tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js", `${out}/core/tesseract-core-relaxedsimd-lstm.wasm.js`],
  ["node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz", `${out}/lang/eng.traineddata.gz`],
];
mkdirSync(`${out}/core`, { recursive: true });
mkdirSync(`${out}/lang`, { recursive: true });
for (const [from, to] of need) {
  if (!existsSync(from)) { console.warn(`[ocr] missing ${from} — receipt reading will be unavailable`); continue; }
  cpSync(from, to);
}
console.log("[ocr] assets ready in public/ocr");
