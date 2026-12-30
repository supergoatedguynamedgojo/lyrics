import type { LyricLine, LyricWord } from '../types/lyrics';

export type PosterWordRole = 'small' | 'body' | 'accent' | 'hero' | 'boxed';

export type WordGlyphKind =
  | 'clock'
  | 'heart'
  | 'flame'
  | 'star'
  | 'note'
  | 'drop'
  | 'moon'
  | 'sun'
  | 'bulb'
  | 'arrowDown'
  | 'arrowUp';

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
  rotationRad: number; // subtle editorial tilt (-0.06..+0.06 rad)
  depth: number; // 3D extrusion depth multiplier (0.44..1.0)
  syllableBoxes: {
    text: string;
    x: number;
    width: number;
    startMs: number;
    endMs: number;
  }[];
}

export interface LensFocusState {
  state: 'past' | 'active' | 'upcoming';
  blurPx: number;
  opacity: number;
  zLift: number;
}

export interface LensRibbonWordBox extends PosterWordBox {
  perspectiveScale: number; // shrinks gently away to the right into 3D depth
  curveOffsetY: number; // curved lens barrel vertical bow
  curveTiltRad: number; // radial glass arc roll
  skewY: number; // oblique 3D yaw-right baseline tilt
  yawFactor: number; // normalized lens coordinate u (-1.6..+1.8)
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
 * Maps iconic lyric words to a minimalist solid vector glyph displayed beside
 * the hero word in Lens mode (e.g. clock beside "time", note beside "song").
 */
export function matchWordGlyph(raw: string): WordGlyphKind | null {
  const c = cleanWordToken(raw);
  if (/^(time|times|clock|hour|hours|minute|minutes|second|seconds|wait|waiting|late|forever|moment|always)$/.test(c)) {
    return 'clock';
  }
  if (/^(love|loved|loving|heart|hearts|heartbeat|baby|kiss|soul|feel|feeling)$/.test(c)) {
    return 'heart';
  }
  if (/^(fire|flame|flames|burn|burning|heat|ember|embers|ash|ashes|smoke|blaze|hot)$/.test(c)) {
    return 'flame';
  }
  if (/^(star|stars|starlight|sky|skies|galaxy|constellation|spark|sparks)$/.test(c)) {
    return 'star';
  }
  if (/^(song|songs|music|sing|singing|melody|sound|beat|beats|dance|dancing|radio|voice)$/.test(c)) {
    return 'note';
  }
  if (/^(rain|raining|ocean|water|wave|waves|tide|tides|river|tears|tear|cry|drown|sea|blue)$/.test(c)) {
    return 'drop';
  }
  if (/^(moon|midnight|night|nights|dream|dreams|dreaming|sleep|dark|shadow|shadows)$/.test(c)) {
    return 'moon';
  }
  if (/^(light|lights|bulb|lamp|lamps|neon|idea|ideas)$/.test(c)) {
    return 'bulb';
  }
  if (/^(down|low|lower|fall|falling|fell|deep|deeper|sink|sinking|under|floor|ground|below|beneath)$/.test(c)) {
    return 'arrowDown';
  }
  if (/^(up|rise|rising|high|higher|above|climb|lift|float|floating|fly|flying|soar|top)$/.test(c)) {
    return 'arrowUp';
  }
  if (/^(sun|sunlight|dawn|morning|gold|golden|glow|glowing|day|shine|shining|bright)$/.test(c)) {
    return 'sun';
  }
  return null;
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

  // Emotional / memorable words get a natural emphasis boost inside the square
  const EMPHASIS_WORDS = new Set([
    'love', 'fire', 'flame', 'heart', 'night', 'light', 'stars', 'star', 'sky',
    'ocean', 'rain', 'stay', 'home', 'burn', 'shine', 'glow', 'dream', 'time',
    'life', 'soul', 'eyes', 'forever', 'always', 'never', 'alive', 'free', 'rise',
    'fall', 'gold', 'golden', 'midnight', 'heaven', 'dark', 'bright', 'echo', 'lost',
  ]);

  let heroIdx = 0;
  let bestScore = -1;
  const scores = words.map((w, idx) => {
    const clean = cleanWordToken(w.text);
    const isConn = CONNECTOR_WORDS.has(clean);
    const isEmph = EMPHASIS_WORDS.has(clean);
    const len = clean.length;
    const dur = Math.max(80, w.endMs - w.startMs);
    const posBias = idx > 0 && idx < n - 1 ? 1.8 : 0.9;
    const emphBoost = isEmph ? 4.2 : 0;
    const score = (isConn ? -10 : 0) + len * 1.4 + Math.min(4.5, dur / 420) + posBias + emphBoost;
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
  measure: TextMeasureFn,
  isRtl = false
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
    const rowBaseSize = allowBoxed
      ? safeBox * (rowsIndexed.length >= 4 ? 0.145 : rowsIndexed.length === 3 ? 0.165 : 0.19)
      : hasHero
        ? safeBox * (items.length === 1 ? 0.37 : 0.27)
        : items.length === 1
          ? safeBox * (items[0].role === 'small' ? 0.125 : items[0].role === 'boxed' ? 0.19 : 0.21)
          : safeBox * (rowsIndexed.length >= 4 ? 0.145 : 0.175);

    const sized = items.map((it) => {
      let mult = 1;
      let weight = 800;
      let italic = false;
      let scaleX = 1.0;

      if (allowBoxed) {
        // Lens mode: uniform straight multi-line typography (no jagged size jumps)
        mult = 1.0;
        weight = it.role === 'hero' || it.role === 'boxed' ? 800 : 700;
        italic = false;
        scaleX = 1.0;
      } else if (it.role === 'hero') {
        mult = items.length === 1 ? 1.2 : 1.16;
        weight = 900;
        scaleX = 1.04;
      } else if (it.role === 'boxed') {
        mult = 0.88;
        weight = 800;
        italic = true;
        scaleX = 0.99;
      } else if (it.role === 'accent') {
        mult = items.length === 1 ? 0.96 : 0.94;
        weight = 800;
        italic = true;
        scaleX = 1.01;
      } else if (it.role === 'small') {
        mult = items.length === 1 ? 0.66 : 0.5;
        weight = 600;
        italic = false;
        scaleX = 0.96;
      } else {
        mult = 0.82 + (it.idx % 2) * 0.08;
        weight = 700;
        italic = false;
        scaleX = 0.96 + ((it.idx * 7) % 5) * 0.025;
      }

      const rawFont = Math.max(18, rowBaseSize * mult);
      const letterSpacing = rawFont >= 48 ? -rawFont * 0.032 : -rawFont * 0.016;
      const rawW = measure(it.word.text, rawFont, weight, italic, letterSpacing) * scaleX;
      return { ...it, rawFont, weight, italic, scaleX, letterSpacing, rawW };
    });

    // Fit row horizontally cleanly inside 94% of square width
    const glyphExtra = (s: { role: PosterWordRole; word: LyricWord }) =>
      allowBoxed && s.role === 'hero' && matchWordGlyph(s.word.text) ? 0.92 : 0;
    const gapRaw = Math.max(10, rowBaseSize * 0.24);
    const totalRawW =
      sized.reduce(
        (sum, s) =>
          sum +
          s.rawW +
          (s.role === 'boxed' ? s.rawFont * 0.44 : 0) +
          glyphExtra(s) * s.rawFont,
        0
      ) + Math.max(0, sized.length - 1) * gapRaw;
    const targetMaxW = safeBox * (allowBoxed ? 1.18 : 0.94);
    const fitH = totalRawW > targetMaxW ? targetMaxW / totalRawW : Math.min(1.18, (targetMaxW / Math.max(1, totalRawW)) * 0.88);
    const scaleFactor = allowBoxed
      ? Math.min(1.0, totalRawW > targetMaxW ? targetMaxW / totalRawW : 1.0)
      : totalRawW > targetMaxW ? fitH : Math.min(1.06, Math.max(0.84, fitH));

    const finalItems = sized.map((s) => {
      const fontSize = Math.max(16, s.rawFont * scaleFactor);
      const letterSpacing = fontSize >= 48 ? -fontSize * 0.038 : -fontSize * 0.018;
      const width = measure(s.word.text, fontSize, s.weight, s.italic, letterSpacing) * s.scaleX;
      return { ...s, fontSize, letterSpacing, width };
    });

    const maxFont = Math.max(...finalItems.map((i) => i.fontSize));
    const gap = Math.max(10, maxFont * 0.22);
    const rowWidth =
      finalItems.reduce(
        (sum, s) =>
          sum +
          s.width +
          (s.role === 'boxed' ? s.fontSize * 0.36 : 0) +
          glyphExtra(s) * s.fontSize,
        0
      ) + Math.max(0, finalItems.length - 1) * gap;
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
    let curX = isRtl ? centerX + rw * 0.5 : centerX - rw * 0.5;

    for (const item of r.items) {
      const fontSize = item.fontSize * vScale;
      const letterSpacing = item.letterSpacing * vScale;
      const width = item.width * vScale;
      const boxPad = item.role === 'boxed' ? fontSize * 0.17 : 0;
      const glyphW =
        allowBoxed && item.role === 'hero' && matchWordGlyph(item.word.text)
          ? fontSize * 0.92
          : 0;
      const slotSpan = width + boxPad * 2 + glyphW;
      const wordX = isRtl ? curX - boxPad - width : curX + boxPad;

      // Measure syllables proportionally inside the placed word width
      const syllWidths = item.word.syllables.map((s) =>
        Math.max(1, measure(s.text, fontSize, item.weight, item.italic, letterSpacing) * item.scaleX)
      );
      const sumSw = syllWidths.reduce((a, b) => a + b, 0) || 1;
      let sx = isRtl ? wordX + width : wordX;
      const syllableBoxes = item.word.syllables.map((s, si) => {
        const sw = (syllWidths[si] / sumSw) * width;
        const bx = isRtl ? sx - sw : sx;
        const box = { text: s.text, x: bx, width: sw, startMs: s.startMs, endMs: s.endMs };
        sx = isRtl ? sx - sw : sx + sw;
        return box;
      });

      // Lens mode: completely straight (0° rotation), uniform lining; Poster keeps subtle editorial tilt
      const seedAngle = Math.sin((line.index + 1) * 1.9 + item.idx * 2.7 + r.rIdx * 1.3);
      const sign = seedAngle >= 0 ? 1 : -1;
      const tiltMag =
        item.role === 'hero'
          ? 0.022 + Math.abs(Math.sin(item.idx * 1.3 + line.index)) * 0.018
          : item.role === 'accent'
            ? 0.032 + Math.abs(Math.cos(item.idx * 2.1 + line.index)) * 0.024
            : item.role === 'small'
              ? Math.abs(seedAngle) * 0.018
              : 0.016 + Math.abs(seedAngle) * 0.028;
      const rotationRad = allowBoxed ? 0 : Number((sign * tiltMag).toFixed(4));
      const depth =
        allowBoxed
          ? 0.72
          : item.role === 'hero'
            ? 1.0
            : item.role === 'accent'
              ? 0.8
              : item.role === 'small'
                ? 0.44
                : 0.64;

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
        rotationRad,
        depth,
        syllableBoxes,
      });

      curX = isRtl
        ? curX - slotSpan - r.gap * vScale
        : curX + slotSpan + r.gap * vScale;
    }

    curTop += rh + finalRowGap;
  }

