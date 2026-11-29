/** Code 128 (character set B: printable ASCII 32-126). Pure data, no DOM, so the
 *  same bars can be drawn into a PDF and into an on-screen SVG. */

// Bar/space widths per symbol value 0-105 (start codes 103-105), then the stop symbol.
const PATTERNS = [
  "212222","222122","222221","121223","121322","131222","122213","122312","132212","221213",
  "221312","231212","112232","122132","122231","113222","123122","123221","223211","221132",
  "221231","213212","223112","312131","311222","321122","321221","312212","322112","322211",
  "212123","212321","232121","111323","131123","131321","112313","132113","132311","211313",
  "231113","231311","112133","112331","132131","113123","113321","133121","313121","211331",
  "231131","213113","213311","213131","311123","311321","331121","312113","312311","332111",
  "314111","221411","431111","111224","111422","121124","121421","141122","141221","112214",
  "112412","122114","122411","142112","142211","241211","221114","413111","241112","134111",
  "111242","121142","121241","114212","124112","124211","411212","421112","421211","212141",
  "214121","412121","111143","111341","131141","114113","114311","411113","411311","113141",
  "114131","311141","411131","211412","211214","211232",
];
const STOP = "2331112";
const START_B = 104;

/** True when every character can be encoded (printable ASCII, max 40 chars). */
export function canEncode128(text: string): boolean {
  return text.length > 0 && text.length <= 40 && /^[\x20-\x7e]+$/.test(text);
}

/** Alternating bar / space widths in modules, starting with a bar. Null if not encodable. */
export function code128Runs(text: string): number[] | null {
  if (!canEncode128(text)) return null;
  const values = [START_B];
  let sum = START_B;
  for (let i = 0; i < text.length; i++) {
    const v = text.charCodeAt(i) - 32;
    values.push(v);
    sum += v * (i + 1);
  }
  values.push(sum % 103);
  const runs: number[] = [];
  for (const v of values) for (const ch of PATTERNS[v]) runs.push(Number(ch));
  for (const ch of STOP) runs.push(Number(ch));
  return runs;
}

/** Bars as {x, w} in modules (x from the left edge of the first bar), plus total width. */
export function code128Bars(text: string): { bars: { x: number; w: number }[]; modules: number } | null {
  const runs = code128Runs(text);
  if (!runs) return null;
  const bars: { x: number; w: number }[] = [];
  let x = 0;
  runs.forEach((w, i) => { if (i % 2 === 0) bars.push({ x, w }); x += w; });
  return { bars, modules: x };
}
