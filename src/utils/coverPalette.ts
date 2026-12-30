import type { VisualMode } from '../types/lyrics';

export interface CoverTheme {
  hex: string;
  rgb: [number, number, number];
  softHex: string;
  palette: [number, number, number][];
  glowRgba: (alpha: number) => string;
  hue: number;
  sat: number;
  light: number;
}

export function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h /= 6;
  }
  return [h * 360, s * 100, l * 100];
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = ((h % 360) + 360) % 360 / 360;
  const sn = clamp(s, 0, 100) / 100;
  const ln = clamp(l, 0, 100) / 100;
  if (sn === 0) {
    const v = Math.round(ln * 255);
    return [v, v, v];
  }
  const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
  const p = 2 * ln - q;
  const hue2rgb = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [
    Math.round(hue2rgb(hn + 1 / 3) * 255),
    Math.round(hue2rgb(hn) * 255),
    Math.round(hue2rgb(hn - 1 / 3) * 255),
  ];
}

export function rgbToHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0'))
      .join('')
  );
}

/**
 * Generates a 4-swatch luminous analogous/split haze palette derived from a base HSL hue.
 */
export function buildAnalogousPalette(
  hue: number,
  sat: number,
  light: number
): [number, number, number][] {
  const baseS = clamp(sat, 38, 78);
  const baseL = clamp(light, 56, 72);
  return [
    hslToRgb(hue, baseS, baseL),
    hslToRgb(hue - 34, clamp(baseS * 0.92, 34, 74), clamp(baseL + 5, 58, 78)),
    hslToRgb(hue + 38, clamp(baseS * 0.88, 34, 72), clamp(baseL + 3, 56, 76)),
    hslToRgb(hue + 148, clamp(baseS * 0.68, 28, 62), clamp(baseL + 6, 58, 78)),
  ];
}

function harmonizeSwatch(rgb: [number, number, number]): [number, number, number] {
  const [rawH, rawS, rawL] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  const hue = rawS < 8 ? 214 : rawH;
  const sat = rawS < 8 ? 34 : clamp(rawS, 40, 82);
  const light = clamp(rawL, 54, 72);
  return hslToRgb(hue, sat, light);
}

function hueDistance(a: [number, number, number], b: [number, number, number]): number {
  const [ha] = rgbToHsl(a[0], a[1], a[2]);
  const [hb] = rgbToHsl(b[0], b[1], b[2]);
  const d = Math.abs(ha - hb);
  return Math.min(d, 360 - d);
}

/**
 * Samples dominant vibrant color plus up to 4 distinct quadrant accent swatches
 * from raw RGBA image pixels (pure helper, testable without DOM).
 */
export function extractPaletteFromPixels(
  data: Uint8ClampedArray | number[],
  size: number
): { dominant: [number, number, number]; palette: [number, number, number][] } {
  const half = Math.max(1, Math.floor(size / 2));
  const quadSums = [
    { r: 0, g: 0, b: 0, w: 0 },
    { r: 0, g: 0, b: 0, w: 0 },
    { r: 0, g: 0, b: 0, w: 0 },
    { r: 0, g: 0, b: 0, w: 0 },
  ];
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let wSum = 0;

  for (let y = 0; y < size; y++) {
    const qy = y < half ? 0 : 2;
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];
      if (a < 180) continue;
      const [, sat, lum] = rgbToHsl(r, g, b);
      if (lum < 10 || lum > 92) continue;
      const lumWeight = 1 - Math.abs(lum - 52) / 52;
      const satWeight = 0.25 + (sat / 100) * 2.1;
      const w = Math.max(0.05, lumWeight * satWeight);

      rSum += r * w;
      gSum += g * w;
      bSum += b * w;
      wSum += w;

      const qi = qy + (x < half ? 0 : 1);
      quadSums[qi].r += r * w;
      quadSums[qi].g += g * w;
      quadSums[qi].b += b * w;
      quadSums[qi].w += w;
    }
  }

  const dominant: [number, number, number] =
    wSum > 0.2
      ? [rSum / wSum, gSum / wSum, bSum / wSum]
      : [110, 168, 254];

  const [dh, ds, dl] = rgbToHsl(dominant[0], dominant[1], dominant[2]);
  const fallbackPalette = buildAnalogousPalette(ds < 8 ? 214 : dh, ds < 8 ? 38 : ds, dl);

  const candidates = quadSums
    .filter((q) => q.w > 0.15)
    .sort((a, b) => b.w - a.w)
    .map((q) => harmonizeSwatch([q.r / q.w, q.g / q.w, q.b / q.w]));

  const palette: [number, number, number][] = [];
  for (const sw of candidates) {
    if (palette.length >= 4) break;
    // Encourage chromatic variety while keeping the primary swatch
    if (palette.length === 0 || palette.every((existing) => hueDistance(existing, sw) >= 18)) {
      palette.push(sw);
    }
  }

  // Pad with harmonious analogous swatches if artwork is monochromatic or sparse
  for (const fb of fallbackPalette) {
    if (palette.length >= 4) break;
    if (palette.every((existing) => hueDistance(existing, fb) >= 16)) {
      palette.push(fb);
    }
  }
  while (palette.length < 4) {
    palette.push(fallbackPalette[palette.length % fallbackPalette.length]);
  }

  return { dominant, palette };
}

/**
 * Harmonizes any raw sampled RGB color so it acts as a tasteful, luminous
 * accent hint and light-haze palette on top of dark or frosted acrylic backdrops.
 */