  return {
    words: placed,
    bounds: { x: centerX - safeBox * 0.5, y: centerY - safeBox * 0.5, size: safeBox },
  };
}

/**
 * Asymmetric optical rack-focus physics for Lens & depth layouts:
 * words already played stay clearer with light softness, while upcoming words
 * sit further out-of-focus until the camera lens racks onto them.
 */
export function computeWordLensFocus(
  wordIndex: number,
  activeWordIndex: number,
  isIntro: boolean
): LensFocusState {
  if (isIntro) {
    return { state: 'upcoming', blurPx: 0, opacity: 0.88, zLift: 0.35 };
  }
  const delta = wordIndex - activeWordIndex;
  if (delta === 0) {
    return { state: 'active', blurPx: 0, opacity: 1.0, zLift: 1.0 };
  }
  if (delta < 0) {
    const dist = Math.abs(delta);
    return {
      state: 'past',
      blurPx: Math.min(1.5, 0.35 + dist * 0.28),
      opacity: Math.max(0.6, 0.9 - dist * 0.07),
      zLift: Math.max(0.18, 0.44 - dist * 0.08),
    };
  }
  const dist = delta;
  return {
    state: 'upcoming',
    blurPx: Math.min(7.5, 2.8 + dist * 1.4),
    opacity: Math.max(0.2, 0.5 - dist * 0.08),
    zLift: 0,
  };
}

