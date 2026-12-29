import type { LyricLine, LyricWord } from '../types/lyrics';

export type PosterWordRole = 'small' | 'body' | 'accent' | 'hero' | 'boxed';

export interface PosterWordBox {
  wordIndex: number;
  word: LyricWord;
  text: string;
  role: PosterWordRole;
  row: number;
  x: number; // left edge
  y: number; // baseline
  centerX: number;
  centerY: number;
  width: number;
  fontSize: number;
  fontWeight: number;
  italic: boolean;
  scaleX: number; // subtle editorial width variation (0.94..1.08)
  letterSpacing: number;
  syllableBoxes: {
    text: string;
    x: number;
    width: number;
    startMs: number;
    endMs: number;
  }[];
}

export interface ConstellationWordNode {
  wordIndex: number;
  word: LyricWord;
  text: string;
  role: 'small' | 'body' | 'hero';
  starX: number;
  starY: number;
  labelX: number; // centered anchor
  labelY: number; // baseline
  labelBelow: boolean;
  fontSize: number;
  fontWeight: number;
}

const CONNECTOR_WORDS = new Set([
  'the', 'a', 'an', 'to', 'in', 'on', 'of', 'and', 'or', 'but', 'for', 'with',
  'is', 'it', 'be', 'am', 'are', 'was', 'as', 'at', 'by', 'up', 'so', 'no',
  'my', 'me', 'we', 'us', 'you', 'your', 'i', 'im', "i'm", 'its', "it's",
  'from', 'into', 'like', 'just', 'that', 'this', 'all', 'not',
]);

export function cleanWordToken(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9']/g, '');
}

/**
 * Splits words in strict reading order into balanced poster rows
 * matching the iconic multi-line square compositions (e.g. `the / song / Every`).
 */
export function partitionWordsIntoRows(words: LyricWord[]): LyricWord[][] {
  const n = words.length;
  if (n <= 1) return [words];
  if (n === 2) return [[words[0]], [words[1]]];
  if (n === 3) return [[words[0]], [words[1]], [words[2]]];
  if (n === 4) {
    // Favor dramatic middle row (1 / 1 / 2 or 2 / 1 / 1)
    const w1Len = cleanWordToken(words[1].text).length;
    const w2Len = cleanWordToken(words[2].text).length;
    if (w1Len >= w2Len) return [[words[0]], [words[1]], [words[2], words[3]]];
    return [[words[0], words[1]], [words[2]], [words[3]]];
  }
  if (n === 5) return [[words[0], words[1]], [words[2]], [words[3], words[4]]];
  if (n === 6) return [[words[0], words[1]], [words[2], words[3]], [words[4], words[5]]];
  if (n === 7) return [[words[0], words[1]], [words[2], words[3]], [words[4], words[5], words[6]]];
  if (n === 8) return [[words[0], words[1]], [words[2], words[3]], [words[4], words[5]], [words[6], words[7]]];

  // For longer lines (9+), balance cleanly across 4 rows inside the square
  const perRow = Math.ceil(n / 4);
  const rows: LyricWord[][] = [];
  for (let i = 0; i < n; i += perRow) {
    rows.push(words.slice(i, i + perRow));
  }
  return rows;
}

/**
 * Assigns typographic roles deterministically so every line inside the square
 * has unmistakable scale contrast (small connectors, chunky hero word, accent/boxed word).
 */
export function assignWordRoles(
  words: LyricWord[],
  allowBoxed: boolean
): PosterWordRole[] {
  const n = words.length;
  if (n === 0) return [];
  if (n === 1) return ['hero'];

  let heroIdx = 0;
  let bestScore = -1;
  const scores = words.map((w, idx) => {
    const clean = cleanWordToken(w.text);
    const isConn = CONNECTOR_WORDS.has(clean);
    const len = clean.length;
    const dur = Math.max(80, w.endMs - w.startMs);
    const posBias = idx > 0 && idx < n - 1 ? 1.6 : 0.8;
    const score = (isConn ? -8 : 0) + len * 1.45 + Math.min(4, dur / 450) + posBias;
    if (score > bestScore) {
      bestScore = score;
      heroIdx = idx;
    }
    return score;
  });

  // Choose one secondary emphasis word (boxed highlight for Lens / final accent for Poster)
  let accentIdx = -1;
  let secondScore = -1;
  for (let i = 0; i < n; i++) {
    if (i === heroIdx) continue;
    const clean = cleanWordToken(words[i].text);
    if (CONNECTOR_WORDS.has(clean)) continue;
    const bonus = i === n - 1 ? 2.8 : 0;
    if (scores[i] + bonus > secondScore) {
      secondScore = scores[i] + bonus;
      accentIdx = i;
    }
  }

  return words.map((w, idx) => {
    if (idx === heroIdx) return 'hero';
    if (idx === accentIdx) return allowBoxed ? 'boxed' : 'accent';
    const clean = cleanWordToken(w.text);
    if (CONNECTOR_WORDS.has(clean) || clean.length <= 2) return 'small';
    return 'body';
  });
}

