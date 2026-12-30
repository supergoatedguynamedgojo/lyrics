import type { VisualMode } from '../types/lyrics';
import type { CoverTheme } from '../utils/coverPalette';
import type { Meteor, Particle, Ripple, StarNode } from './particleTypes';
import type { AudioMetrics } from '../audio/beatEngine';

interface SpriteCache {
  flameCore: HTMLCanvasElement;
  flameOuter: HTMLCanvasElement;
  smoke: HTMLCanvasElement;
  dustCyan: HTMLCanvasElement;
  dustEmerald: HTMLCanvasElement;
  dustWhite: HTMLCanvasElement;
  softGlowWarm: HTMLCanvasElement;
  softGlowCool: HTMLCanvasElement;
  softGlowEmerald: HTMLCanvasElement;
  lightShaft: HTMLCanvasElement;
  grainPattern: HTMLCanvasElement;
}

let cachedSprites: SpriteCache | null = null;

function makeRadialSprite(size: number, stops: [number, string][]): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  if (!g) return c;
  const r = size * 0.5;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  for (const [offset, color] of stops) {
    grad.addColorStop(offset, color);
  }
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return c;
}

/**
 * Pre-rendered soft-feathered volumetric light shaft (zero hard polygon edges).
 */
function makeLightShaftSprite(): HTMLCanvasElement {
  const w = 160;
  const h = 380;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  if (!g) return c;

  // Draw overlapping feathered horizontal gradients stacked vertically to create
  // a silky underwater / volumetric beam that vanishes smoothly on every side.
  const img = g.createImageData(w, h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    const ny = y / (h - 1);
    const vFade = Math.sin(Math.pow(ny, 0.72) * Math.PI) * (1 - ny * 0.35);
    const halfWidth = 0.16 + ny * 0.3;
    for (let x = 0; x < w; x++) {
      const nx = x / (w - 1) - 0.5;
      const dist = Math.abs(nx) / halfWidth;
      const hFade = dist >= 1 ? 0 : Math.pow(1 - dist * dist, 2.2);
      const a = Math.max(0, Math.min(1, vFade * hFade));
      const idx = (y * w + x) * 4;
      d[idx] = 205;
      d[idx + 1] = 236;
      d[idx + 2] = 255;
      d[idx + 3] = Math.round(a * 255);
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

function makeFilmGrainTile(): HTMLCanvasElement {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  if (!g) return c;
  const img = g.createImageData(size, size);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const v = 124 + Math.floor((Math.random() - 0.5) * 76);
    d[i] = v;
    d[i + 1] = v;
    d[i + 2] = v + 6;
    d[i + 3] = 18;
  }
  g.putImageData(img, 0, 0);
  return c;
}

export function getSprites(): SpriteCache {
  if (cachedSprites) return cachedSprites;
  cachedSprites = {
    // Rich crimson → burnt orange → restrained amber tip (never blows out to white box)
    flameCore: makeRadialSprite(64, [
      [0, 'rgba(255, 226, 150, 0.72)'],
      [0.32, 'rgba(249, 115, 22, 0.56)'],
      [0.68, 'rgba(185, 28, 28, 0.22)'],
      [1, 'rgba(127, 29, 29, 0)'],
    ]),
    flameOuter: makeRadialSprite(96, [
      [0, 'rgba(234, 88, 12, 0.36)'],
      [0.42, 'rgba(153, 27, 27, 0.2)'],
      [0.75, 'rgba(69, 10, 10, 0.06)'],
      [1, 'rgba(0, 0, 0, 0)'],
    ]),
    smoke: makeRadialSprite(64, [
      [0, 'rgba(30, 38, 56, 0.28)'],
      [0.6, 'rgba(10, 15, 28, 0.1)'],
      [1, 'rgba(0, 0, 0, 0)'],
    ]),
    dustCyan: makeRadialSprite(48, [
      [0, 'rgba(224, 242, 254, 0.85)'],
      [0.45, 'rgba(56, 189, 248, 0.34)'],
      [1, 'rgba(0, 0, 0, 0)'],
    ]),
    dustEmerald: makeRadialSprite(48, [
      [0, 'rgba(209, 250, 229, 0.82)'],
      [0.45, 'rgba(52, 211, 153, 0.32)'],
      [1, 'rgba(0, 0, 0, 0)'],
    ]),
    dustWhite: makeRadialSprite(48, [
      [0, 'rgba(248, 250, 252, 0.85)'],
      [0.42, 'rgba(186, 214, 255, 0.28)'],
      [1, 'rgba(0, 0, 0, 0)'],
    ]),
    softGlowWarm: makeRadialSprite(128, [
      [0, 'rgba(251, 146, 60, 0.34)'],
      [0.4, 'rgba(194, 65, 12, 0.16)'],
      [0.76, 'rgba(124, 45, 18, 0.05)'],
      [1, 'rgba(0, 0, 0, 0)'],
    ]),
    softGlowCool: makeRadialSprite(128, [
      [0, 'rgba(125, 211, 252, 0.28)'],
      [0.44, 'rgba(14, 116, 194, 0.12)'],
      [1, 'rgba(0, 0, 0, 0)'],
    ]),
    softGlowEmerald: makeRadialSprite(128, [
      [0, 'rgba(110, 231, 183, 0.26)'],
      [0.44, 'rgba(16, 185, 129, 0.1)'],
      [1, 'rgba(0, 0, 0, 0)'],
    ]),
    lightShaft: makeLightShaftSprite(),
    grainPattern: makeFilmGrainTile(),
  };
  return cachedSprites;
}

/**
 * Generates a pre-blurred album cover buffer once per artwork load so
 * the 60fps loop renders silky bokeh depth with breathing pan/zoom & beat pulse.
 */
export function buildBlurredCoverBuffer(
  img: HTMLImageElement | null,
  theme: CoverTheme,
  blurStrength: number
): HTMLCanvasElement {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return c;

  if (img) {
    const tmp = document.createElement('canvas');
    tmp.width = 96;
    tmp.height = 96;
    const tCtx = tmp.getContext('2d');
    if (tCtx) {
      if ('filter' in tCtx) {
        tCtx.filter = `blur(${Math.max(4, Math.round(blurStrength * 0.2))}px) saturate(1.72) brightness(1.08)`;
      }
      tCtx.drawImage(img, -14, -14, 124, 124);
      if ('filter' in ctx) {
        ctx.filter = `blur(${Math.max(6, Math.round(blurStrength * 0.28))}px) saturate(1.22)`;
      }
      ctx.drawImage(tmp, -24, -24, size + 48, size + 48);
      if ('filter' in ctx) ctx.filter = 'none';
      return c;
    }
  }

  // Synthesized luminous multi-swatch acrylic haze backdrop when no artwork is loaded
  const pal = theme.palette;
  const sw = (i: number) => pal[i % pal.length] ?? theme.rgb;
  const rgba = (rgb: [number, number, number], a: number) =>
    `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a})`;

  ctx.fillStyle = '#080E1E';
  ctx.fillRect(0, 0, size, size);

  const spots: [number, number, number, [number, number, number], number][] = [
    [0.24, 0.28, 0.68, sw(0), 0.72],
    [0.78, 0.26, 0.58, sw(1), 0.58],
    [0.28, 0.78, 0.62, sw(2), 0.56],
    [0.76, 0.76, 0.64, sw(3), 0.52],
  ];
  for (const [cx, cy, rad, col, alpha] of spots) {
    const g = ctx.createRadialGradient(
      size * cx,
      size * cy,
      6,
      size * cx,
      size * cy,
      size * rad
    );
    g.addColorStop(0, rgba(col, alpha));
    g.addColorStop(0.55, rgba(col, alpha * 0.34));
    g.addColorStop(1, rgba(col, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }

  return c;
}

export function spawnFrontierParticles(
  particles: Particle[],
  mode: VisualMode,
  x: number,
  y: number,
  lineHeight: number,
  intensity: number,
  dt: number
): void {
  const maxPool = mode === 'storm' ? 200 : mode === 'inferno' ? 190 : 140;
  if (particles.length > maxPool) return;

  const rate = Math.max(0.25, intensity);
  const spawnCount = Math.min(5, Math.max(1, Math.round(rate * (dt * 64))));

  for (let i = 0; i < spawnCount; i++) {
    // Spawn slightly behind/above the active edge so particles trail cleanly off sung ink
    const jitterY = y - Math.random() * lineHeight * 0.85;
    const jitterX = x - Math.random() * 14 + 4;

    if (mode === 'inferno') {
      const r = Math.random();
      if (r < 0.36) {
        particles.push({
          x: jitterX,
          y: jitterY,
          vx: -18 + (Math.random() - 0.5) * 32,
          vy: -(82 + Math.random() * 145) * rate,
          size: (9 + Math.random() * 13) * (0.72 + rate * 0.22),
          life: 0,
          maxLife: 0.28 + Math.random() * 0.38,
          kind: 'flame',
          hue: 16 + Math.random() * 28,
          alpha: 0.58,
          seed: Math.random() * 100,
        });
      } else if (r < 0.86) {
        particles.push({
          x: jitterX,
          y: jitterY,
          vx: -25 + (Math.random() - 0.4) * 115,
          vy: -(110 + Math.random() * 210) * rate,
          size: 1.0 + Math.random() * 2.1,
          life: 0,
          maxLife: 0.55 + Math.random() * 0.95,
          kind: 'ember',
          hue: 26 + Math.random() * 24,
          alpha: 0.92,
          seed: Math.random() * 100,
        });
      } else {
        particles.push({
          x: jitterX,
          y: jitterY - lineHeight * 0.35,
          vx: (Math.random() - 0.5) * 24,
          vy: -(32 + Math.random() * 44),
          size: 18 + Math.random() * 22,
          life: 0,
          maxLife: 0.85 + Math.random() * 0.65,
          kind: 'smoke',
          hue: 215,
          alpha: 0.16,
          seed: Math.random() * 100,
        });
      }
    } else if (mode === 'tide') {
      const isDroplet = Math.random() < 0.62;
      particles.push({
        x: jitterX,
        y: jitterY,
        vx: -22 + (Math.random() - 0.5) * 76,
        vy: isDroplet ? -(28 + Math.random() * 72) : -(42 + Math.random() * 62),
        size: isDroplet ? 1.5 + Math.random() * 2.6 : 1.8 + Math.random() * 3.6,
        life: 0,
        maxLife: isDroplet ? 0.42 + Math.random() * 0.52 : 0.85 + Math.random() * 0.8,
        kind: isDroplet ? 'droplet' : 'bubble',
        hue: 196 + Math.random() * 18,
        alpha: isDroplet ? 0.72 : 0.48,
        seed: Math.random() * 100,
      });
    } else if (mode === 'constellation') {
      if (Math.random() < 0.34) {
        // Fine sparse needle glints drifting gracefully away from the baseline
        const outAngle = -Math.PI * (0.15 + Math.random() * 0.7);
        const spd = 28 + Math.random() * 58;
        particles.push({
          x: jitterX,
          y: jitterY,
          vx: Math.cos(outAngle) * spd,
          vy: Math.sin(outAngle) * spd,
          size: 1.0 + Math.random() * 1.6,
          life: 0,
          maxLife: 0.65 + Math.random() * 0.9,
          kind: 'starburst',
          hue: 210 + Math.random() * 20,
          alpha: 0.82,
          seed: Math.random() * 100,
        });
      }
    } else if (mode === 'aurora') {
      particles.push({
        x: jitterX,
        y: jitterY,
        vx: -10 + (Math.random() - 0.3) * 34,
        vy: -(18 + Math.random() * 44),
        size: 1.8 + Math.random() * 3.2,
        life: 0,
        maxLife: 0.7 + Math.random() * 0.8,
        kind: 'dust',
        hue: 162 + Math.random() * 44,
        alpha: 0.55,
        seed: Math.random() * 100,
      });
    } else if (mode === 'storm') {
      const ang = -Math.PI * 0.85 + Math.random() * Math.PI * 1.1;
      const spd = (90 + Math.random() * 230) * rate;
      particles.push({
        x: jitterX,
        y: jitterY,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 24,
        size: 1.1 + Math.random() * 2.0,
        life: 0,
        maxLife: 0.32 + Math.random() * 0.5,
        kind: 'spark',
        hue: Math.random() < 0.7 ? 205 + Math.random() * 20 : 38 + Math.random() * 16,
        alpha: 0.9,
        seed: Math.random() * 100,
      });
    } else {
      if (Math.random() < 0.32) {
        particles.push({
          x: jitterX,
          y: jitterY,
          vx: (Math.random() - 0.5) * 18,
          vy: -(12 + Math.random() * 28),
          size: 1.4 + Math.random() * 2.4,
          life: 0,
          maxLife: 1.0 + Math.random() * 0.95,
          kind: 'dust',
          hue: 210,
          alpha: 0.52,
          seed: Math.random() * 100,
        });
      }
    }
  }
}

interface AcrylicOrbSeed {
  x: number;
  y: number;
  radius: number;
  swatchIdx: number;
  speedX: number;
  speedY: number;
  phase: number;
  alpha: number;
  hasRim: boolean;
}

const ACRYLIC_ORBS: AcrylicOrbSeed[] = [
  { x: 0.12, y: 0.18, radius: 0.052, swatchIdx: 0, speedX: 0.011, speedY: 0.008, phase: 0.2, alpha: 0.24, hasRim: true },
  { x: 0.86, y: 0.16, radius: 0.044, swatchIdx: 1, speedX: -0.009, speedY: 0.01, phase: 1.4, alpha: 0.22, hasRim: true },
  { x: 0.22, y: 0.82, radius: 0.06, swatchIdx: 2, speedX: 0.008, speedY: -0.011, phase: 2.3, alpha: 0.2, hasRim: false },
  { x: 0.79, y: 0.78, radius: 0.056, swatchIdx: 3, speedX: -0.012, speedY: -0.007, phase: 3.1, alpha: 0.22, hasRim: true },
  { x: 0.06, y: 0.52, radius: 0.026, swatchIdx: 1, speedX: 0.014, speedY: 0.012, phase: 0.8, alpha: 0.26, hasRim: true },
  { x: 0.93, y: 0.48, radius: 0.028, swatchIdx: 0, speedX: -0.013, speedY: 0.009, phase: 2.7, alpha: 0.26, hasRim: true },
  { x: 0.36, y: 0.14, radius: 0.022, swatchIdx: 3, speedX: 0.01, speedY: 0.013, phase: 4.1, alpha: 0.25, hasRim: false },
  { x: 0.66, y: 0.12, radius: 0.032, swatchIdx: 2, speedX: -0.008, speedY: 0.012, phase: 5.0, alpha: 0.21, hasRim: true },
  { x: 0.42, y: 0.88, radius: 0.03, swatchIdx: 0, speedX: 0.012, speedY: -0.009, phase: 1.9, alpha: 0.22, hasRim: true },
  { x: 0.62, y: 0.84, radius: 0.024, swatchIdx: 1, speedX: -0.011, speedY: -0.014, phase: 3.8, alpha: 0.24, hasRim: false },
  { x: 0.18, y: 0.36, radius: 0.018, swatchIdx: 2, speedX: 0.016, speedY: -0.008, phase: 0.5, alpha: 0.3, hasRim: true },
  { x: 0.82, y: 0.34, radius: 0.02, swatchIdx: 3, speedX: -0.015, speedY: 0.011, phase: 4.6, alpha: 0.28, hasRim: true },
  { x: 0.29, y: 0.64, radius: 0.016, swatchIdx: 1, speedX: 0.011, speedY: 0.014, phase: 2.1, alpha: 0.28, hasRim: false },
  { x: 0.72, y: 0.62, radius: 0.019, swatchIdx: 0, speedX: -0.01, speedY: -0.013, phase: 5.4, alpha: 0.27, hasRim: true },
  { x: 0.48, y: 0.26, radius: 0.038, swatchIdx: 1, speedX: 0.007, speedY: 0.009, phase: 1.2, alpha: 0.13, hasRim: false },
  { x: 0.54, y: 0.71, radius: 0.042, swatchIdx: 2, speedX: -0.006, speedY: -0.008, phase: 3.5, alpha: 0.13, hasRim: false },
];

const MODE_BASE_STOPS: Record<VisualMode, [string, string, string]> = {
  inferno: ['#0E090B', '#180E10', '#20110D'],
  tide: ['#06101B', '#091829', '#0B2235'],
  constellation: ['#070B18', '#0C1226', '#111A36'],
  aurora: ['#061216', '#0A1C24', '#0F2430'],
  storm: ['#0A0D18', '#121526', '#181C30'],
  noir: ['#0C0B0E', '#141214', '#1A181A'],
};

let cachedBgKey = '';
let cachedBaseGrad: CanvasGradient | null = null;
let cachedScrimGrad: CanvasGradient | null = null;
let cachedAcrylicSheenGrad: CanvasGradient | null = null;
let cachedVigGrad: CanvasGradient | null = null;
let cachedGrainPattern: CanvasPattern | null = null;
let cachedGrainCtx: CanvasRenderingContext2D | null = null;
let cachedPalKey = '';
let cachedHazeSprites: HTMLCanvasElement[] = [];
let cachedOrbRimmedSprites: HTMLCanvasElement[] = [];
let cachedOrbSoftSprites: HTMLCanvasElement[] = [];

function ensurePaletteSprites(pal: [number, number, number][]): void {
  const key = pal.map((c) => `${c[0]},${c[1]},${c[2]}`).join('|');
  if (key === cachedPalKey && cachedHazeSprites.length === pal.length) return;
  cachedPalKey = key;

  cachedHazeSprites = pal.map(([cr, cg, cb]) =>
    makeRadialSprite(160, [
      [0, `rgba(${cr}, ${cg}, ${cb}, 1)`],
      [0.48, `rgba(${cr}, ${cg}, ${cb}, 0.36)`],
      [1, `rgba(${cr}, ${cg}, ${cb}, 0)`],
    ])
  );

  cachedOrbSoftSprites = pal.map(([cr, cg, cb]) => {
    const size = 96;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d');
    if (!g) return c;
    const r = size * 0.5;
    const grad = g.createRadialGradient(r * 0.78, r * 0.78, r * 0.08, r, r, r);
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.42)');
    grad.addColorStop(0.32, `rgba(${cr}, ${cg}, ${cb}, 0.92)`);
    grad.addColorStop(0.76, `rgba(${cr}, ${cg}, ${cb}, 0.32)`);
    grad.addColorStop(1, `rgba(${cr}, ${cg}, ${cb}, 0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    return c;
  });

  cachedOrbRimmedSprites = pal.map(([cr, cg, cb], i) => {
    const size = 96;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d');
    if (!g) return c;
    g.drawImage(cachedOrbSoftSprites[i], 0, 0);
    g.strokeStyle = `rgba(${Math.min(255, cr + 55)}, ${Math.min(255, cg + 55)}, ${Math.min(255, cb + 55)}, 0.52)`;
    g.lineWidth = 1.6;
    g.beginPath();
    g.arc(size * 0.5, size * 0.5, size * 0.42, 0, Math.PI * 2);
    g.stroke();
    return c;
  });
}

export function drawBackgroundAtmosphere(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  mode: VisualMode,
  nowSec: number,
  audio: AudioMetrics,
  stars: StarNode[],
  meteors: Meteor[],
  ripples: Ripple[],
  particleDensity: number,
  coverTheme: CoverTheme,
  coverTintStrength: number,
  blurredCover: HTMLCanvasElement | null,
  showAlbumBackdrop: boolean,
  blackAcrylicBase = false
): void {
  const sprites = getSprites();
  const pulse = audio.beat * 0.34 + audio.bass * 0.24;
  const pal = coverTheme.palette.length >= 4 ? coverTheme.palette : [coverTheme.rgb, coverTheme.rgb, coverTheme.rgb, coverTheme.rgb];
  const tint = Math.max(0, Math.min(1, coverTintStrength));

  const bgKey = `${w}x${h}|${mode}|${blackAcrylicBase ? 1 : 0}`;
  if (bgKey !== cachedBgKey || !cachedBaseGrad || !cachedScrimGrad || !cachedAcrylicSheenGrad || !cachedVigGrad) {
    cachedBgKey = bgKey;
    const [topCol, midCol, botCol] = MODE_BASE_STOPS[mode] ?? MODE_BASE_STOPS.constellation;
    const baseGrad = ctx.createLinearGradient(0, 0, w * 0.35, h);
    if (blackAcrylicBase) {
      baseGrad.addColorStop(0, '#000000');
      baseGrad.addColorStop(0.5, '#000000');
      baseGrad.addColorStop(1, '#000000');
    } else {
      baseGrad.addColorStop(0, topCol);
      baseGrad.addColorStop(0.5, midCol);
      baseGrad.addColorStop(1, botCol);
    }
    cachedBaseGrad = baseGrad;

    // Frosted acrylic scrim: keeps deep obsidian-black base while letting blurred poster breathe through
    const scrim = ctx.createRadialGradient(
      w * 0.36,
      h * 0.48,
      Math.min(w, h) * 0.08,
      w * 0.5,
      h * 0.5,
      Math.max(w, h) * 0.92
    );
    if (blackAcrylicBase) {
      scrim.addColorStop(0, 'rgba(0, 0, 0, 0.32)');
      scrim.addColorStop(0.52, 'rgba(0, 0, 0, 0.52)');
      scrim.addColorStop(1, 'rgba(0, 0, 0, 0.78)');
    } else {
      scrim.addColorStop(0, 'rgba(6, 10, 22, 0.26)');
      scrim.addColorStop(0.55, 'rgba(5, 9, 20, 0.42)');
      scrim.addColorStop(1, 'rgba(3, 6, 14, 0.62)');
    }
    cachedScrimGrad = scrim;

    // Soft diagonal frosted acrylic glass reflection sheen
    const sheen = ctx.createLinearGradient(0, 0, w, h);
    if (blackAcrylicBase) {
      sheen.addColorStop(0, 'rgba(255, 255, 255, 0.065)');
      sheen.addColorStop(0.32, 'rgba(255, 255, 255, 0.018)');
      sheen.addColorStop(0.55, 'rgba(255, 255, 255, 0.0)');
      sheen.addColorStop(0.8, 'rgba(255, 255, 255, 0.038)');
      sheen.addColorStop(1, 'rgba(255, 255, 255, 0.01)');
    } else {
      sheen.addColorStop(0, 'rgba(255, 255, 255, 0.055)');
      sheen.addColorStop(0.32, 'rgba(255, 255, 255, 0.014)');
      sheen.addColorStop(0.58, 'rgba(255, 255, 255, 0.0)');
      sheen.addColorStop(0.82, 'rgba(255, 255, 255, 0.035)');
      sheen.addColorStop(1, 'rgba(255, 255, 255, 0.008)');
    }
    cachedAcrylicSheenGrad = sheen;

    // Gentle perimeter vignette keeping corners airy and colored
    const vig = ctx.createRadialGradient(
      w * 0.5,
      h * 0.5,
      Math.min(w, h) * 0.34,
      w * 0.5,
      h * 0.5,
      Math.max(w, h) * 0.88
    );
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, blackAcrylicBase ? 'rgba(0,0,0,0.56)' : 'rgba(2,4,10,0.38)');
    cachedVigGrad = vig;
  }

  // 1. Pure Black Base (Aura / Poster) or Mode-Tinted Velvet Base (Lens / Stars)
  ctx.fillStyle = cachedBaseGrad;
  ctx.fillRect(0, 0, w, h);

  // 2. Visible Blurred + Frosted Acrylic Poster Backdrop on top of Black Base
  if ((showAlbumBackdrop || blackAcrylicBase) && blurredCover) {
    ctx.save();
    const zoom = 1.2 + Math.sin(nowSec * 0.2) * 0.045 + pulse * 0.06;
    const panX = Math.sin(nowSec * 0.13) * w * 0.04;
    const panY = Math.cos(nowSec * 0.15) * h * 0.035;
    const drawSize = Math.max(w, h) * 1.18 * zoom;
    ctx.globalAlpha = blackAcrylicBase
      ? Math.min(0.68, 0.26 + tint * 0.38 + pulse * 0.05)
      : Math.min(0.78, 0.32 + tint * 0.44 + pulse * 0.06);
    ctx.translate(w * 0.5 + panX, h * 0.5 + panY);
    ctx.rotate(Math.sin(nowSec * 0.055) * 0.08);
    ctx.drawImage(blurredCover, -drawSize * 0.5, -drawSize * 0.5, drawSize, drawSize);
    ctx.restore();

    // Frosted acrylic dark scrim + specular glass sheen
    ctx.fillStyle = cachedScrimGrad;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = cachedAcrylicSheenGrad;
    ctx.fillRect(0, 0, w, h);
  }

  // 3. Drifting Light Haze Multi-Color Washes (cached sprites — zero per-frame gradients!)
  if (tint > 0.02) {
    ensurePaletteSprites(pal);
    const maxDim = Math.max(w, h);
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    const hazeNodes: [number, number, number, number, number][] = [
      [0.2 + Math.sin(nowSec * 0.18) * 0.08, 0.22 + Math.cos(nowSec * 0.14) * 0.06, 0.54, 0, 0.22],
      [0.82 + Math.cos(nowSec * 0.16) * 0.07, 0.26 + Math.sin(nowSec * 0.21) * 0.07, 0.5, 1, 0.2],
      [0.28 + Math.cos(nowSec * 0.15) * 0.09, 0.8 + Math.sin(nowSec * 0.17) * 0.06, 0.56, 2, 0.18],
      [0.76 + Math.sin(nowSec * 0.19) * 0.08, 0.74 + Math.cos(nowSec * 0.13) * 0.08, 0.52, 3, 0.17],
    ];
    for (const [nx, ny, rFrac, swIdx, baseA] of hazeNodes) {
      const sp = cachedHazeSprites[swIdx % cachedHazeSprites.length];
      if (!sp) continue;
      const rad = maxDim * (rFrac + pulse * 0.08);
      ctx.globalAlpha = Math.min(
        blackAcrylicBase ? 0.3 : 0.42,
        (baseA + pulse * 0.08) * (0.45 + tint * 0.85) * (blackAcrylicBase ? 0.72 : 1)
      );
      ctx.drawImage(sp, w * nx - rad, h * ny - rad, rad * 2, rad * 2);
    }
    ctx.restore();

    // 3b. Small Floating Colored Acrylic Album Bokeh Orbs (cached sprites — GPU blit!)
    const orbScale = Math.min(1, 0.25 + tint * 0.9) * (blackAcrylicBase ? 0.82 : 1);
    const minDim = Math.min(w, h);
    ctx.save();
    for (let i = 0; i < ACRYLIC_ORBS.length; i++) {
      const orb = ACRYLIC_ORBS[i];
      const spList = orb.hasRim ? cachedOrbRimmedSprites : cachedOrbSoftSprites;
      const sp = spList[orb.swatchIdx % spList.length];
      if (!sp) continue;
      const ox =
        (orb.x + Math.sin(nowSec * (0.14 + orb.speedX * 14) + orb.phase) * 0.045) * w;
      const oy =
        (orb.y + Math.cos(nowSec * (0.12 + Math.abs(orb.speedY) * 14) + orb.phase * 1.3) * 0.04) * h;
      const rad = Math.max(10, orb.radius * minDim) * (0.94 + Math.sin(nowSec * 0.65 + orb.phase) * 0.08 + pulse * 0.14);
      ctx.globalAlpha = orb.alpha * orbScale * (0.78 + 0.22 * Math.sin(nowSec * 0.52 + orb.phase));
      ctx.drawImage(sp, ox - rad, oy - rad, rad * 2, rad * 2);
    }
    ctx.restore();
  }

  // 4. Mode-Specific Realistic Atmospheric Layer (Minimal, Cinematic, Purposeful)
  if (mode === 'inferno') {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    // Restrained deep ember horizon hugging only the lower edge
    const bedGrad = ctx.createLinearGradient(0, h * 0.68, 0, h);
    bedGrad.addColorStop(0, 'rgba(0,0,0,0)');
    bedGrad.addColorStop(0.6, `rgba(154, 52, 18, ${(0.08 + pulse * 0.08).toFixed(3)})`);
    bedGrad.addColorStop(1, `rgba(234, 88, 12, ${(0.2 + pulse * 0.14).toFixed(3)})`);
    ctx.fillStyle = bedGrad;
    ctx.fillRect(0, h * 0.68, w, h * 0.32);

    // Slow drifting distant heat haze plumes
    const plumes = Math.round(4 + particleDensity * 2);
    for (let i = 0; i < plumes; i++) {
      const px = ((i + 0.5) / plumes) * w + Math.sin(nowSec * 0.8 + i * 2.2) * 48;
      const pw = w * (0.38 + (i % 2) * 0.1);
      const ph = h * (0.28 + Math.sin(nowSec * 1.4 + i * 1.7) * 0.07 + pulse * 0.1);
      ctx.globalAlpha = 0.14 + pulse * 0.09;
      ctx.drawImage(
        i % 2 === 0 ? sprites.flameOuter : sprites.softGlowWarm,
        px - pw * 0.5,
        h - ph * 0.82,
        pw,
        ph * 1.15
      );
    }
    ctx.restore();
  } else if (mode === 'tide') {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    // Silky feathered underwater light shafts (zero hard polygon edges!)
    for (let i = 0; i < 5; i++) {
      const sway = Math.sin(nowSec * 0.32 + i * 1.45) * w * 0.05;
      const bx = w * (0.14 + i * 0.18) + sway;
      const beamW = w * (0.22 + (i % 2) * 0.06);
      const beamH = h * (0.86 + (i % 3) * 0.08);
      ctx.save();
      ctx.translate(bx, -h * 0.06);
      ctx.rotate(-0.14 + Math.sin(nowSec * 0.25 + i) * 0.045);
      ctx.globalAlpha = (0.11 + pulse * 0.065) * (i % 2 === 0 ? 1 : 0.72);
      ctx.drawImage(sprites.lightShaft, -beamW * 0.5, 0, beamW, beamH);
      ctx.restore();
    }

    // Subtle deep midnight ocean swells with delicate specular rim
    for (let layer = 0; layer < 3; layer++) {
      const baseY = h * (0.79 + layer * 0.07);
      const amp = (11 + layer * 4) * (0.82 + pulse * 0.45);
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let x = 0; x <= w; x += 32) {
        const y =
          baseY +
          Math.sin(x * (0.0044 + layer * 0.001) + nowSec * (0.75 + layer * 0.18)) * amp +
          Math.cos(x * 0.011 - nowSec * 0.55 + layer) * (amp * 0.32);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fillStyle =
        layer === 0
          ? 'rgba(56, 189, 248, 0.04)'
          : layer === 1
            ? 'rgba(14, 116, 194, 0.07)'
            : 'rgba(4, 24, 54, 0.22)';
      ctx.fill();

      if (layer === 0) {
        ctx.strokeStyle = `rgba(224, 242, 254, ${(0.14 + pulse * 0.1).toFixed(3)})`;
        ctx.lineWidth = 0.9;
        ctx.stroke();
      }
    }
    ctx.restore();
  } else if (mode === 'constellation') {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.18 + pulse * 0.1;
    ctx.drawImage(sprites.softGlowCool, w * 0.06, h * 0.08, w * 0.5, h * 0.56);
    ctx.globalAlpha = 0.14 + pulse * 0.08;
    ctx.drawImage(sprites.softGlowCool, w * 0.48, h * 0.32, w * 0.48, h * 0.52);
    ctx.restore();

    const activeCount = Math.min(stars.length, Math.round(58 + particleDensity * 48));
    const linkDist = Math.min(w, h) * 0.18;
    const pts: { x: number; y: number; size: number; tw: number }[] = [];

    for (let i = 0; i < activeCount; i++) {
      const s = stars[i];
      const sx = ((((s.x + nowSec * s.vx) % 1) + 1) % 1) * w;
      const sy = ((((s.y + nowSec * s.vy) % 1) + 1) % 1) * h;
      const tw = 0.38 + 0.62 * Math.sin(nowSec * s.twinkleSpeed + s.twinklePhase);
      pts.push({ x: sx, y: sy, size: s.size * (0.85 + pulse * 0.35), tw });
    }

    // Ultra-fine constellation threads around the outer sky (leaving center clear)
    ctx.lineWidth = 0.7;
    ctx.strokeStyle = `rgba(226, 232, 240, ${(0.11 + pulse * 0.06).toFixed(3)})`;
    ctx.beginPath();
    const linkMax = Math.min(activeCount, 54);
    const linkDist2 = linkDist * linkDist;
    for (let i = 0; i < linkMax; i++) {
      for (let j = i + 1; j < linkMax; j++) {
        const dx = pts[i].x - pts[j].x;
        const dy = pts[i].y - pts[j].y;
        if (dx * dx + dy * dy < linkDist2) {
          ctx.moveTo(pts[i].x, pts[i].y);
          ctx.lineTo(pts[j].x, pts[j].y);
        }
      }
    }
    ctx.stroke();

    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const a = Math.min(1, p.tw * (0.68 + pulse * 0.32));
      ctx.fillStyle =
        i % 9 === 0
          ? coverTheme.glowRgba(a)
          : `rgba(248, 250, 252, ${a.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }

    // Crisp shooting meteors streaking on downbeats
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const m of meteors) {
      const mt = m.life / m.maxLife;
      const alpha = Math.sin(mt * Math.PI) * 0.85;
      const tailX = m.x - (m.vx / 700) * m.length;
      const tailY = m.y - (m.vy / 700) * m.length;
      const mg = ctx.createLinearGradient(m.x, m.y, tailX, tailY);
      mg.addColorStop(0, `rgba(255, 255, 255, ${alpha.toFixed(3)})`);
      mg.addColorStop(0.35, coverTheme.glowRgba(alpha * 0.45));
      mg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.strokeStyle = mg;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(m.x, m.y);
      ctx.lineTo(tailX, tailY);
      ctx.stroke();
    }
    ctx.restore();
  } else if (mode === 'aurora') {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const colors = [
      'rgba(52, 211, 153, 0.14)',
      coverTheme.glowRgba(0.12),
      'rgba(56, 189, 248, 0.10)',
    ];
    for (let band = 0; band < 3; band++) {
      const baseY = h * (0.28 + band * 0.14);
      const grad = ctx.createLinearGradient(0, baseY - 80, 0, baseY + 180);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(0.45, colors[band]);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(0, baseY + 180);
      for (let x = 0; x <= w; x += 40) {
        const y =
          baseY +
          Math.sin(x * 0.0036 + nowSec * (0.42 + band * 0.14) + band * 1.9) * (58 + pulse * 36) +
          Math.cos(x * 0.008 - nowSec * 0.28) * 24;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, baseY + 180);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  } else if (mode === 'storm') {
    // Clean sheet-light sky swell on heavy beats — no orange circle center blob
    if (audio.beat > 0.25) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const flash = ctx.createLinearGradient(0, 0, w, h * 0.7);
      flash.addColorStop(0, `rgba(186, 230, 253, ${((audio.beat - 0.25) * 0.12).toFixed(3)})`);
      flash.addColorStop(0.55, coverTheme.glowRgba((audio.beat - 0.25) * 0.09));
      flash.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = flash;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }
  } else {
    // Noir: minimal soft volumetric cinema beam
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.translate(w * 0.3, -h * 0.1);
    ctx.rotate(0.28);
    ctx.globalAlpha = 0.09 + pulse * 0.04;
    ctx.drawImage(sprites.lightShaft, -w * 0.22, 0, w * 0.44, h * 1.4);
    ctx.restore();
  }

  // 5. User-triggered click ripple ONLY (never auto-spawned on beats!)
  for (let i = 0; i < ripples.length; i++) {
    const r = ripples[i];
    const t = r.life / r.maxLife;
    const alpha = Math.max(0, (1 - t) * (1 - t)) * 0.22;
    ctx.save();
    ctx.strokeStyle = r.color;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = r.lineWidth * (1 - t * 0.65);
    ctx.beginPath();
    if (mode === 'tide') {
      ctx.ellipse(r.x, r.y, r.radius, r.radius * 0.45, 0, 0, Math.PI * 2);
    } else {
      ctx.arc(r.x, r.y, r.radius, 0, Math.PI * 2);
    }
    ctx.stroke();
    ctx.restore();
  }

  // 6. Subtle Cinema Vignette (cached)
  ctx.fillStyle = cachedVigGrad;
  ctx.fillRect(0, 0, w, h);
}

export function drawFilmGrain(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  nowSec: number
): void {
  if (!cachedGrainPattern || cachedGrainCtx !== ctx) {
    const sprites = getSprites();
    cachedGrainPattern = ctx.createPattern(sprites.grainPattern, 'repeat');
    cachedGrainCtx = ctx;
  }
  if (!cachedGrainPattern) return;
  ctx.save();
  ctx.globalAlpha = 0.2;
  const ox = Math.floor((nowSec * 52) % 128);
  const oy = Math.floor((nowSec * 38) % 128);
  ctx.translate(-ox, -oy);
  ctx.fillStyle = cachedGrainPattern;
  ctx.fillRect(ox, oy, w + 128, h + 128);
  ctx.restore();
}

export function updateAndDrawParticles(
  ctx: CanvasRenderingContext2D,
  particles: Particle[],
  w: number,
  h: number,
  mode: VisualMode,
  dt: number,
  nowSec: number,
  audio: AudioMetrics,
  coverTheme: CoverTheme
): void {
  const sprites = getSprites();
  const wind = Math.sin(nowSec * 0.9) * 22;
  const beatSurge = 1 + audio.beat * 0.72;

  let curBlend: GlobalCompositeOperation = 'source-over';
  ctx.save();
  ctx.lineCap = 'round';

  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life += dt;
    if (p.life >= p.maxLife || p.y < -80 || p.y > h + 80 || p.x < -80 || p.x > w + 80) {
      // O(1) swap-and-pop removal
      particles[i] = particles[particles.length - 1];
      particles.pop();
      continue;
    }

    const t = p.life / p.maxLife;
    const fade = t < 0.18 ? t / 0.18 : 1 - (t - 0.18) / 0.82;

    if (p.kind === 'flame') {
      p.vx += Math.sin(nowSec * 10 + p.seed + p.y * 0.04) * 115 * dt;
      p.vy -= (88 + audio.beat * 60) * dt;
    } else if (p.kind === 'ember') {
      p.vx += (Math.sin(nowSec * 4.5 + p.seed) * 95 + wind * 0.55) * dt;
      p.vy -= (46 + audio.beat * 55) * dt;
    } else if (p.kind === 'smoke') {
      p.vx += wind * 0.45 * dt;
      p.size += 18 * dt;
    } else if (p.kind === 'droplet') {
      p.vy += 280 * dt;
    } else if (p.kind === 'bubble') {
      p.vx += Math.sin(nowSec * 3.1 + p.seed) * 26 * dt;
      p.vy -= 14 * dt;
    } else if (p.kind === 'spark') {
      const drag = Math.pow(0.28, dt);
      p.vx *= drag;
      p.vy = p.vy * Math.pow(0.32, dt) + 42 * dt;
    } else {
      p.vx += wind * 0.22 * dt;
    }

    p.x += p.vx * dt;
    p.y += p.vy * dt;

    const wantBlend: GlobalCompositeOperation =
      p.kind === 'smoke' || p.kind === 'bubble' ? 'source-over' : 'lighter';
    if (wantBlend !== curBlend) {
      curBlend = wantBlend;
      ctx.globalCompositeOperation = wantBlend;
    }
    ctx.globalAlpha = fade * p.alpha;

    if (p.kind === 'smoke') {
      const d = p.size * 2;
      ctx.drawImage(sprites.smoke, p.x - p.size, p.y - p.size, d, d);
    } else if (p.kind === 'flame') {
      const r = p.size * (1 - t * 0.46) * (0.9 + audio.beat * 0.2);
      ctx.drawImage(sprites.flameCore, p.x - r, p.y - r * 1.4, r * 2, r * 2.75);
    } else if (p.kind === 'ember' || p.kind === 'spark') {
      ctx.strokeStyle = `hsla(${p.hue}, 100%, ${t < 0.28 ? 88 : 62}%, 0.92)`;
      ctx.lineWidth = Math.max(0.8, p.size * 0.78);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - p.vx * 0.026 * beatSurge, p.y - p.vy * 0.026 * beatSurge);
      ctx.stroke();
    } else if (p.kind === 'bubble') {
      ctx.strokeStyle = 'rgba(224, 242, 254, 0.72)';
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.stroke();
    } else if (p.kind === 'droplet') {
      const d = p.size * 2.8;
      ctx.drawImage(sprites.dustCyan, p.x - d * 0.5, p.y - d * 0.5, d, d);
    } else if (p.kind === 'starburst') {
      const s = p.size * (1.2 + audio.beat * 0.35);
      const glowD = s * 3.2;
      ctx.drawImage(sprites.dustWhite, p.x - glowD * 0.5, p.y - glowD * 0.5, glowD, glowD);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - s * 1.9);
      ctx.lineTo(p.x + s * 0.22, p.y - s * 0.22);
      ctx.lineTo(p.x + s * 1.9, p.y);
      ctx.lineTo(p.x + s * 0.22, p.y + s * 0.22);
      ctx.lineTo(p.x, p.y + s * 1.9);
      ctx.lineTo(p.x - s * 0.22, p.y + s * 0.22);
      ctx.lineTo(p.x - s * 1.9, p.y);
      ctx.lineTo(p.x - s * 0.22, p.y - s * 0.22);
      ctx.closePath();
      ctx.fill();
    } else {
      const sp =
        mode === 'tide'
          ? sprites.dustCyan
          : mode === 'aurora'
            ? sprites.dustEmerald
            : sprites.dustWhite;
      const d = p.size * 3.2;
      ctx.drawImage(sp, p.x - d * 0.5, p.y - d * 0.5, d, d);
    }
  }
  ctx.restore();

  // Sparse ambient rising motes / cinders anchored to the bottom horizon
  const ambientTarget = mode === 'inferno' ? 32 : 22;
  if (particles.length < ambientTarget && Math.random() < 0.38) {
    particles.push({
      x: Math.random() * w,
      y: mode === 'noir' ? Math.random() * h : h + 10,
      vx: (Math.random() - 0.5) * 16,
      vy: mode === 'noir' ? -6 - Math.random() * 12 : -22 - Math.random() * 48,
      size: mode === 'tide' ? 1.5 + Math.random() * 3.2 : 1.0 + Math.random() * 1.9,
      life: 0,
      maxLife: 4.5 + Math.random() * 4,
      kind: mode === 'inferno' ? 'ember' : mode === 'tide' ? 'bubble' : 'dust',
      hue: mode === 'inferno' ? 26 + Math.random() * 18 : coverTheme.hue,
      alpha: 0.44,
      seed: Math.random() * 100,
    });
  }
}

/**
 * Minimal luminous audio filament wave — music-synced with smooth quadratic peaks,
 * subtle stereo mirror shimmer, and zero idle jitter when paused.
 */
let cachedWaveKey = '';
let cachedWaveGrad: CanvasGradient | null = null;
const waveYs = new Float32Array(24);

export function drawHorizonWave(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  audio: AudioMetrics,
  coverTheme: CoverTheme
): void {
  const bars = audio.spectrum;
  const n = Math.min(24, bars.length);
  if (n < 2) return;

  const span = Math.min(w * 0.44, 440);
  const startX = (w - span) * 0.5;
  const baseY = h - 102;
  const stepX = span / (n - 1);
  const maxAmp = 24 + audio.beat * 8;

  const waveKey = `${w}x${h}|${coverTheme.hex}`;
  if (waveKey !== cachedWaveKey || !cachedWaveGrad) {
    cachedWaveKey = waveKey;
    const grad = ctx.createLinearGradient(startX, baseY, startX + span, baseY);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.22, coverTheme.glowRgba(0.46));
    grad.addColorStop(0.5, 'rgba(248, 250, 252, 0.85)');
    grad.addColorStop(0.78, coverTheme.glowRgba(0.46));
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    cachedWaveGrad = grad;
  }

  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const envelope = Math.sin(t * Math.PI);
    waveYs[i] = bars[i] * maxAmp * (0.2 + 0.8 * envelope);
  }

  const traceSmooth = (sign: number) => {
    ctx.beginPath();
    ctx.moveTo(startX, baseY - waveYs[0] * sign);
    for (let i = 1; i < n - 1; i++) {
      const x = startX + i * stepX;
      const y = baseY - waveYs[i] * sign;
      const nx = x + stepX;
      const ny = baseY - waveYs[i + 1] * sign;
      ctx.quadraticCurveTo(x, y, (x + nx) * 0.5, (y + ny) * 0.5);
    }
    ctx.lineTo(startX + span, baseY - waveYs[n - 1] * sign);
  };

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Soft wide luminous glow filament (upper wave)
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = 0.24 + audio.energy * 0.22;
  ctx.strokeStyle = cachedWaveGrad;
  ctx.lineWidth = 5;
  traceSmooth(1);
  ctx.stroke();

  // Whisper-soft mirrored stereo lower filament
  ctx.globalAlpha = 0.22 + audio.energy * 0.14;
  ctx.lineWidth = 1.1;
  traceSmooth(-0.42);
  ctx.stroke();

  // Razor-sharp main luminous filament
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 0.86;
  ctx.lineWidth = 1.5;
  traceSmooth(1);
  ctx.stroke();

  ctx.restore();
}