/**
 * Single-line curved cinema lens layout: keeps every word on ONE horizontal line,
 * smoothly tracking the active word into the lens sweet spot while tilting the line
 * in 3D perspective to the right as if viewing through curved optical glass.
 */
export function computeCurvedLensLineLayout(
  line: LyricLine,
  viewportW: number,
  viewportH: number,
  focusWordFloat: number,
  manualScale: number,
  measure: TextMeasureFn
): {
  words: LensRibbonWordBox[];
  focusAnchorX: number;
  focusAnchorY: number;
} {
  const words = line.words;
  const focusAnchorX = viewportW * 0.4;
  const focusAnchorY = viewportH * 0.49;

  if (words.length === 0) {
    return { words: [], focusAnchorX, focusAnchorY };
  }

  const clampedScale = Math.max(0.75, Math.min(1.25, manualScale));
  const roles = assignWordRoles(words, false);
  const baseFont = Math.max(36, Math.min(104, viewportW * 0.066)) * clampedScale;

  // Measure every word strictly on ONE horizontal row with expressive height hierarchy
  const measured = words.map((word, idx) => {
    const role = roles[idx];
    const mult =
      role === 'hero'
        ? 1.18
        : role === 'accent'
          ? 1.05
          : role === 'small'
            ? 0.78
            : 0.94;
    const fontSize = Math.max(24, baseFont * mult);
    const weight = role === 'hero' ? 900 : role === 'accent' ? 800 : role === 'small' ? 600 : 750;
    const italic = role === 'accent';
    const letterSpacing = fontSize >= 56 ? -fontSize * 0.036 : -fontSize * 0.02;
    const width = measure(word.text, fontSize, weight, italic, letterSpacing);
    return { word, idx, role, fontSize, weight, italic, letterSpacing, width };
  });

  const gap = Math.max(18, baseFont * 0.36);
  const rawCenters: number[] = [];
  let cursor = 0;
  for (const m of measured) {
    rawCenters.push(cursor + m.width * 0.5);
    cursor += m.width + gap;
  }

  // Continuously interpolate camera focus center along the single horizontal line
  const maxIdx = Math.max(0, measured.length - 1);
  const clampedFloat = Math.max(0, Math.min(maxIdx, focusWordFloat));
  const lo = Math.floor(clampedFloat);
  const hi = Math.min(maxIdx, lo + 1);
  const frac = clampedFloat - lo;
  const focusLinearX = rawCenters[lo] + (rawCenters[hi] - rawCenters[lo]) * frac;

  const lensRadiusX = Math.max(260, viewportW * 0.44);
  const placed: LensRibbonWordBox[] = measured.map((m, idx) => {
    const rawDx = rawCenters[idx] - focusLinearX;
    const u = Math.max(-1.6, Math.min(1.9, rawDx / lensRadiusX));

    // Curved optical radial compression near edges of the curved lens
    const radialCompress = 0.96 - Math.min(0.24, Math.abs(u) * 0.095);
    const screenCenterX = focusAnchorX + rawDx * radialCompress;

    // 3D tilt-right perspective: upcoming words to the right recede gently into depth
    const perspectiveScale = Math.max(0.56, Math.min(1.16, 1 / (1 + u * 0.32)));

    // Curved glass barrel arc: gently bows forward at active focus & curves back at far rims
    const curveOffsetY = -u * Math.abs(u) * 18 - u * u * 15 - u * 12;

    // 3D oblique baseline tilt toward the upper-right horizon
    const skewY = Math.max(-0.18, Math.min(-0.04, -0.105 - u * 0.028));
    const curveTiltRad = Math.max(-0.14, Math.min(0.12, -u * 0.05));

    const screenCenterY = focusAnchorY + curveOffsetY;
    const baselineY = screenCenterY + m.fontSize * 0.32;
    const wordX = screenCenterX - m.width * 0.5;

    const syllWidths = m.word.syllables.map((s) =>
      Math.max(1, measure(s.text, m.fontSize, m.weight, m.italic, m.letterSpacing))
    );
    const sumSw = syllWidths.reduce((a, b) => a + b, 0) || 1;
    let sx = wordX;
    const syllableBoxes = m.word.syllables.map((s, si) => {
      const sw = (syllWidths[si] / sumSw) * m.width;
      const box = { text: s.text, x: sx, width: sw, startMs: s.startMs, endMs: s.endMs };
      sx += sw;
      return box;
    });

    return {
      wordIndex: idx,
      word: m.word,
      text: m.word.text,
      role: m.role,
      row: 0,
      x: wordX,
      y: baselineY,
      centerX: screenCenterX,
      centerY: screenCenterY,
      width: m.width,
      fontSize: m.fontSize,
      fontWeight: m.weight,
      italic: m.italic,
      scaleX: 1.0,
      letterSpacing: m.letterSpacing,
      rotationRad: curveTiltRad,
      depth: m.role === 'hero' ? 1.0 : m.role === 'accent' ? 0.85 : m.role === 'small' ? 0.55 : 0.72,
      perspectiveScale,
      curveOffsetY,
      curveTiltRad,
      skewY,
      yawFactor: u,
      syllableBoxes,
    };
  });

  return { words: placed, focusAnchorX, focusAnchorY };
}