export type TextMeasureFn = (
  text: string,
  fontSize: number,
  weight: number,
  italic: boolean,
  letterSpacing: number
) => number;

/**
 * Computes a tightly fitted, exact-order multi-line kinetic poster layout
 * strictly contained inside a centered square box.
 */
export function computeSquareWordLayout(
  line: LyricLine,
  centerX: number,
  centerY: number,
  boxSize: number,
  allowBoxed: boolean,
  manualScale: number,
  measure: TextMeasureFn
): { words: PosterWordBox[]; bounds: { x: number; y: number; size: number } } {
  const words = line.words;
  const clampedScale = Math.max(0.75, Math.min(1.25, manualScale));
  const safeBox = boxSize * clampedScale;

  if (words.length === 0) {
    return {
      words: [],
      bounds: { x: centerX - safeBox * 0.5, y: centerY - safeBox * 0.5, size: safeBox },
    };
  }

  const roles = assignWordRoles(words, allowBoxed);
  const rowsWords = partitionWordsIntoRows(words);

  // Map word object back to original index
  let cursorIdx = 0;
  const rowsIndexed = rowsWords.map((row) =>
    row.map((word) => {
      const idx = cursorIdx++;
      return { word, idx, role: roles[idx] };
    })
  );

  // Calculate base target font sizes & editorial width ratios per word role
  const rowSpecs = rowsIndexed.map((items, rIdx) => {
    const hasHero = items.some((it) => it.role === 'hero');
    const rowBaseSize =
      hasHero
        ? safeBox * (items.length === 1 ? 0.34 : 0.25)
        : items.length === 1
          ? safeBox * (items[0].role === 'small' ? 0.13 : items[0].role === 'boxed' ? 0.19 : 0.21)
          : safeBox * (rowsIndexed.length >= 4 ? 0.145 : 0.175);

    const sized = items.map((it) => {
      let mult = 1;
      let weight = 800;
      let italic = false;
      let scaleX = 1.0;

      if (it.role === 'hero') {
        mult = items.length === 1 ? 1.12 : 1.08;
        weight = 900;
        scaleX = 1.03;
      } else if (it.role === 'boxed') {
        mult = 0.88;
        weight = 800;
        italic = true;
        scaleX = 0.99;
      } else if (it.role === 'accent') {
        mult = items.length === 1 ? 0.92 : 0.9;
        weight = 800;
        italic = true;
        scaleX = 1.0;
      } else if (it.role === 'small') {
        mult = items.length === 1 ? 0.72 : 0.56;
        weight = 600;
        italic = false;
        scaleX = 0.97;
      } else {
        mult = 0.84 + (it.idx % 2) * 0.08;
        weight = 700;
        italic = false;
        scaleX = 0.96 + ((it.idx * 7) % 5) * 0.025;
      }

      const rawFont = Math.max(18, rowBaseSize * mult);
      const letterSpacing = rawFont >= 48 ? -rawFont * 0.038 : -rawFont * 0.018;
      const rawW = measure(it.word.text, rawFont, weight, italic, letterSpacing) * scaleX;
      return { ...it, rawFont, weight, italic, scaleX, letterSpacing, rawW };
    });

    // Fit row horizontally cleanly inside 94% of square width
    const gapRaw = Math.max(10, rowBaseSize * 0.24);
    const totalRawW =
      sized.reduce((sum, s) => sum + s.rawW + (s.role === 'boxed' ? s.rawFont * 0.42 : 0), 0) +
      Math.max(0, sized.length - 1) * gapRaw;
    const targetMaxW = safeBox * 0.94;
    const fitH = totalRawW > targetMaxW ? targetMaxW / totalRawW : Math.min(1.18, (targetMaxW / Math.max(1, totalRawW)) * 0.88);
    const scaleFactor = totalRawW > targetMaxW ? fitH : Math.min(1.06, Math.max(0.84, fitH));

    const finalItems = sized.map((s) => {
      const fontSize = Math.max(16, s.rawFont * scaleFactor);
      const letterSpacing = fontSize >= 48 ? -fontSize * 0.038 : -fontSize * 0.018;
      const width = measure(s.word.text, fontSize, s.weight, s.italic, letterSpacing) * s.scaleX;
      return { ...s, fontSize, letterSpacing, width };
    });

    const maxFont = Math.max(...finalItems.map((i) => i.fontSize));
    const gap = Math.max(10, maxFont * 0.22);
    const rowWidth =
      finalItems.reduce((sum, s) => sum + s.width + (s.role === 'boxed' ? s.fontSize * 0.34 : 0), 0) +
      Math.max(0, finalItems.length - 1) * gap;
    const rowHeight = maxFont * 1.06;

    return { rIdx, items: finalItems, rowWidth, rowHeight, gap, maxFont };
  });

  // Fit vertically inside 92% of the square frame
  const rowGap = safeBox * 0.038;
  const totalRawH =
    rowSpecs.reduce((sum, r) => sum + r.rowHeight, 0) + Math.max(0, rowSpecs.length - 1) * rowGap;
  const maxBlockH = safeBox * 0.9;
  const vScale = totalRawH > maxBlockH ? maxBlockH / totalRawH : 1.0;

  const finalRowGap = rowGap * vScale;
  const totalFinalH =
    rowSpecs.reduce((sum, r) => sum + r.rowHeight * vScale, 0) +
    Math.max(0, rowSpecs.length - 1) * finalRowGap;

  let curTop = centerY - totalFinalH * 0.5;
  const placed: PosterWordBox[] = [];

  for (const r of rowSpecs) {
    const rh = r.rowHeight * vScale;
    const rw = r.rowWidth * vScale;
    const baselineY = curTop + rh * 0.82;
    let curX = centerX - rw * 0.5;

    for (const item of r.items) {
      const fontSize = item.fontSize * vScale;
      const letterSpacing = item.letterSpacing * vScale;
      const width = item.width * vScale;
      const boxPad = item.role === 'boxed' ? fontSize * 0.17 : 0;
      const wordX = curX + boxPad;

      // Measure syllables proportionally inside the placed word width
      const syllWidths = item.word.syllables.map((s) =>
        Math.max(1, measure(s.text, fontSize, item.weight, item.italic, letterSpacing) * item.scaleX)
      );
      const sumSw = syllWidths.reduce((a, b) => a + b, 0) || 1;
      let sx = wordX;
      const syllableBoxes = item.word.syllables.map((s, si) => {
        const sw = (syllWidths[si] / sumSw) * width;
        const box = { text: s.text, x: sx, width: sw, startMs: s.startMs, endMs: s.endMs };
        sx += sw;
        return box;
      });

      placed.push({
        wordIndex: item.idx,
        word: item.word,
        text: item.word.text,
        role: item.role,
        row: r.rIdx,
        x: wordX,
        y: baselineY,
        centerX: wordX + width * 0.5,
        centerY: baselineY - fontSize * 0.34,
        width,
        fontSize,
        fontWeight: item.weight,
        italic: item.italic,
        scaleX: item.scaleX,
        letterSpacing,
        syllableBoxes,
      });

      curX += width + boxPad * 2 + r.gap * vScale;
    }

    curTop += rh + finalRowGap;
  }

  return {
    words: placed,
    bounds: { x: centerX - safeBox * 0.5, y: centerY - safeBox * 0.5, size: safeBox },
  };
}