export function harmonizeCoverRgb(
  r: number,
  g: number,
  b: number,
  customPalette?: [number, number, number][]
): CoverTheme {
  const [rawH, rawS, rawL] = rgbToHsl(r, g, b);
  const hue = rawS < 8 ? 214 : rawH; // neutral covers lean into midnight steel-blue
  const sat = rawS < 8 ? 32 : clamp(rawS, 42, 78);
  const light = clamp(rawL, 52, 68);
  const rgb = hslToRgb(hue, sat, light);
  const softRgb = hslToRgb(hue, clamp(sat * 0.72, 24, 60), 82);
  const hex = rgbToHex(rgb[0], rgb[1], rgb[2]);
  const softHex = rgbToHex(softRgb[0], softRgb[1], softRgb[2]);

  const palette =
    customPalette && customPalette.length >= 3
      ? customPalette.slice(0, 4).map((sw) => harmonizeSwatch(sw))
      : buildAnalogousPalette(hue, sat, light);

  while (palette.length < 4) {
    palette.push(buildAnalogousPalette(hue, sat, light)[palette.length % 4]);
  }

  return {
    hex,
    rgb,
    softHex,
    palette,
    hue: Math.round(hue),
    sat: Math.round(sat),
    light: Math.round(light),
    glowRgba: (alpha: number) => `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${clamp(alpha, 0, 1).toFixed(3)})`,
  };
}

export function defaultThemeForMode(mode: VisualMode): CoverTheme {
  switch (mode) {
    case 'inferno':
      return harmonizeCoverRgb(249, 115, 22, [
        [249, 115, 22],
        [251, 146, 60],
        [244, 63, 94],
        [250, 204, 21],
      ]);
    case 'tide':
      return harmonizeCoverRgb(56, 189, 248, [
        [56, 189, 248],
        [45, 212, 191],
        [99, 102, 241],
        [125, 211, 252],
      ]);
    case 'constellation':
      return harmonizeCoverRgb(125, 162, 245, [
        [125, 162, 245],
        [167, 139, 250],
        [96, 165, 250],
        [192, 132, 252],
      ]);
    case 'aurora':
      return harmonizeCoverRgb(52, 211, 153, [
        [52, 211, 153],
        [56, 189, 248],
        [129, 140, 248],
        [45, 212, 191],
      ]);
    case 'storm':
      return harmonizeCoverRgb(245, 158, 11, [
        [245, 158, 11],
        [251, 113, 133],
        [96, 165, 250],
        [253, 186, 116],
      ]);
    default:
      return harmonizeCoverRgb(212, 180, 106, [
        [212, 180, 106],
        [168, 162, 158],
        [147, 197, 253],
        [244, 212, 148],
      ]);
  }
}

/**
 * Deterministic fallback hue derived from song title & artist when no artwork image exists.
 */
export function deriveThemeFromTitle(title: string, artist: string, mode: VisualMode): CoverTheme {
  if (!title && !artist) return defaultThemeForMode(mode);
  const base = defaultThemeForMode(mode);
  let hash = 0;
  const str = `${title}|${artist}`;
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  const shift = ((hash % 40) - 20) * 0.7;
  const rgb = hslToRgb(base.hue + shift, base.sat, base.light);
  return harmonizeCoverRgb(rgb[0], rgb[1], rgb[2]);
}

export function getProxiedArtworkUrl(artworkUrl: string): string {
  const trimmed = artworkUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('http://')) {
    return `/api/artwork-proxy?url=${encodeURIComponent(trimmed.replace(/^http:\/\//, 'https://'))}`;
  }
  if (trimmed.startsWith('https://')) {
    return `/api/artwork-proxy?url=${encodeURIComponent(trimmed)}`;
  }
  return trimmed;
}

/**
 * Loads an album cover image safely via our same-origin cached proxy (for CORS pixel reading),
 * then falls back to direct CORS and direct non-CORS loading so the cover always displays.
 */
export async function extractCoverThemeFromImage(
  artworkUrl: string
): Promise<{ theme: CoverTheme; image: HTMLImageElement } | null> {
  if (typeof window === 'undefined' || !artworkUrl) return null;

  const proxiedUrl = getProxiedArtworkUrl(artworkUrl);
  const directHttps = artworkUrl.startsWith('http://')
    ? artworkUrl.replace(/^http:\/\//, 'https://')
    : artworkUrl;

  const loadImg = (src: string, useCors: boolean) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      if (useCors) img.crossOrigin = 'anonymous';
      img.referrerPolicy = 'no-referrer';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Image load failed'));
      img.src = src;
    });

  let img: HTMLImageElement;
  try {
    img = await loadImg(proxiedUrl, true);
  } catch {
    try {
      img = await loadImg(directHttps, true);
    } catch {
      try {
        // Final fallback: load without CORS so Aura/Poster always display the album cover
        img = await loadImg(directHttps, false);
      } catch {
        return null;
      }
    }
  }

  try {
    const sampleSize = 48;
    const c = document.createElement('canvas');
    c.width = sampleSize;
    c.height = sampleSize;
    const ctx = c.getContext('2d');
    if (!ctx) return { theme: harmonizeCoverRgb(110, 168, 254), image: img };
    ctx.drawImage(img, 0, 0, sampleSize, sampleSize);
    const data = ctx.getImageData(0, 0, sampleSize, sampleSize).data;

    const extracted = extractPaletteFromPixels(data, sampleSize);
    return {
      theme: harmonizeCoverRgb(
        extracted.dominant[0],
        extracted.dominant[1],
        extracted.dominant[2],
        extracted.palette
      ),
      image: img,
    };
  } catch {
    // Tainted canvas fallback (still return image so drawImage displays the real cover art!)
    return { theme: harmonizeCoverRgb(110, 168, 254), image: img };
  }
}