export interface LensFlowSlot {
  offsetYRatio: number; // vertical offset relative to focalFontSize (negative = above, positive = below)
  scale: number; // smooth scale relative to focalFontSize (1.0 at center)
  blurPx: number; // optical depth-of-field blur
  opacity: number; // smooth fade curve
  caOffset: number; // subtle chromatic aberration fringe on out-of-focus neighbors
}

/**
 * Selects a contiguous window of at most `maxVisible` words (default 6)
 * centered around `focusGlobalIdx` with up to 2 past words above and 3 upcoming words below.
 */
export function selectLensWindowIndices(
  totalWords: number,
  focusGlobalIdx: number,
  maxVisible = 6
): { start: number; end: number } {
  const cap = Math.max(1, Math.min(6, maxVisible));
  if (totalWords <= cap) {
    return { start: 0, end: totalWords };
  }
  const pastKeep = Math.min(2, Math.floor((cap - 1) / 2));
  const clampedFocus = Math.max(0, Math.min(totalWords - 1, Math.round(focusGlobalIdx)));
  let start = clampedFocus - pastKeep;
  if (start < 0) start = 0;
  let end = start + cap;
  if (end > totalWords) {
    end = totalWords;
    start = Math.max(0, end - cap);
  }
  return { start, end };
}