/**
 * Plots words along a graceful constellation star path in exact singing order
 * (matching reference Image 3: `needle → the → Let → low → Turn → down → the → lights`).
 */
export function computeConstellationPath(
  line: LyricLine,
  width: number,
  height: number,
  manualScale = 1
): ConstellationWordNode[] {
  const words = line.words;
  const n = words.length;
  if (n === 0) return [];

  const roles = assignWordRoles(words, false);
  const marginX = width * 0.16;
  const spanX = Math.max(260, width - marginX * 2);
  const centerY = height * 0.48;
  const ampY = Math.min(height * 0.22, 165);

  // Deterministic seed based on line index so each line forms a unique constellation
  const seed = (line.index + 1) * 1.73;

  return words.map((word, idx) => {
    const t = n === 1 ? 0.5 : idx / (n - 1);
    const xBase = marginX + t * spanX;
    // Graceful rising-then-curving astronomical silhouette
    const curveY =
      (0.5 - t) * ampY * 0.72 +
      Math.sin(t * Math.PI * 2.1 + seed) * ampY * 0.62 +
      (idx % 2 === 0 ? 1 : -1) * Math.min(34, ampY * 0.24);

    const starX = Math.max(marginX * 0.85, Math.min(width - marginX * 0.85, xBase));
    const starY = Math.max(height * 0.22, Math.min(height * 0.72, centerY + curveY));
    const role = roles[idx] === 'hero' ? 'hero' : roles[idx] === 'small' ? 'small' : 'body';
    const labelBelow = curveY >= -10;
    const basePx = Math.max(18, Math.min(46, Math.min(width, height) * 0.042)) * manualScale;
    const fontSize =
      role === 'hero' ? basePx * 1.48 : role === 'small' ? basePx * 0.76 : basePx * 0.96;

    return {
      wordIndex: idx,
      word,
      text: word.text,
      role,
      starX,
      starY,
      labelX: starX,
      labelY: labelBelow ? starY + fontSize * 1.05 + 10 : starY - 16,
      labelBelow,
      fontSize,
      fontWeight: role === 'hero' ? 800 : role === 'small' ? 500 : 700,
    };
  });
}
