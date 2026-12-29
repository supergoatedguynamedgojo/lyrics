import type { VisualMode } from '../types/lyrics';

export interface CoverTheme {
  hex: string;
  rgb: [number, number, number];
  softHex: string;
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
 * Harmonizes any raw sampled RGB color so it acts as a tasteful, luminous
 * accent hint on top of a deep black & midnight-blue wallpaper without garish
 * neon glare or unreadable contrast.
 */
export function harmonizeCoverRgb(r: number, g: number, b: number): CoverTheme {
  const [rawH, rawS, rawL] = rgbToHsl(r, g, b);
  const hue = rawS < 8 ? 214 : rawH; // neutral covers lean into midnight steel-blue
  const sat = rawS < 8 ? 32 : clamp(rawS, 42, 78);
  const light = clamp(rawL, 52, 68);
  const rgb = hslToRgb(hue, sat, light);
  const softRgb = hslToRgb(hue, clamp(sat * 0.72, 24, 60), 82);
  const hex = rgbToHex(rgb[0], rgb[1], rgb[2]);
  const softHex = rgbToHex(softRgb[0], softRgb[1], softRgb[2]);

  return {
    hex,
    rgb,
    softHex,
    hue: Math.round(hue),
    sat: Math.round(sat),
    light: Math.round(light),
    glowRgba: (alpha: number) => `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${clamp(alpha, 0, 1).toFixed(3)})`,
  };
}

export function defaultThemeForMode(mode: VisualMode): CoverTheme {
  switch (mode) {
    case 'inferno':
      return harmonizeCoverRgb(249, 115, 22);
    case 'tide':
      return harmonizeCoverRgb(56, 189, 248);
    case 'constellation':
      return harmonizeCoverRgb(125, 162, 245);
    case 'aurora':
      return harmonizeCoverRgb(52, 211, 153);
    case 'storm':
      return harmonizeCoverRgb(245, 158, 11);
    default:
      return harmonizeCoverRgb(212, 180, 106);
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

/**
 * Loads an album cover image safely via our same-origin proxy (for CORS pixel reading)
 * and extracts the most vibrant dominant cover color via weighted canvas sampling.
 */
export async function extractCoverThemeFromImage(
  artworkUrl: string
): Promise<{ theme: CoverTheme; image: HTMLImageElement } | null> {
  if (typeof window === 'undefined' || !artworkUrl) return null;

  const proxiedUrl = artworkUrl.startsWith('https://')
    ? `/api/artwork-proxy?url=${encodeURIComponent(artworkUrl)}`
    : artworkUrl;

  const loadImg = (src: string) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Image load failed'));
      img.src = src;
    });

  let img: HTMLImageElement;
  try {
    img = await loadImg(proxiedUrl);
  } catch {
    try {
      img = await loadImg(artworkUrl);
    } catch {
      return null;
    }
  }

  try {
    const sampleSize = 48;
    const c = document.createElement('canvas');
    c.width = sampleSize;
    c.height = sampleSize;
    const ctx = c.getContext('2d');
    if (!ctx) return { theme: harmonizeCoverRgb(96, 165, 250), image: img };
    ctx.drawImage(img, 0, 0, sampleSize, sampleSize);
    const data = ctx.getImageData(0, 0, sampleSize, sampleSize).data;

    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let wSum = 0;

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];
      if (a < 180) continue;
      const [, sat, lum] = rgbToHsl(r, g, b);
      // Skip near-black and blown-out white pixels; strongly favor rich mid-tone hues
      if (lum < 12 || lum > 90) continue;
      const lumWeight = 1 - Math.abs(lum - 50) / 50;
      const satWeight = 0.25 + (sat / 100) * 1.9;
      const w = Math.max(0.05, lumWeight * satWeight);
      rSum += r * w;
      gSum += g * w;
      bSum += b * w;
      wSum += w;
    }

    if (wSum > 0.2) {
      return {
        theme: harmonizeCoverRgb(rSum / wSum, gSum / wSum, bSum / wSum),
        image: img,
      };
    }
    return { theme: harmonizeCoverRgb(96, 165, 250), image: img };
  } catch {
    // Tainted canvas fallback (still return image for CSS/drawImage blur backdrop!)
    return { theme: harmonizeCoverRgb(96, 165, 250), image: img };
  }
}