/**
 * Groups consecutive words of a single lyric line into a natural mix of 1-word and 2-word Lens rows.
 * Large words (`cleanLen >= 6`), `hero`, and `boxed` accent words stay solo (1 word per line);
 * two consecutive small words pair up onto 1 line only if they comfortably fit together.
 */
export function groupWordsIntoLensRows<T extends { word: LyricWord; role: 'normal' | 'hero' | 'boxed' }>(
  items: T[],
  maxPairChars = 9
): T[][] {
  const rows: T[][] = [];
  let i = 0;
  while (i < items.length) {
    const cur = items[i];
    const next = i + 1 < items.length ? items[i + 1] : null;
    if (next) {
      const curLen = cleanWordToken(cur.word.text).length;
      const nextLen = cleanWordToken(next.word.text).length;
      const curCanPair = cur.role === 'normal' && curLen > 0 && curLen <= 5;
      const nextCanPair = next.role === 'normal' && nextLen > 0 && nextLen <= 5;
      if (curCanPair && nextCanPair && curLen + nextLen <= maxPairChars) {
        rows.push([cur, next]);
        i += 2;
        continue;
      }
    }
    rows.push([cur]);
    i += 1;
  }
  return rows;
}

/**
 * Selects a contiguous slice of Lens rows around `focusRowIdx` containing at most `maxWords` (default 6)
 * words total, always keeping the active row visible and balancing past rows above + upcoming rows below.
 */
export function selectLensWindowRows(
  rowWordCounts: number[],
  focusRowIdx: number,
  maxWords = 6
): { start: number; end: number } {
  const totalRows = rowWordCounts.length;
  if (totalRows === 0) return { start: 0, end: 0 };
  const cap = Math.max(1, Math.min(6, maxWords));
  const clamped = Math.max(0, Math.min(totalRows - 1, Math.round(focusRowIdx)));

  let start = clamped;
  let end = clamped + 1;
  let wordSum = rowWordCounts[clamped] ?? 1;

  // Alternate expanding upward (1-2 past rows) and downward (upcoming rows) within the 6-word cap
  let pastAdded = 0;
  let canUp = start > 0;
  let canDown = end < totalRows;
  while ((canUp || canDown) && wordSum < cap) {
    let progressed = false;
    // Prefer 1 past row first, then expand below, then add another past row if space allows
    const tryUp = (pastAdded < 1 || !canDown) && canUp;
    if (tryUp) {
      const c = rowWordCounts[start - 1] ?? 1;
      if (wordSum + c <= cap) {
        start -= 1;
        wordSum += c;
        pastAdded += 1;
        progressed = true;
      } else {
        canUp = false;
      }
    }
    if (wordSum < cap && canDown) {
      const c = rowWordCounts[end] ?? 1;
      if (wordSum + c <= cap) {
        end += 1;
        wordSum += c;
        progressed = true;
      } else {
        canDown = false;
      }
    }
    if (!progressed && !tryUp && canUp) {
      const c = rowWordCounts[start - 1] ?? 1;
      if (wordSum + c <= cap) {
        start -= 1;
        wordSum += c;
        pastAdded += 1;
        progressed = true;
      } else {
        canUp = false;
      }
    }
    if (!progressed) break;
    canUp = canUp && start > 0;
    canDown = canDown && end < totalRows;
  }

  return { start, end };
}

/**
 * Computes smooth vertical flow kinematics for the stacked Lens word stream.
 * `delta` is (rowIndex - smoothScrollRow): negative moves UP (past), positive enters from BELOW (upcoming).
 */
export function computeLensFlowSlot(delta: number, isIntro: boolean): LensFlowSlot {
  const absD = Math.abs(delta);
  // Smooth continuous scale curve: center row = 1.0x, ±1 ≈ 0.52x, ±2 ≈ 0.33x, ±3 ≈ 0.24x
  const scale = Math.max(0.22, Math.min(1.0, 1 / (1 + Math.pow(absD, 1.15) * 0.92)));

  // Smooth C∞ monotonic vertical spacing (eliminates velocity kinks at ±1 and ±2!)
  const sign = delta >= 0 ? 1 : -1;
  const offsetYRatio = sign * (1.02 * Math.tanh(absD * 0.92) + 0.34 * absD);

  if (isIntro) {
    const introT = Math.min(1, absD / 2.2);
    const introSmooth = introT * introT * (3 - 2 * introT);
    const blurPx = absD < 0.005 ? 0 : Math.min(8.5, introSmooth * 8.5);
    const opacity = Math.max(0.16, 0.94 - introSmooth * 0.72);
    return { offsetYRatio, scale, blurPx, opacity, caOffset: Math.min(2.2, blurPx * 0.24) };
  }

  // Smoothstep bokeh blur ramp: 0px at center with zero derivative snap, ~6.5px at ±1, ~14px at ±2
  const bNorm = Math.min(1, absD / 2.05);
  const bSmooth = bNorm * bNorm * (3 - 2 * bNorm);
  const pastScale = delta < 0 ? 0.92 : 1.0;
  const blurPx = absD < 0.005 ? 0 : Math.min(14.0, bSmooth * 14.0 * pastScale);

  // Smooth fade curve reaching 0 cleanly near |delta| >= 3.2 so rows never pop out
  const oNorm = Math.min(1, absD / 3.2);
  const oSmooth = oNorm * oNorm * (3 - 2 * oNorm);
  const opacity = absD < 0.005 ? 1.0 : Math.max(0, Math.min(1.0, 1.0 - oSmooth));

  const caOffset = blurPx >= 0.6 ? Math.min(2.8, blurPx * 0.22) : 0;
  return { offsetYRatio, scale, blurPx, opacity, caOffset };
}

export interface ConstellationEdge {
  from: number;
  to: number;
  isPrimary: boolean;
}

/**
 * Computes both the singing-order primary constellation chain AND delicate
 * secondary astronomical triangulation chords (matching Image 2 star-chart geometry).
 */
export function computeConstellationEdges(nodes: ConstellationWordNode[]): ConstellationEdge[] {
  const edges: ConstellationEdge[] = [];
  const n = nodes.length;
  if (n < 2) return edges;

  for (let i = 1; i < n; i++) {
    edges.push({ from: i - 1, to: i, isPrimary: true });
  }

  // Add subtle non-adjacent triangle chords connecting nearby stars for crisp constellation geometry
  const used = new Set<string>(edges.map((e) => `${e.from}-${e.to}`));
  const candidates: { from: number; to: number; dist: number }[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < Math.min(n, i + 4); j++) {
      const dx = nodes[j].starX - nodes[i].starX;
      const dy = nodes[j].starY - nodes[i].starY;
      const dist = Math.hypot(dx, dy);
      const key = `${i}-${j}`;
      if (!used.has(key) && dist > 48) {
        candidates.push({ from: i, to: j, dist });
      }
    }
  }
  candidates.sort((a, b) => a.dist - b.dist);
  const maxSecondary = Math.min(4, Math.max(1, Math.floor(n / 2)));
  const startOffset = n >= 5 ? 1 : 0; // skip anchor lead-in chord when possible so first star stays clean
  for (let k = startOffset; k < candidates.length && edges.length < n - 1 + maxSecondary; k++) {
    const c = candidates[k];
    if (n >= 5 && c.from === 0) continue;
    edges.push({ from: c.from, to: c.to, isPrimary: false });
  }
  return edges;
}

/**
 * Plots words along an ascending astronomical constellation star path in exact singing order
 * matching Image 2 (`needle` anchored lower-left → delicate rising cluster across the sky).
 */
export function computeConstellationPath(
  line: LyricLine,
  width: number,
  height: number,
  manualScale = 1,
  isRtl = false
): ConstellationWordNode[] {
  const words = line.words;
  const n = words.length;
  if (n === 0) return [];

  const roles = assignWordRoles(words, false);
  const marginX = Math.max(76, width * 0.13);
  const spanX = Math.max(260, width - marginX * 2);
  const baseMidY = height * 0.45;
  const ampY = Math.min(height * 0.24, 185);

  // Deterministic seed based on line index so each line forms a unique star chart
  const seed = (line.index + 1) * 1.41;

  // Curated zigzag constellation offsets that resemble Image 2 while strictly preserving reading order (LTR or RTL)
  const patternY = [0.68, 0.02, 0.44, -0.34, -0.10, -0.62, -0.72, -0.26, 0.14];

  return words.map((word, idx) => {
    const t = n === 1 ? 0.5 : idx / (n - 1);
    // Gentle non-uniform horizontal spacing gives a dramatic isolated lead star
    const warpedT = n >= 4 ? Math.pow(t, 0.88) : t;
    const xBase = isRtl ? marginX + (1 - warpedT) * spanX : marginX + warpedT * spanX;

    const pIdx = idx % patternY.length;
    const zigY =
      n <= 3
        ? (0.5 - t) * 0.55 + Math.sin(t * Math.PI * 1.5 + seed) * 0.25
        : patternY[pIdx] * 0.82 + Math.sin(idx * 1.7 + seed) * 0.18;

    const starX = Math.max(marginX * 0.9, Math.min(width - marginX * 0.9, xBase));
    const starY = Math.max(height * 0.2, Math.min(height * 0.72, baseMidY + zigY * ampY));

    const isFirst = idx === 0;
    const role = roles[idx] === 'hero' ? 'hero' : roles[idx] === 'small' ? 'small' : 'body';
    const basePx = Math.max(20, Math.min(52, Math.min(width, height) * 0.044)) * manualScale;
    const fontSize =
      role === 'hero'
        ? basePx * 1.62
        : isFirst
          ? basePx * 1.42
          : role === 'small'
            ? basePx * 0.74
            : basePx * 0.94;

    // Place labels cleanly below every star (matching Image 2 star-chart readability),
    // with generous extra clearance beneath the reticle star
    const labelBelow = true;
    const starClearance = isFirst || role === 'hero' ? Math.max(46, fontSize * 0.95) : 16;

    return {
      wordIndex: idx,
      word,
      text: word.text,
      role,
      starX,
      starY,
      labelX: starX,
      labelY: starY + starClearance + fontSize * 0.78,
      labelBelow,
      fontSize,
      fontWeight: role === 'hero' || isFirst ? 800 : role === 'small' ? 500 : 600,
    };
  });
}
