import type {
  FontStyle,
  LyricLine,
  LyricWord,
  SongTrack,
  VisualMode,
  VisualSettings,
} from '../types/lyrics';
import { findActiveLineState } from '../utils/lyricAnalyzer';
import { deriveThemeFromTitle, type CoverTheme } from '../utils/coverPalette';
import { formatTimeMs } from '../utils/lyricsParser';
import {
  assignWordRoles,
  computeConstellationEdges,
  computeConstellationPath,
  computeLensFlowSlot,
  computeSquareWordLayout,
  computeWordLensFocus,
  groupWordsIntoLensRows,
  matchWordGlyph,
  selectLensWindowRows,
  type ConstellationEdge,
  type ConstellationWordNode,
  type LensFocusState,
  type PosterWordBox,
  type WordGlyphKind,
} from '../utils/posterLayout';
import {
  computeConstellationEnvelope,
  computeLineState,
  computeStarReveal,
  computeSyllableState,
  computeWordState,
  easeInOutCubic,
  getSyncDisplayMode,
  type SyncDisplayMode,
} from '../utils/syncDisplay';
import type { AudioMetrics, BeatEngine } from '../audio/beatEngine';
import type { Meteor, Particle, Ripple, StarNode } from './particleTypes';
import {
  buildBlurredCoverBuffer,
  drawBackgroundAtmosphere,
  drawFilmGrain,
  drawHorizonWave,
  getSprites,
  spawnFrontierParticles,
  updateAndDrawParticles,
} from './wipeEffects';

function getFontFamily(style: FontStyle): string {
  switch (style) {
    case 'jakarta':
      return '"Plus Jakarta Sans", system-ui, sans-serif';
    case 'bricolage':
      return '"Bricolage Grotesque", system-ui, sans-serif';
    case 'instrument':
      return '"Instrument Serif", Georgia, serif';
    default:
      return '"Inter Tight", system-ui, sans-serif';
  }
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

/**
 * Separates the exact active word currently being sung ([startMs, endMs))
 * from the rack-focus fallback index held across micro-gaps between words.
 */
function resolveWordTimingIndices(
  words: { startMs: number; endMs: number }[],
  adjustedMs: number
): { exactActiveIdx: number; focusIdx: number } {
  if (words.length === 0) return { exactActiveIdx: -1, focusIdx: 0 };
  const exactActiveIdx = words.findIndex(
    (wd) => adjustedMs >= wd.startMs && adjustedMs < wd.endMs
  );
  if (exactActiveIdx >= 0) {
    return { exactActiveIdx, focusIdx: exactActiveIdx };
  }
  const pastCount = words.filter((wd) => adjustedMs >= wd.endMs).length;
  const focusIdx = Math.max(0, Math.min(words.length - 1, pastCount - 1));
  return { exactActiveIdx: -1, focusIdx };
}

/**
 * Minimalist solid vector glyph drawn right next to recognized hero words in Lens mode
 * (matching the solid clock badge beside "time" in the 09/12 Lens reference).
 */
function drawWordGlyph(
  ctx: CanvasRenderingContext2D,
  kind: WordGlyphKind,
  cx: number,
  cy: number,
  radius: number,
  accentColor: string,
  cutoutColor: string
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = accentColor;

  if (kind === 'clock') {
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = cutoutColor;
    ctx.lineWidth = Math.max(2.2, radius * 0.16);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(0, -radius * 0.56);
    ctx.lineTo(0, 0.04 * radius);
    ctx.lineTo(radius * 0.42, 0.04 * radius);
    ctx.stroke();
  } else if (kind === 'heart') {
    const r = radius * 0.95;
    ctx.beginPath();
    ctx.moveTo(0, r * 0.85);
    ctx.bezierCurveTo(-r * 1.15, r * 0.15, -r * 1.1, -r * 0.85, 0, -r * 0.3);
    ctx.bezierCurveTo(r * 1.1, -r * 0.85, r * 1.15, r * 0.15, 0, r * 0.85);
    ctx.closePath();
    ctx.fill();
  } else if (kind === 'flame') {
    const r = radius;
    ctx.beginPath();
    ctx.moveTo(0, -r * 1.05);
    ctx.bezierCurveTo(r * 0.72, -r * 0.35, r * 0.95, r * 0.25, r * 0.5, r * 0.78);
    ctx.bezierCurveTo(r * 0.25, r * 1.02, -r * 0.25, r * 1.02, -r * 0.5, r * 0.78);
    ctx.bezierCurveTo(-r * 0.95, r * 0.25, -r * 0.72, -r * 0.35, 0, -r * 1.05);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = cutoutColor;
    ctx.beginPath();
    ctx.moveTo(0, -r * 0.12);
    ctx.bezierCurveTo(r * 0.3, r * 0.18, r * 0.32, r * 0.55, 0, r * 0.72);
    ctx.bezierCurveTo(-r * 0.32, r * 0.55, -r * 0.3, r * 0.18, 0, -r * 0.12);
    ctx.closePath();
    ctx.fill();
  } else if (kind === 'star') {
    const r = radius * 1.08;
    const inner = r * 0.32;
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4 - Math.PI / 2;
      const rad = i % 2 === 0 ? r : inner;
      const px = Math.cos(a) * rad;
      const py = Math.sin(a) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  } else if (kind === 'note') {
    const r = radius;
    ctx.beginPath();
    ctx.ellipse(-r * 0.22, r * 0.45, r * 0.42, r * 0.3, -0.32, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(r * 0.08, -r * 0.82, r * 0.22, r * 1.25);
    ctx.beginPath();
    ctx.moveTo(r * 0.14, -r * 0.82);
    ctx.quadraticCurveTo(r * 0.88, -r * 0.62, r * 0.76, -r * 0.05);
    ctx.quadraticCurveTo(r * 0.54, -r * 0.35, r * 0.14, -r * 0.42);
    ctx.closePath();
    ctx.fill();
  } else if (kind === 'drop') {
    const r = radius;
    ctx.beginPath();
    ctx.moveTo(0, -r * 1.02);
    ctx.bezierCurveTo(r * 0.85, -r * 0.1, r * 0.9, r * 0.92, 0, r * 0.92);
    ctx.bezierCurveTo(-r * 0.9, r * 0.92, -r * 0.85, -r * 0.1, 0, -r * 1.02);
    ctx.closePath();
    ctx.fill();
  } else if (kind === 'moon') {
    ctx.beginPath();
    ctx.arc(0, 0, radius * 0.95, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = cutoutColor;
    ctx.beginPath();
    ctx.arc(radius * 0.38, -radius * 0.2, radius * 0.78, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === 'sun') {
    ctx.beginPath();
    ctx.arc(0, 0, radius * 0.52, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = Math.max(2, radius * 0.16);
    ctx.lineCap = 'round';
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * radius * 0.74, Math.sin(a) * radius * 0.74);
      ctx.lineTo(Math.cos(a) * radius * 1.04, Math.sin(a) * radius * 1.04);
      ctx.stroke();
    }
  } else if (kind === 'bulb') {
    // Minimalist lightbulb silhouette matching Image 1 beside "lights"
    const r = radius * 0.72;
    ctx.beginPath();
    ctx.arc(0, -r * 0.34, r * 0.76, Math.PI * 0.78, Math.PI * 0.22, false);
    ctx.quadraticCurveTo(r * 0.42, r * 0.38, r * 0.34, r * 0.56);
    ctx.lineTo(-r * 0.34, r * 0.56);
    ctx.quadraticCurveTo(-r * 0.42, r * 0.38, -r * 0.58, r * 0.14);
    ctx.closePath();
    ctx.fill();
    drawRoundedRect(ctx, -r * 0.28, r * 0.68, r * 0.56, r * 0.24, r * 0.1);
    ctx.fill();
    drawRoundedRect(ctx, -r * 0.18, r * 0.98, r * 0.36, r * 0.18, r * 0.09);
    ctx.fill();
  } else if (kind === 'arrowDown' || kind === 'arrowUp') {
    // Crisp minimalist directional arrow matching Image 1 beside "down" and "low"
    const dir = kind === 'arrowDown' ? 1 : -1;
    const h = radius * 0.96;
    const w = radius * 0.68;
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = Math.max(2.4, radius * 0.2);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(0, -h * dir);
    ctx.lineTo(0, h * dir * 0.92);
    ctx.moveTo(-w, h * dir * 0.18);
    ctx.lineTo(0, h * dir * 0.96);
    ctx.lineTo(w, h * dir * 0.18);
    ctx.stroke();
  }

  ctx.restore();
}

function drawStarFlare(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: string,
  active: boolean,
  nowSec = 0,
  beat = 0
): void {
  ctx.save();
  ctx.translate(x, y);
  const punch = active ? 1 + beat * 0.12 + Math.sin(nowSec * 3.8) * 0.03 : 1;
  ctx.scale(punch, punch);

  // Subtle controlled astronomical halo (keeps the vector reticle crisp like Image 2)
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const haloR = radius * (active ? 2.4 : 1.7);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, haloR);
  g.addColorStop(0, '#FFFFFF');
  g.addColorStop(0.26, active ? color : color);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.globalAlpha = active ? 0.56 : 0.42;
  ctx.beginPath();
  ctx.arc(0, 0, haloR, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Sharp hairline targeting crosshair circle + full orthogonal ticks on active star (Image 2 style)
  if (active) {
    const rr = Math.max(26, radius * 2.55);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.72;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(0, 0, rr, 0, Math.PI * 2);
    ctx.stroke();

    // Clean full horizontal & vertical crosshair filaments intersecting the star core
    ctx.globalAlpha = 0.52;
    ctx.lineWidth = 1.05;
    ctx.beginPath();
    ctx.moveTo(-rr, 0);
    ctx.lineTo(rr, 0);
    ctx.moveTo(0, -rr);
    ctx.lineTo(0, rr);
    ctx.stroke();
    ctx.restore();
  }

  // Razor-sharp 4-point astronomical glint
  const r = radius * (active ? 1.55 : 1.02);
  const inner = r * 0.14;
  ctx.fillStyle = active ? '#FFFFFF' : color;
  ctx.globalAlpha = 1;
  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.lineTo(inner, -inner);
  ctx.lineTo(r, 0);
  ctx.lineTo(inner, inner);
  ctx.lineTo(0, r);
  ctx.lineTo(-inner, inner);
  ctx.lineTo(-r, 0);
  ctx.lineTo(-inner, -inner);
  ctx.closePath();
  ctx.fill();

  // Tiny incandescent white core dot
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(0, 0, Math.max(1.2, r * 0.16), 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

export class LyricWallpaperEngine {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private particles: Particle[] = [];
  private ripples: Ripple[] = [];
  private stars: StarNode[] = [];
  private meteors: Meteor[] = [];
  private lastLineIndex = -2;
  private width = 1280;
  private height = 720;
  private dpr = 1;
  private lastSpawnAt = 0;
  private reducedMotion = false;
  private lastMode: VisualMode = 'inferno';
  private auraScrollY = 0;
  private supportsFilter = false;

  private coverImage: HTMLImageElement | null = null;
  private coverTheme: CoverTheme = deriveThemeFromTitle('', '', 'inferno');
  private blurredCover: HTMLCanvasElement | null = null;
  private lastCoverKey = '';

  // Smooth optical focus center for vignette & subtle halation bloom (no tracking box)
  private focusX = 640;
  private focusY = 360;
  private focusInitialized = false;

  // Performance caches: eliminate per-frame full-canvas ctx.filter blurs & repeated measureText
  private cachedLensVeilKey = '';
  private cachedTopVeil: CanvasGradient | null = null;
  private cachedBotVeil: CanvasGradient | null = null;

  private cachedSquareKey = '';
  private cachedSquareLayout: ReturnType<typeof computeSquareWordLayout> | null = null;

  private cachedConstellationKey = '';
  private cachedConstellationNodes: ConstellationWordNode[] = [];
  private cachedConstellationEdges: ConstellationEdge[] = [];

  // Smooth vertical Lens flow state (mix of 1-word and 2-word rows, max 6 words visible at once)
  private lensScrollFloat = 0;
  private lensScrollTrackId = '';
  private cachedLensStreamKey = '';
  private cachedLensRows: {
    rowIndex: number;
    words: {
      globalIndex: number;
      lineIndex: number;
      line: LyricLine;
      wordIndex: number;
      word: LyricWord;
      role: 'normal' | 'hero' | 'boxed';
      glyph: WordGlyphKind | null;
    }[];
  }[] = [];

  private lensWordSpriteCache = new Map<
    string,
    { canvas: HTMLCanvasElement; drawX: number; drawY: number; drawW: number; drawH: number }
  >();
  private lensFlowSpriteCache = new Map<
    string,
    { canvas: HTMLCanvasElement; anchorX: number; anchorY: number; drawW: number; drawH: number }
  >();
  private activeWordScratch: HTMLCanvasElement | null = null;
  private auraLineSpriteCache = new Map<
    string,
    { canvas: HTMLCanvasElement; padX: number; padY: number; drawW: number; drawH: number }
  >();
  private auraActiveCache = new Map<
    string,
    {
      renderFont: number;
      spaceW: number;
      rawLineW: number;
      fitScale: number;
      words: { width: number; syllWidths: number[] }[];
    }
  >();

  // Constellation cross-fade & supernova impact state
  private constellationLineKey = '';
  private constellationEnteredAt = 0;
  private constellationLastWordIdx = -1;
  private constellationLastSyllKey = '';
  private lastRenderedLine: LyricLine | null = null;
  private lastRenderedTrackId = '';
  private constellationPulses: {
    x: number;
    y: number;
    radius: number;
    maxRadius: number;
    life: number;
    maxLife: number;
    color: string;
    lineWidth: number;
  }[] = [];
  private outgoingConstellation: {
    line: LyricLine;
    nodes: ConstellationWordNode[];
    edges: ConstellationEdge[];
    exitedAt: number;
    color: string;
    lastWordIdx: number;
    syncMode: SyncDisplayMode;
  } | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Could not acquire 2D canvas context');
    }
    this.ctx = context;
    this.supportsFilter = 'filter' in context;
    this.reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    this.seedStars();
    this.resize();
  }

  private seedStars(): void {
    this.stars = [];
    for (let i = 0; i < 150; i++) {
      this.stars.push({
        x: Math.random(),
        y: Math.random(),
        depth: 0.25 + Math.random() * 0.75,
        size: 0.55 + Math.random() * 1.65,
        twinklePhase: Math.random() * Math.PI * 2,
        twinkleSpeed: 0.85 + Math.random() * 2.1,
        vx: (Math.random() - 0.5) * 0.003,
        vy: -0.0007 - Math.random() * 0.0022,
      });
    }
  }

  public setCoverVisuals(
    image: HTMLImageElement | null,
    theme: CoverTheme,
    blurStrength = 42
  ): void {
    this.coverImage = image;
    this.coverTheme = theme;
    this.blurredCover = buildBlurredCoverBuffer(image, theme, blurStrength);
    const p0 = theme.palette[0]?.join(',') ?? '';
    const p1 = theme.palette[1]?.join(',') ?? '';
    this.lastCoverKey = `${theme.hex}|${p0}|${p1}|${blurStrength}|${image?.src ?? 'synth'}`;
  }

  /**
   * Renders a minimal frosted translucent acrylic pill containing the rounded album
   * art thumbnail (or luminous palette vinyl fallback), bold song title, and artist name.
   */
  private drawAcrylicTrackBadge(
    ctx: CanvasRenderingContext2D,
    track: SongTrack,
    anchorX: number,
    anchorY: number,
    maxWidth: number,
    family: string,
    align: 'center' | 'left' = 'center',
    compact = false
  ): void {
    const thumbSize = compact ? 38 : 44;
    const padX = compact ? 10 : 12;
    const padY = compact ? 8 : 9;
    const gap = compact ? 11 : 13;
    const titleSize = compact ? 13 : 14.5;
    const artistSize = compact ? 11 : 12;
    const rightPad = compact ? 14 : 18;
    const safeMaxW = Math.max(160, maxWidth);
    const maxTextW = Math.max(60, safeMaxW - padX - thumbSize - gap - rightPad);

    ctx.save();
    ctx.font = `700 ${titleSize}px ${family}`;
    const rawTitleW = ctx.measureText(track.title).width;
    ctx.font = `500 ${artistSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
    const rawArtistW = ctx.measureText(track.artist).width;

    const textW = Math.min(maxTextW, Math.max(rawTitleW, rawArtistW));
    const cardW = padX + thumbSize + gap + textW + rightPad;
    const cardH = thumbSize + padY * 2;
    const cardX = align === 'center' ? anchorX - cardW * 0.5 : anchorX;
    const cardY = anchorY;
    const cardR = Math.min(18, cardH * 0.3);

    const [pr, pg, pb] = this.coverTheme.palette[0] ?? this.coverTheme.rgb;
    const [sr, sg, sb] = this.coverTheme.palette[1] ?? this.coverTheme.rgb;

    // Soft ambient shadow tinted with album color
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.42)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 8;
    drawRoundedRect(ctx, cardX, cardY, cardW, cardH, cardR);
    ctx.fillStyle = `rgba(${Math.round(12 + pr * 0.14)}, ${Math.round(16 + pg * 0.14)}, ${Math.round(30 + pb * 0.16)}, 0.58)`;
    ctx.fill();
    ctx.restore();

    // Frosted acrylic internal tint wash
    ctx.save();
    drawRoundedRect(ctx, cardX, cardY, cardW, cardH, cardR);
    ctx.clip();
    const innerWash = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH);
    innerWash.addColorStop(0, `rgba(${pr}, ${pg}, ${pb}, 0.22)`);
    innerWash.addColorStop(0.55, 'rgba(255, 255, 255, 0.08)');
    innerWash.addColorStop(1, `rgba(${sr}, ${sg}, ${sb}, 0.18)`);
    ctx.fillStyle = innerWash;
    ctx.fillRect(cardX, cardY, cardW, cardH);

    // Subtle specular top glass highlight
    const spec = ctx.createLinearGradient(cardX, cardY, cardX, cardY + cardH * 0.55);
    spec.addColorStop(0, 'rgba(255, 255, 255, 0.16)');
    spec.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = spec;
    ctx.fillRect(cardX, cardY, cardW, cardH * 0.55);
    ctx.restore();

    // Crisp hairline acrylic glass rim
    drawRoundedRect(ctx, cardX, cardY, cardW, cardH, cardR);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Rounded square album art thumbnail
    const tx = cardX + padX;
    const ty = cardY + padY;
    const tr = Math.max(8, thumbSize * 0.22);
    ctx.save();
    drawRoundedRect(ctx, tx, ty, thumbSize, thumbSize, tr);
    ctx.clip();
    if (this.coverImage) {
      ctx.drawImage(this.coverImage, tx, ty, thumbSize, thumbSize);
    } else if (this.blurredCover) {
      ctx.drawImage(this.blurredCover, tx, ty, thumbSize, thumbSize);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(tx + thumbSize * 0.5, ty + thumbSize * 0.5, thumbSize * 0.28, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.beginPath();
      ctx.arc(tx + thumbSize * 0.5, ty + thumbSize * 0.5, 2.2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      const fg = ctx.createLinearGradient(tx, ty, tx + thumbSize, ty + thumbSize);
      fg.addColorStop(0, `rgb(${pr}, ${pg}, ${pb})`);
      fg.addColorStop(1, `rgb(${sr}, ${sg}, ${sb})`);
      ctx.fillStyle = fg;
      ctx.fillRect(tx, ty, thumbSize, thumbSize);
    }
    ctx.restore();

    drawRoundedRect(ctx, tx, ty, thumbSize, thumbSize, tr);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 0.85;
    ctx.stroke();

    // Song title + Artist text
    const textX = tx + thumbSize + gap;
    const centerY = cardY + cardH * 0.5;
    ctx.textAlign = 'left';
    ctx.font = `700 ${titleSize}px ${family}`;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(track.title, textX, centerY - (compact ? 2.5 : 3), maxTextW);

    ctx.font = `500 ${artistSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
    ctx.fillStyle = 'rgba(226, 232, 240, 0.78)';
    ctx.fillText(track.artist, textX, centerY + (compact ? 12 : 13.5), maxTextW);

    ctx.restore();
  }

  public resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(320, Math.round(rect.width || window.innerWidth));
    const h = Math.max(240, Math.round(rect.height || window.innerHeight));
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    if (w !== this.width || h !== this.height || dpr !== this.dpr) {
      this.width = w;
      this.height = h;
      this.dpr = dpr;
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
  }

  public triggerBurst(accentColor?: string): void {
    this.ripples.push({
      x: this.width * 0.5,
      y: this.height * 0.5,
      radius: 24,
      maxRadius: Math.min(this.width, this.height) * 0.34,
      life: 0,
      maxLife: 0.85,
      color: accentColor ?? this.coverTheme.softHex,
      lineWidth: 1.3,
    });
  }

  private setFont(
    ctx: CanvasRenderingContext2D,
    family: string,
    fontSize: number,
    weight: number,
    italic: boolean,
    letterSpacing: number
  ): void {
    ctx.font = `${italic ? 'italic ' : ''}${weight} ${fontSize}px ${family}`;
    if ('letterSpacing' in ctx) {
      (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${letterSpacing}px`;
    }
  }

  private clearLetterSpacing(ctx: CanvasRenderingContext2D): void {
    if ('letterSpacing' in ctx) {
      (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '0px';
    }
  }

  private drawWipedWordContent(
    ctx: CanvasRenderingContext2D,
    mode: VisualMode,
    box: PosterWordBox,
    line: LyricLine,
    syncMode: SyncDisplayMode,
    family: string,
    adjustedMs: number,
    nowSec: number,
    beat: number,
    wipeIntensity: number,
    isIntro: boolean,
    isLensMode: boolean,
    focusState: LensFocusState | null
  ): { frontierX: number; frontierY: number; active: boolean } {
    let frontierX = box.x;
    let frontierY = box.y;
    let active = false;

    const wordState = computeWordState(box.word, adjustedMs);
    const lineState = computeLineState(line, adjustedMs);

    const isWordActive = syncMode === 'line' ? !isIntro && lineState.state === 'active' : wordState.state === 'active';
    const isWordSung = syncMode === 'line' ? !isIntro && lineState.state === 'past' : wordState.state === 'past';
    const wordProgress = syncMode === 'line' ? lineState.progress : wordState.progress;

    // Lens mode stays completely still between word changes; only rack-focus shifts on the next word.
    const wobble = isLensMode || this.reducedMotion ? 0 : Math.sin(nowSec * 1.15 + box.wordIndex * 1.65) * 0.006;
    const floatY = isLensMode || this.reducedMotion ? 0 : Math.cos(nowSec * 1.35 + box.wordIndex * 2.05) * 1.6 * box.depth;
    const lensLiftScale = isLensMode && focusState ? (focusState.state === 'active' ? 1.03 : 1.0) : 1.0;
    const pop = isLensMode
      ? 1
      : isWordActive
        ? 1 + (syncMode === 'line' ? beat * 0.025 : Math.sin(wordProgress * Math.PI) * 0.048)
        : 1;
    const totalScale = pop * lensLiftScale;

    ctx.save();
    ctx.translate(box.centerX, box.centerY + floatY);
    ctx.rotate(box.rotationRad + wobble);
    ctx.scale(box.scaleX * totalScale, totalScale);
    ctx.translate(-box.centerX, -box.centerY);

    this.setFont(ctx, family, box.fontSize, box.fontWeight, box.italic, box.letterSpacing);
    ctx.textAlign = 'left';

    // Subtle chromatic aberration fringe ONLY on strongly blurred upcoming words in Lens mode
    if (isLensMode && !isIntro && syncMode !== 'line' && focusState?.state === 'upcoming' && focusState.blurPx >= 2.0) {
      const caOffset = Math.min(2.2, focusState.blurPx * 0.28);
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.globalAlpha = 0.22;
      ctx.fillStyle = '#38bdf8';
      ctx.fillText(box.text, box.x - caOffset, box.y);
      ctx.fillStyle = this.coverTheme.softHex;
      ctx.fillText(box.text, box.x + caOffset, box.y);
      ctx.restore();
    }

    const [cr, cg, cb] = this.coverTheme.rgb;
    // Vivid electric accent tuned for Lens (looks like glowing sky-blue on dark midnight themes & adapts to cover art)
    const lr = Math.round(cr * 0.68 + 132 * 0.32);
    const lg = Math.round(cg * 0.68 + 186 * 0.32);
    const lb = Math.round(cb * 0.68 + 255 * 0.32);
    const lensAccentHex = `rgb(${lr}, ${lg}, ${lb})`;

    // Signature Lens solid tilted accent badge word (exact "Stay" sticker block from 09/12 Lens reference)
    if (isLensMode && box.role === 'boxed') {
      const padX = box.fontSize * 0.16;
      const padTop = box.fontSize * 0.08;
      const padBot = box.fontSize * 0.14;
      const bx = box.x - padX;
      const by = box.y - box.fontSize * 0.84 - padTop;
      const bw = box.width + padX * 2;
      const bh = box.fontSize * 0.94 + padTop + padBot;

      ctx.save();
      if (!isIntro && (isWordActive || focusState?.state === 'active')) {
        ctx.shadowColor = `rgba(${lr}, ${lg}, ${lb}, 0.58)`;
        ctx.shadowBlur = 24;
      }
      ctx.fillStyle =
        !isIntro && (isWordActive || isWordSung)
          ? lensAccentHex
          : `rgba(${lr}, ${lg}, ${lb}, ${isIntro ? 0.92 : 0.72})`;
      drawRoundedRect(ctx, bx, by, bw, bh, Math.max(4, box.fontSize * 0.08));
      ctx.fill();
      ctx.restore();

      if (!isIntro && syncMode === 'syllable' && box.syllableBoxes.length > 0) {
        // Exact syllable-level highlight directly inside the solid Lens badge word (zero bleed)
        for (let si = 0; si < box.syllableBoxes.length; si++) {
          const s = box.syllableBoxes[si];
          const sState = computeSyllableState(s, adjustedMs);
          const topY = box.y - box.fontSize * 1.05;
          const clipH = box.fontSize * 1.38;
          const padL = si === 0 ? 2 : 0;
          const padR = si === box.syllableBoxes.length - 1 ? 2 : 0;

          if (sState.state === 'active') {
            ctx.save();
            ctx.fillStyle = 'rgba(255, 255, 255, 0.48)';
            drawRoundedRect(
              ctx,
              s.x - (si === 0 ? 2 : 0.5),
              box.y - box.fontSize * 0.84,
              s.width + (si === 0 ? 2 : 0.5) + (si === box.syllableBoxes.length - 1 ? 2 : 0.5),
              box.fontSize * 0.96,
              Math.max(4, box.fontSize * 0.08)
            );
            ctx.fill();
            ctx.fillStyle = '#050814';
            ctx.fillRect(s.x, box.y + box.fontSize * 0.06, s.width, Math.max(2.5, box.fontSize * 0.055));
            ctx.restore();

            frontierX = s.x + s.width * sState.progress;
            frontierY = box.y;
            active = true;
          }

          ctx.save();
          ctx.beginPath();
          ctx.rect(s.x - padL, topY, s.width + padL + padR, clipH);
          ctx.clip();
          const liftY = isLensMode || this.reducedMotion ? 0 : sState.state === 'active' ? -sState.pulse * 2.0 : 0;
          ctx.fillStyle =
            sState.state === 'upcoming' ? 'rgba(5, 8, 20, 0.36)' : '#050814';
          ctx.fillText(box.text, box.x, box.y + liftY);
          ctx.restore();
        }
      } else if (!isIntro && syncMode === 'word') {
        // Exact word-level highlight inside the solid Lens badge word
        if (isWordActive) {
          ctx.save();
          ctx.fillStyle = 'rgba(255, 255, 255, 0.46)';
          drawRoundedRect(
            ctx,
            box.x - 3,
            box.y - box.fontSize * 0.84,
            box.width + 6,
            box.fontSize * 0.96,
            Math.max(4, box.fontSize * 0.08)
          );
          ctx.fill();
          ctx.fillStyle = '#050814';
          ctx.fillRect(box.x, box.y + box.fontSize * 0.06, box.width, Math.max(2.5, box.fontSize * 0.055));
          ctx.restore();

          frontierX = box.x + box.width * wordProgress;
          frontierY = box.y;
          active = true;
        }
        ctx.fillStyle = wordState.state === 'upcoming' ? 'rgba(5, 8, 20, 0.38)' : '#050814';
        ctx.fillText(box.text, box.x, box.y);
      } else {
        // Line sync or intro: crisp dark-obsidian cutout across the entire badge
        ctx.fillStyle = '#050814';
        ctx.fillText(box.text, box.x, box.y);
      }

      this.clearLetterSpacing(ctx);
      ctx.restore();
      return { frontierX, frontierY, active };
    }

    // Layered oblique 3D extrusion for sculptural floating typography (lighter/cleaner on Lens solid accent type)
    const depthScale = Math.max(0.55, Math.min(1.6, box.fontSize / 64)) * box.depth;
    const layers = isLensMode
      ? 2
      : Math.max(3, Math.min(7, Math.round(3 + box.depth * 4)));
    const stepX = isLensMode ? 0.75 * depthScale : 0.85 * depthScale;
    const stepY = isLensMode ? 0.9 * depthScale : 1.05 * depthScale;

    // Soft floating drop shadow beneath the extrusion block (skipped on heavily blurred bokeh words for clean optics & 60fps)
    const isHeavilyBlurred =
      isLensMode && !isIntro && syncMode !== 'line' && focusState !== null && focusState.blurPx >= 2.0;
    if (!isHeavilyBlurred) {
      ctx.save();
      ctx.shadowColor = isLensMode && (isWordActive || isIntro)
        ? `rgba(${lr}, ${lg}, ${lb}, 0.34)`
        : 'rgba(0, 0, 0, 0.72)';
      ctx.shadowBlur = Math.max(6, (isLensMode ? 18 : 14) * depthScale);
      ctx.shadowOffsetX = isLensMode ? 0 : stepX * (layers + 1.2);
      ctx.shadowOffsetY = isLensMode ? 4 : stepY * (layers + 2.0);
      ctx.fillStyle = isLensMode ? `rgba(${lr}, ${lg}, ${lb}, 0.25)` : 'rgba(2, 5, 14, 0.65)';
      ctx.fillText(box.text, box.x, box.y);
      ctx.restore();
    }

    // Extrusion slices (back → front) shaded from deep obsidian toward subtle cover-tinted midnight
    const extrudeAlpha = isIntro ? 0.52 : isWordSung || isWordActive ? 0.85 : 0.38;
    ctx.save();
    for (let li = layers; li >= 1; li--) {
      const t = 1 - li / layers;
      const rCol = Math.round(6 + cr * (0.08 + t * 0.14));
      const gCol = Math.round(10 + cg * (0.08 + t * 0.14));
      const bCol = Math.round(22 + cb * (0.1 + t * 0.16));
      ctx.fillStyle = `rgba(${rCol}, ${gCol}, ${bCol}, ${extrudeAlpha * (0.62 + t * 0.35)})`;
      ctx.fillText(box.text, box.x + stepX * li, box.y + stepY * li);
    }
    ctx.restore();

    // Pass A: Base unsung face (Lens uses soft glowing accent hue like the 09/12 reference)
    ctx.fillStyle = isLensMode
      ? isIntro
        ? lensAccentHex
        : syncMode === 'line' && (isWordActive || isWordSung)
          ? '#EBF4FF'
          : `rgba(${lr}, ${lg}, ${lb}, 0.52)`
      : isIntro
        ? 'rgba(248, 250, 252, 0.82)'
        : syncMode === 'line' && (isWordActive || isWordSung)
          ? '#FFFFFF'
          : 'rgba(248, 250, 252, 0.26)';
    ctx.fillText(box.text, box.x, box.y);

    const buildFaceGradient = (isActiveHighlight: boolean): CanvasGradient => {
      let grad: CanvasGradient;
      if (isLensMode) {
        grad = ctx.createLinearGradient(box.x, box.y - box.fontSize * 0.92, box.x, box.y + box.fontSize * 0.12);
        grad.addColorStop(0, isActiveHighlight ? '#FFFFFF' : '#EBF4FF');
        grad.addColorStop(0.5, isActiveHighlight ? '#DCEBFF' : lensAccentHex);
        grad.addColorStop(1, isActiveHighlight ? lensAccentHex : `rgb(${Math.max(40, lr - 18)}, ${Math.max(70, lg - 14)}, ${lb})`);
      } else if (mode === 'inferno' && (box.role === 'hero' || box.role === 'accent' || isActiveHighlight)) {
        grad = ctx.createLinearGradient(box.x, box.y - box.fontSize * 0.9, box.x, box.y + box.fontSize * 0.1);
        grad.addColorStop(0, '#FFFFFF');
        grad.addColorStop(0.5, isActiveHighlight ? '#FED7AA' : '#FFF7ED');
        grad.addColorStop(1, '#FB923C');
      } else if (box.role === 'hero' || box.role === 'accent' || isActiveHighlight) {
        grad = ctx.createLinearGradient(box.x, box.y - box.fontSize * 0.85, box.x + box.width, box.y + box.fontSize * 0.12);
        grad.addColorStop(0, '#FFFFFF');
        grad.addColorStop(0.45, this.coverTheme.softHex);
        grad.addColorStop(1, '#FFFFFF');
      } else {
        grad = ctx.createLinearGradient(box.x, box.y - box.fontSize * 0.8, box.x, box.y);
        grad.addColorStop(0, '#FFFFFF');
        grad.addColorStop(1, '#E2E8F0');
      }
      return grad;
    };

    const drawClippedSegment = (
      segX: number,
      segW: number,
      segProgress: number,
      isActiveHighlight: boolean,
      liftY: number,
      padLeft = 0,
      padRight = 0
    ) => {
      const clampedProg = Math.max(0, Math.min(1, segProgress));
      const clipLeft = segX - padLeft;
      const wipeX = segX + segW * clampedProg;
      const clipRight = clampedProg >= 0.999 ? wipeX + padRight : wipeX;
      const topY = box.y - box.fontSize * 1.16;
      const clipH = box.fontSize * 1.56;
      // Only animate wavy wipe edges strictly mid-wipe (never clip or bleed active/completed syllable boundaries)
      const useWave = clampedProg > 0.01 && clampedProg < 0.99 && wipeIntensity > 0.01;

      ctx.save();
      ctx.beginPath();
      if (useWave && mode === 'tide') {
        ctx.moveTo(clipLeft, topY);
        ctx.lineTo(wipeX, topY);
        for (let i = 0; i <= 6; i++) {
          const sy = topY + (i / 6) * clipH;
          ctx.lineTo(
            Math.max(clipLeft, Math.min(segX + segW, wipeX + Math.sin(sy * 0.14 + nowSec * 8) * (3 + beat * 2.5) * wipeIntensity)),
            sy
          );
        }
        ctx.lineTo(clipLeft, topY + clipH);
        ctx.closePath();
      } else if (useWave && mode === 'inferno') {
        ctx.moveTo(clipLeft, topY);
        ctx.lineTo(wipeX, topY);
        for (let i = 0; i <= 8; i++) {
          const sy = topY + (i / 8) * clipH;
          ctx.lineTo(
            Math.max(
              clipLeft,
              Math.min(
                segX + segW,
                wipeX + (Math.sin(sy * 0.24 + nowSec * 14) * 3 + Math.cos(sy * 0.42 - nowSec * 20) * 1.8) * wipeIntensity
              )
            ),
            sy
          );
        }
        ctx.lineTo(clipLeft, topY + clipH);
        ctx.closePath();
      } else {
        ctx.rect(clipLeft, topY, Math.max(0, clipRight - clipLeft), clipH);
      }
      ctx.clip();

      if (isActiveHighlight) {
        ctx.shadowColor = isLensMode
          ? `rgba(${lr}, ${lg}, ${lb}, 0.78)`
          : mode === 'inferno'
            ? 'rgba(251, 146, 60, 0.78)'
            : this.coverTheme.glowRgba(0.76);
        ctx.shadowBlur = Math.max(10, box.fontSize * 0.24);
      }
      ctx.fillStyle = buildFaceGradient(isActiveHighlight);
      ctx.fillText(box.text, box.x, box.y + liftY);

      if (!isLensMode && (box.role === 'hero' || box.role === 'accent' || isActiveHighlight)) {
        ctx.strokeStyle = isActiveHighlight ? 'rgba(255, 255, 255, 0.56)' : 'rgba(255, 255, 255, 0.34)';
        ctx.lineWidth = 0.85;
        ctx.strokeText(box.text, box.x, box.y + liftY);
      }
      ctx.restore();
    };

    const drawExactWordHighlight = () => {
      if (wordState.state === 'upcoming') return;
      const isAct = wordState.state === 'active';
      const padOuter = box.italic ? Math.ceil(box.fontSize * 0.14) : 4;
      if (isAct) {
        ctx.save();
        ctx.fillStyle = isLensMode
          ? `rgba(${lr}, ${lg}, ${lb}, 0.28)`
          : mode === 'inferno'
            ? 'rgba(251, 146, 60, 0.24)'
            : this.coverTheme.glowRgba(0.24 + wordState.pulse * 0.1);
        drawRoundedRect(
          ctx,
          box.x - 4,
          box.y - box.fontSize * 0.88,
          box.width + 8,
          box.fontSize * 1.04,
          Math.max(6, box.fontSize * 0.13)
        );
        ctx.fill();
        ctx.restore();
      }
      const liftY =
        isAct && !isLensMode && !this.reducedMotion
          ? -wordState.pulse * Math.max(1.5, box.fontSize * 0.028)
          : 0;
      drawClippedSegment(box.x, box.width, isAct ? 1 : wordProgress, isAct, liftY, 4, padOuter);
      if (isAct) {
        ctx.save();
        const uH = Math.max(2.5, box.fontSize * 0.055);
        const uY = box.y + Math.max(5, box.fontSize * 0.1);
        ctx.shadowColor = isLensMode ? lensAccentHex : mode === 'inferno' ? '#FB923C' : this.coverTheme.softHex;
        ctx.shadowBlur = 12;
        ctx.fillStyle = isLensMode ? '#FFFFFF' : mode === 'inferno' ? '#FED7AA' : this.coverTheme.softHex;
        drawRoundedRect(ctx, box.x, uY, box.width, uH, uH * 0.5);
        ctx.fill();
        ctx.restore();

        frontierX = box.x + box.width * wordProgress;
        frontierY = box.y;
        active = true;
      }
    };

    // Pass B: Sync-tier-faithful highlight pass
    if (!isIntro) {
      if (syncMode === 'syllable' && box.syllableBoxes.length > 0) {
        // EXACT SYLLABLE SYNC: light up ONLY the exact active syllable with zero bleed into neighbors
        const lastSi = box.syllableBoxes.length - 1;
        for (let si = 0; si < box.syllableBoxes.length; si++) {
          const s = box.syllableBoxes[si];
          const sState = computeSyllableState(s, adjustedMs);
          if (sState.state === 'upcoming') continue;

          const padL = si === 0 ? 4 : 0;
          const padR = si === lastSi ? (box.italic ? Math.ceil(box.fontSize * 0.14) : 4) : 0;

          if (sState.state === 'active') {
            ctx.save();
            ctx.fillStyle = isLensMode
              ? `rgba(${lr}, ${lg}, ${lb}, 0.30)`
              : mode === 'inferno'
                ? 'rgba(251, 146, 60, 0.28)'
                : this.coverTheme.glowRgba(0.28 + sState.pulse * 0.12);
            const pL = si === 0 ? 2 : 0;
            const pR = si === lastSi ? 2 : 0;
            drawRoundedRect(
              ctx,
              s.x - pL,
              box.y - box.fontSize * 0.88,
              s.width + pL + pR,
              box.fontSize * 1.04,
              Math.max(5, box.fontSize * 0.11)
            );
            ctx.fill();
            ctx.restore();

            const liftY = isLensMode || this.reducedMotion ? 0 : -sState.pulse * Math.max(1.5, box.fontSize * 0.032);
            drawClippedSegment(s.x, s.width, 1, true, liftY, padL, padR);

            // Crisp glowing underline strictly under the exact active syllable
            ctx.save();
            const uH = Math.max(2.5, box.fontSize * 0.055);
            const uY = box.y + Math.max(5, box.fontSize * 0.1);
            ctx.shadowColor = isLensMode ? lensAccentHex : mode === 'inferno' ? '#FB923C' : this.coverTheme.softHex;
            ctx.shadowBlur = 12;
            ctx.fillStyle = isLensMode ? '#FFFFFF' : mode === 'inferno' ? '#FED7AA' : this.coverTheme.softHex;
            drawRoundedRect(ctx, s.x, uY, s.width, uH, uH * 0.5);
            ctx.fill();
            ctx.restore();

            frontierX = s.x + s.width * sState.progress;
            frontierY = box.y;
            active = true;
          } else {
            drawClippedSegment(s.x, s.width, 1, false, 0, padL, padR);
          }
        }
      } else if (syncMode === 'syllable' || syncMode === 'word') {
        // EXACT WORD SYNC (or fallback if a word has no syllable breakdown)
        drawExactWordHighlight();
      } else {
        // TRUE LINE SYNC / PLAIN: illuminate the entire active line cohesively as one unit
        ctx.save();
        if (isWordActive) {
          ctx.shadowColor = isLensMode
            ? `rgba(${lr}, ${lg}, ${lb}, 0.48)`
            : this.coverTheme.glowRgba(0.36);
          ctx.shadowBlur = Math.max(10, box.fontSize * 0.2);
        }
        ctx.fillStyle = buildFaceGradient(isWordActive);
        ctx.fillText(box.text, box.x, box.y);
        if (!isLensMode && (box.role === 'hero' || box.role === 'accent')) {
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.3)';
          ctx.lineWidth = 0.85;
          ctx.strokeText(box.text, box.x, box.y);
        }
        ctx.restore();
      }
    } else if (!isLensMode && (box.role === 'hero' || box.role === 'accent')) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
      ctx.lineWidth = 0.75;
      ctx.strokeText(box.text, box.x, box.y);
    }

    // Matching solid vector icon glyph beside hero word in Lens mode (like the clock next to "time"!)
    if (isLensMode && box.role === 'hero') {
      const glyph = matchWordGlyph(box.text);
      if (glyph) {
        const gRadius = box.fontSize * 0.36;
        const gCx = box.x + box.width + box.fontSize * 0.52;
        const gCy = box.y - box.fontSize * 0.32;
        drawWordGlyph(
          ctx,
          glyph,
          gCx,
          gCy,
          gRadius,
          isWordActive || isIntro ? lensAccentHex : `rgba(${lr}, ${lg}, ${lb}, ${isWordSung ? 0.9 : 0.65})`,
          '#040712'
        );
      }
    }

    this.clearLetterSpacing(ctx);
    ctx.restore();
    return { frontierX, frontierY, active };
  }

  /**
   * Minimal authentic prime camera-lens optical pass:
   * fast aperture edge vignette, top/bottom edge softening veils,
   * and whisper-soft halation bloom near focus plane — no tracking box or brackets.
   */
  private renderLensOptics(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    dt: number,
    targetBox: PosterWordBox | null
  ): void {
    const tx = targetBox ? targetBox.centerX : w * 0.5;
    const ty = targetBox ? targetBox.centerY : h * 0.47;

    if (!this.focusInitialized) {
      this.focusX = tx;
      this.focusY = ty;
      this.focusInitialized = true;
    } else {
      const k = 1 - Math.exp(-dt * 9.5);
      this.focusX += (tx - this.focusX) * k;
      this.focusY += (ty - this.focusY) * k;
    }

    // 1. Soft prime aperture edge vignette (keeps blurred acrylic album haze vibrant in corners)
    const outerR = Math.hypot(w, h) * 0.72;
    const innerR = Math.min(w, h) * 0.28;
    const vig = ctx.createRadialGradient(
      this.focusX,
      this.focusY,
      innerR,
      w * 0.5,
      h * 0.5,
      outerR
    );
    vig.addColorStop(0, 'rgba(2, 4, 12, 0)');
    vig.addColorStop(0.58, 'rgba(2, 4, 12, 0.08)');
    vig.addColorStop(1, 'rgba(2, 4, 12, 0.34)');
    ctx.save();
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);

    // 2. Cached top/bottom depth-of-field edge softening veils (subtle so haze & bokeh shine through)
    const veilKey = `${w}x${h}`;
    if (veilKey !== this.cachedLensVeilKey || !this.cachedTopVeil || !this.cachedBotVeil) {
      this.cachedLensVeilKey = veilKey;
      const topVeil = ctx.createLinearGradient(0, 0, 0, h * 0.14);
      topVeil.addColorStop(0, 'rgba(4, 7, 16, 0.2)');
      topVeil.addColorStop(1, 'rgba(4, 7, 16, 0)');
      this.cachedTopVeil = topVeil;

      const botVeil = ctx.createLinearGradient(0, h * 0.86, 0, h);
      botVeil.addColorStop(0, 'rgba(4, 7, 16, 0)');
      botVeil.addColorStop(1, 'rgba(4, 7, 16, 0.24)');
      this.cachedBotVeil = botVeil;
    }

    ctx.fillStyle = this.cachedTopVeil;
    ctx.fillRect(0, 0, w, h * 0.14);

    ctx.fillStyle = this.cachedBotVeil;
    ctx.fillRect(0, h * 0.86, w, h);

    // 3. Soft coated glass halation bloom at focal point
    ctx.globalCompositeOperation = 'lighter';
    const halR = Math.max(140, Math.min(w, h) * 0.28);
    const hal = ctx.createRadialGradient(this.focusX, this.focusY, 0, this.focusX, this.focusY, halR);
    hal.addColorStop(0, this.coverTheme.glowRgba(0.095));
    hal.addColorStop(0.5, 'rgba(186, 214, 255, 0.035)');
    hal.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = hal;
    ctx.beginPath();
    ctx.arc(this.focusX, this.focusY, halR, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  /**
   * Renders a blurred Lens word once into a tight offscreen canvas sprite instead of
   * calling ctx.filter="blur()" on the full DPR main canvas every frame (10x-25x faster on long lines).
   */
  private getBlurredLensWordSprite(
    box: PosterWordBox,
    family: string,
    blurQuant: number,
    isPast: boolean,
    isIntro: boolean
  ): { canvas: HTMLCanvasElement; drawX: number; drawY: number; drawW: number; drawH: number } {
    const [cr, cg, cb] = this.coverTheme.rgb;
    const lr = Math.round(cr * 0.68 + 132 * 0.32);
    const lg = Math.round(cg * 0.68 + 186 * 0.32);
    const lb = Math.round(cb * 0.68 + 255 * 0.32);
    const key = `${box.text}|${box.role}|${Math.round(box.fontSize * 10)}|${family}|${blurQuant}|${isPast ? 1 : 0}|${isIntro ? 1 : 0}|${lr},${lg},${lb}`;
    const hit = this.lensWordSpriteCache.get(key);
    if (hit) return hit;

    // Simple bounded LRU eviction
    if (this.lensWordSpriteCache.size >= 72) {
      const oldest = this.lensWordSpriteCache.keys().next().value;
      if (oldest) this.lensWordSpriteCache.delete(oldest);
    }

    const pad = Math.ceil(blurQuant * 2.6 + box.fontSize * 0.24 + 8);
    const extraRight = box.role === 'hero' && matchWordGlyph(box.text) ? box.fontSize * 0.96 : 0;
    const localW = Math.ceil(box.width + extraRight + pad * 2);
    const localH = Math.ceil(box.fontSize * 1.4 + pad * 2);
    const scale = Math.min(1.5, Math.max(1, this.dpr * 0.75));

    const sprite = document.createElement('canvas');
    sprite.width = Math.max(16, Math.ceil(localW * scale));
    sprite.height = Math.max(16, Math.ceil(localH * scale));
    const sCtx = sprite.getContext('2d');
    if (sCtx) {
      sCtx.scale(scale, scale);
      const originX = pad;
      const originY = pad + box.fontSize * 1.0;

      // Render crisp word onto tiny offscreen scratch canvas, then apply blur strictly to that tiny box
      const raw = document.createElement('canvas');
      raw.width = sprite.width;
      raw.height = sprite.height;
      const rCtx = raw.getContext('2d');
      if (rCtx) {
        rCtx.scale(scale, scale);
        this.setFont(rCtx, family, box.fontSize, box.fontWeight, box.italic, box.letterSpacing);
        rCtx.textAlign = 'left';
        const lensAccentHex = `rgb(${lr}, ${lg}, ${lb})`;

        if (box.role === 'boxed') {
          const padX = box.fontSize * 0.16;
          const padTop = box.fontSize * 0.08;
          const padBot = box.fontSize * 0.14;
          rCtx.fillStyle = isPast ? lensAccentHex : `rgba(${lr}, ${lg}, ${lb}, ${isIntro ? 0.92 : 0.72})`;
          drawRoundedRect(
            rCtx,
            originX - padX,
            originY - box.fontSize * 0.84 - padTop,
            box.width + padX * 2,
            box.fontSize * 0.94 + padTop + padBot,
            Math.max(4, box.fontSize * 0.08)
          );
          rCtx.fill();
          rCtx.fillStyle = '#050814';
          rCtx.fillText(box.text, originX, originY);
        } else {
          // Chromatic aberration fringe ONLY on strongly blurred upcoming words
          if (!isPast && !isIntro && blurQuant >= 2.0) {
            const caOffset = Math.min(2.2, blurQuant * 0.28);
            rCtx.save();
            rCtx.globalCompositeOperation = 'screen';
            rCtx.globalAlpha = 0.26;
            rCtx.fillStyle = '#38bdf8';
            rCtx.fillText(box.text, originX - caOffset, originY);
            rCtx.fillStyle = this.coverTheme.softHex;
            rCtx.fillText(box.text, originX + caOffset, originY);
            rCtx.restore();
          }
          // Subtle 2-layer extrusion
          const depthScale = Math.max(0.55, Math.min(1.6, box.fontSize / 64)) * box.depth;
          rCtx.fillStyle = `rgba(${Math.round(6 + cr * 0.14)}, ${Math.round(10 + cg * 0.14)}, ${Math.round(22 + cb * 0.16)}, ${isPast ? 0.72 : 0.35})`;
          rCtx.fillText(box.text, originX + 1.5 * depthScale, originY + 1.8 * depthScale);

          rCtx.fillStyle = isPast ? lensAccentHex : `rgba(${lr}, ${lg}, ${lb}, ${isIntro ? 0.9 : 0.56})`;
          rCtx.fillText(box.text, originX, originY);

          if (box.role === 'hero') {
            const glyph = matchWordGlyph(box.text);
            if (glyph) {
              drawWordGlyph(
                rCtx,
                glyph,
                originX + box.width + box.fontSize * 0.52,
                originY - box.fontSize * 0.32,
                box.fontSize * 0.36,
                isPast ? lensAccentHex : `rgba(${lr}, ${lg}, ${lb}, 0.65)`,
                '#040712'
              );
            }
          }
        }
        this.clearLetterSpacing(rCtx);
      }

      if (this.supportsFilter && blurQuant > 0.1) {
        sCtx.filter = `blur(${blurQuant.toFixed(1)}px)`;
      }
      sCtx.drawImage(raw, 0, 0, localW, localH);
      if (this.supportsFilter) sCtx.filter = 'none';
    }

    const entry = {
      canvas: sprite,
      drawX: box.x - pad,
      drawY: box.y - pad - box.fontSize * 1.0,
      drawW: localW,
      drawH: localH,
    };
    this.lensWordSpriteCache.set(key, entry);
    return entry;
  }

  /**
   * Pre-blurs inactive Aura scrolling lines into tight offscreen sprites once per line/blur bucket.
   */
  private getBlurredAuraLineSprite(
    text: string,
    family: string,
    fontSize: number,
    maxListW: number,
    blurQuant: number
  ): { canvas: HTMLCanvasElement; padX: number; padY: number; drawW: number; drawH: number } {
    const fKey = Math.round(fontSize * 2) / 2;
    const wKey = Math.round(maxListW / 8) * 8;
    const key = `${text}|${family}|${fKey}|${wKey}|${blurQuant}`;
    const hit = this.auraLineSpriteCache.get(key);
    if (hit) return hit;

    if (this.auraLineSpriteCache.size >= 56) {
      const oldest = this.auraLineSpriteCache.keys().next().value;
      if (oldest) this.auraLineSpriteCache.delete(oldest);
    }

    const padX = Math.ceil(blurQuant * 2.4 + 10);
    const padY = Math.ceil(blurQuant * 2.4 + fontSize * 0.35);
    this.setFont(this.ctx, family, fKey, 600, false, -fKey * 0.025);
    const measuredW = Math.min(wKey, this.ctx.measureText(text).width);
    this.clearLetterSpacing(this.ctx);

    const drawW = Math.max(24, Math.ceil(measuredW + padX * 2));
    const drawH = Math.max(20, Math.ceil(fKey * 1.3 + padY * 2));
    const scale = Math.min(1.3, Math.max(1, this.dpr * 0.65));

    const sprite = document.createElement('canvas');
    sprite.width = Math.max(16, Math.ceil(drawW * scale));
    sprite.height = Math.max(16, Math.ceil(drawH * scale));
    const sCtx = sprite.getContext('2d');
    if (sCtx) {
      sCtx.scale(scale, scale);
      if (this.supportsFilter && blurQuant > 0.1) {
        sCtx.filter = `blur(${blurQuant.toFixed(1)}px)`;
      }
      this.setFont(sCtx, family, fKey, 600, false, -fKey * 0.025);
      sCtx.textAlign = 'left';
      sCtx.fillStyle = 'rgba(226, 232, 240, 0.9)';
      sCtx.fillText(text, padX, padY + fKey * 0.95, wKey);
      this.clearLetterSpacing(sCtx);
      if (this.supportsFilter) sCtx.filter = 'none';
    }

    const entry = { canvas: sprite, padX, padY, drawW, drawH };
    this.auraLineSpriteCache.set(key, entry);
    return entry;
  }

  /**
   * Projects a flat horizontal word sprite onto a concave 3D cylindrical screen:
   * center words face straight-on, left words angle inward toward the right viewer
   * (left edge taller/closer), and right words angle inward toward the left viewer
   * (right edge taller/closer), keeping every row horizontally straight & uniform.
   */
  private drawPerspective3DCanvas(
    ctx: CanvasRenderingContext2D,
    src: HTMLCanvasElement,
    destX: number,
    destY: number,
    destW: number,
    destH: number,
    stageCenterX: number,
    stageCenterY: number,
    stageHalfW: number
  ): void {
    const strips = 12;
    const srcW = src.width;
    const srcH = src.height;
    const sliceSrcW = srcW / strips;
    const sliceDestW = destW / strips;
    const curveStrength = 0.24; // clear concave 3D inward perspective wrap

    const projectPoint = (x: number, y: number) =>
      this.projectLensPoint(x, y, stageCenterX, stageCenterY, stageHalfW);

    for (let i = 0; i < strips; i++) {
      const sx0 = destX + i * sliceDestW;
      const sx1 = sx0 + sliceDestW;
      const midX = (sx0 + sx1) * 0.5;
      const dx0 = projectPoint(sx0, destY).x;
      const dx1 = projectPoint(sx1, destY).x;
      const dw = Math.max(0.5, dx1 - dx0 + 0.65);
      const sy = 1 + curveStrength * Math.pow(Math.max(-1.18, Math.min(1.18, (midX - stageCenterX) / Math.max(80, stageHalfW))), 2);
      const top = stageCenterY + (destY - stageCenterY) * sy;
      const dh = destH * sy;
      ctx.drawImage(
        src,
        i * sliceSrcW,
        0,
        sliceSrcW,
        srcH,
        dx0,
        top,
        dw,
        dh
      );
    }
  }

  private projectLensPoint(
    x: number,
    y: number,
    stageCenterX: number,
    stageCenterY: number,
    stageHalfW: number
  ): { x: number; y: number } {
    const curveStrength = 0.24;
    const u = Math.max(-1.18, Math.min(1.18, (x - stageCenterX) / Math.max(80, stageHalfW)));
    const sy = 1 + curveStrength * u * u;
    return {
      x: stageCenterX + (x - stageCenterX) * (1 + 0.06 * u * u),
      y: stageCenterY + (y - stageCenterY) * sy,
    };
  }

  /**
   * Builds (and caches) a flat track-wide list of mixed 1-word & 2-word Lens rows.
   * Large words / hero / boxed words stay 1 word per line; consecutive small words pair up when they fit.
   */
  private getLensFlowRows(track: SongTrack) {
    const key = `${track.id}|${track.lines.length}|${track.lines[0]?.text ?? ''}|${track.lines[track.lines.length - 1]?.text ?? ''}`;
    if (key === this.cachedLensStreamKey && this.cachedLensRows.length > 0) {
      return this.cachedLensRows;
    }
    this.cachedLensStreamKey = key;
    const rows: typeof this.cachedLensRows = [];
    let gIdx = 0;
    for (let li = 0; li < track.lines.length; li++) {
      const line = track.lines[li];
      const roles = assignWordRoles(line.words, true);
      const lineItems = line.words.map((word, wi) => {
        const r = roles[wi];
        return {
          globalIndex: gIdx++,
          lineIndex: li,
          line,
          wordIndex: wi,
          word,
          role: (r === 'boxed' ? 'boxed' : r === 'hero' ? 'hero' : 'normal') as
            | 'normal'
            | 'hero'
            | 'boxed',
          glyph: matchWordGlyph(word.text),
        };
      });
      const grouped = groupWordsIntoLensRows(lineItems, 9);
      for (const words of grouped) {
        rows.push({ rowIndex: rows.length, words });
      }
    }
    this.cachedLensRows = rows;
    return rows;
  }

  /**
   * Renders a blurred out-of-focus vertical Lens flow word (with subtle CA fringe,
   * solid tilted badge block, and vector glyph) once into a tight offscreen sprite.
   * Includes a multi-pass soft-blur fallback if ctx.filter is unavailable.
   */
  private getLensFlowSprite(
    text: string,
    role: 'normal' | 'hero' | 'boxed',
    glyph: WordGlyphKind | null,
    fontSize: number,
    family: string,
    blurQuant: number,
    caOffset: number,
    isPast: boolean,
    rgb: [number, number, number]
  ): { canvas: HTMLCanvasElement; anchorX: number; anchorY: number; drawW: number; drawH: number } {
    const fKey = Math.max(18, Math.round(fontSize / 2) * 2);
    const caKey = Math.round(caOffset * 4);
    const [lr, lg, lb] = rgb;
    const key = `lf2|${text}|${role}|${glyph ?? ''}|${fKey}|${family}|${blurQuant}|${caKey}|${isPast ? 1 : 0}|${lr},${lg},${lb}`;
    const hit = this.lensFlowSpriteCache.get(key);
    if (hit) return hit;

    if (this.lensFlowSpriteCache.size >= 96) {
      const oldest = this.lensFlowSpriteCache.keys().next().value;
      if (oldest) this.lensFlowSpriteCache.delete(oldest);
    }

    const weight = role === 'boxed' ? 900 : 800;
    const italic = role === 'boxed';
    const ls = -fKey * 0.036;
    this.setFont(this.ctx, family, fKey, weight, italic, ls);
    const textW = Math.max(12, this.ctx.measureText(text).width);
    this.clearLetterSpacing(this.ctx);

    const glyphSpace = glyph ? fKey * 0.64 : 0;
    const badgePadX = role === 'boxed' ? fKey * 0.2 : 0;
    const pad = Math.ceil(blurQuant * 2.6 + caOffset + fKey * 0.26 + 12);
    const totalW = Math.ceil(textW + glyphSpace + badgePadX * 2 + pad * 2);
    const totalH = Math.ceil(fKey * 1.45 + pad * 2);
    const scale = Math.min(1.4, Math.max(1, this.dpr * 0.72));

    const sprite = document.createElement('canvas');
    sprite.width = Math.max(16, Math.ceil(totalW * scale));
    sprite.height = Math.max(16, Math.ceil(totalH * scale));
    const sCtx = sprite.getContext('2d');
    const centerX = totalW * 0.5;
    const centerY = totalH * 0.5;

    if (sCtx) {
      const raw = document.createElement('canvas');
      raw.width = sprite.width;
      raw.height = sprite.height;
      const rCtx = raw.getContext('2d');
      if (rCtx) {
        rCtx.scale(scale, scale);
        this.setFont(rCtx, family, fKey, weight, italic, ls);
        rCtx.textAlign = 'left';
        const accentHex = `rgb(${lr}, ${lg}, ${lb})`;

        const glyphLeft = glyph && role !== 'boxed';
        const contentW = textW + glyphSpace + badgePadX * 2;
        const leftX = centerX - contentW * 0.5;
        const wordX = leftX + (glyphLeft ? glyphSpace : 0) + badgePadX;
        const baselineY = centerY + fKey * 0.34;

        if (role === 'boxed') {
          rCtx.save();
          rCtx.translate(wordX + textW * 0.5, centerY);
          rCtx.rotate(0.028);
          rCtx.transform(1, 0, -0.06, 1, 0, 0);
          rCtx.fillStyle = isPast ? accentHex : `rgba(${lr}, ${lg}, ${lb}, 0.92)`;
          drawRoundedRect(
            rCtx,
            -textW * 0.5 - badgePadX,
            -fKey * 0.52,
            textW + badgePadX * 2,
            fKey * 1.06,
            Math.max(4, fKey * 0.08)
          );
          rCtx.fill();
          rCtx.fillStyle = '#050814';
          rCtx.fillText(text, -textW * 0.5, fKey * 0.34);
          rCtx.restore();

          if (glyph) {
            drawWordGlyph(
              rCtx,
              glyph,
              wordX + textW + badgePadX + fKey * 0.36,
              centerY,
              fKey * 0.28,
              `rgba(${lr}, ${lg}, ${lb}, ${isPast ? 0.72 : 0.62})`,
              '#040712'
            );
          }
        } else {
          // Subtle chromatic aberration fringe matching Image 1 optical lens bokeh
          if (caOffset > 0.25) {
            rCtx.save();
            rCtx.globalCompositeOperation = 'screen';
            rCtx.globalAlpha = 0.28;
            rCtx.fillStyle = '#60a5fa';
            rCtx.fillText(text, wordX - caOffset, baselineY);
            rCtx.fillStyle = '#e879f9';
            rCtx.fillText(text, wordX + caOffset, baselineY);
            rCtx.restore();
          }

          rCtx.fillStyle = isPast
            ? `rgba(${lr}, ${lg}, ${lb}, 0.92)`
            : `rgba(${lr}, ${lg}, ${lb}, 0.76)`;
          rCtx.fillText(text, wordX, baselineY);

          if (glyph) {
            drawWordGlyph(
              rCtx,
              glyph,
              leftX + fKey * 0.24,
              centerY - fKey * 0.02,
              fKey * 0.3,
              isPast ? `rgba(${lr}, ${lg}, ${lb}, 0.78)` : `rgba(${lr}, ${lg}, ${lb}, 0.66)`,
              '#040712'
            );
          }
        }
        this.clearLetterSpacing(rCtx);
      }

      sCtx.scale(scale, scale);
      if (this.supportsFilter && blurQuant > 0.1) {
        sCtx.filter = `blur(${blurQuant.toFixed(1)}px)`;
        sCtx.drawImage(raw, 0, 0, totalW, totalH);
        sCtx.filter = 'none';
      } else if (blurQuant > 0.1) {
        // Software multi-tap radial blur fallback for engines without Canvas2D filter support
        const taps = 8;
        const r = Math.min(10, blurQuant * 0.62);
        sCtx.globalAlpha = 0.22;
        sCtx.drawImage(raw, 0, 0, totalW, totalH);
        sCtx.globalAlpha = 0.14;
        for (let i = 0; i < taps; i++) {
          const a = (i * Math.PI * 2) / taps;
          sCtx.drawImage(raw, Math.cos(a) * r, Math.sin(a) * r, totalW, totalH);
        }
        sCtx.globalAlpha = 1;
      } else {
        sCtx.drawImage(raw, 0, 0, totalW, totalH);
      }
    }

    const entry = {
      canvas: sprite,
      anchorX: centerX,
      anchorY: centerY,
      drawW: totalW,
      drawH: totalH,
    };
    this.lensFlowSpriteCache.set(key, entry);
    return entry;
  }

  /**
   * Layout 4 (Lens — Image 1 style): Smooth vertical flowing word stream (~140% larger scale).
   * Mixes 1-word rows (for large/hero/boxed words) and 2-word rows (when two small words fit),
   * showing at most 6 words total at once. Applies strong optical bokeh blur to EVERY word
   * before and after the current active word (including non-active sibling words on 2-word rows).
   */
  private renderLensFlow(
    ctx: CanvasRenderingContext2D,
    track: SongTrack,
    activeIndex: number,
    adjustedMs: number,
    dt: number,
    settings: VisualSettings,
    family: string,
    w: number,
    h: number
  ): { hasFrontier: boolean; fx: number; fy: number; lh: number } {
    const rows = this.getLensFlowRows(track);
    if (rows.length === 0) {
      return { hasFrontier: false, fx: w * 0.5, fy: h * 0.5, lh: 80 };
    }

    const syncMode = getSyncDisplayMode(track.syncTier);
    const isIntro = activeIndex === -1;

    // Locate active word & active row across the track's grouped Lens rows
    let focusRowIdx = 0;
    let activeWordGlobalIdx = -1;
    let focusWordGlobalIdx = 0;
    if (!isIntro) {
      let found = false;
      for (let ri = 0; ri < rows.length; ri++) {
        for (const item of rows[ri].words) {
          if (adjustedMs >= item.word.startMs && adjustedMs < item.word.endMs) {
            focusRowIdx = ri;
            activeWordGlobalIdx = item.globalIndex;
            focusWordGlobalIdx = item.globalIndex;
            found = true;
            break;
          }
          if (adjustedMs >= item.word.startMs) {
            focusRowIdx = ri;
            focusWordGlobalIdx = item.globalIndex;
          }
        }
        if (found) break;
      }
    }

    // Smooth upward glide (snap instantly on track change or large scrub jump)
    if (
      this.lensScrollTrackId !== track.id ||
      Math.abs(focusRowIdx - this.lensScrollFloat) > 5
    ) {
      this.lensScrollTrackId = track.id;
      this.lensScrollFloat = focusRowIdx;
    } else {
      const followRate = this.reducedMotion ? 1 : 1 - Math.exp(-dt * 10.5);
      this.lensScrollFloat += (focusRowIdx - this.lensScrollFloat) * followRate;
    }

    // Select at most 6 WORDS total centered around the smooth scroll row
    const counts = rows.map((r) => r.words.length);
    const win = selectLensWindowRows(counts, this.lensScrollFloat, 6);
    const visibleRows = rows.slice(win.start, win.end);

    // ~140% larger focal typography so the active row commands the stage like Image 1
    const baseFocal =
      Math.max(66, Math.min(208, Math.min(w * 0.18, h * 0.285))) *
      Math.max(0.75, Math.min(1.25, settings.manualWordScale));

    const centerX = w * 0.5;
    const centerY = h * 0.485;

    // Luminous periwinkle/ice-blue accent blended harmoniously with cover art (matches Image 1)
    const [cr, cg, cb] = this.coverTheme.rgb;
    const lr = Math.round(cr * 0.42 + 126 * 0.58);
    const lg = Math.round(cg * 0.42 + 167 * 0.58);
    const lb = Math.round(cb * 0.42 + 255 * 0.58);
    const accentHex = `rgb(${lr}, ${lg}, ${lb})`;

    // Sort back-to-front so blurred rows stay cleanly behind the sharp focal row
    const orderedRows = [...visibleRows].sort(
      (a, b) =>
        Math.abs(b.rowIndex - this.lensScrollFloat) -
        Math.abs(a.rowIndex - this.lensScrollFloat)
    );

    let hasFrontier = false;
    let fx = centerX;
    let fy = centerY;
    let lh = baseFocal;

    for (const row of orderedRows) {
      const delta = row.rowIndex - this.lensScrollFloat;
      const slot = computeLensFlowSlot(delta, isIntro);
      if (slot.opacity <= 0.02) continue;

      const isPair = row.words.length === 2;
      // Give 2-word rows slightly balanced scale so both small words sit crisply side by side
      let fontSize = Math.max(20, baseFocal * slot.scale * (isPair ? 0.84 : 1.0));
      const gapRatio = 0.28;
      const maxAllowedW = w * 0.84;

      // Measure full row width and auto-fit cleanly inside 84% of viewport width
      const measureItemTotal = (it: (typeof row.words)[number], fs: number) => {
        const isBx = it.role === 'boxed';
        this.setFont(ctx, family, fs, isBx ? 900 : 800, isBx, -fs * 0.036);
        const tw = ctx.measureText(it.word.text).width;
        const gs = it.glyph ? fs * 0.62 : 0;
        const bp = isBx ? fs * 0.4 : 0;
        return { tw, gs, bp, total: tw + gs + bp };
      };

      const rawMetrics = row.words.map((it) => measureItemTotal(it, fontSize));
      const rawGap = isPair ? fontSize * gapRatio : 0;
      const rawRowW = rawMetrics.reduce((s, m) => s + m.total, 0) + rawGap;
      if (rawRowW > maxAllowedW) {
        fontSize = Math.max(18, fontSize * (maxAllowedW / Math.max(1, rawRowW)));
      }
      this.clearLetterSpacing(ctx);

      const metrics = row.words.map((it) => measureItemTotal(it, fontSize));
      this.clearLetterSpacing(ctx);
      const gap = isPair ? fontSize * gapRatio : 0;
      const rowTotalW = metrics.reduce((s, m) => s + m.total, 0) + gap;
      const drawY = centerY + slot.offsetYRatio * baseFocal;
      const isRowPast = delta < 0;

      let cursorX = centerX - rowTotalW * 0.5;
      for (let wi = 0; wi < row.words.length; wi++) {
        const item = row.words[wi];
        const m = metrics[wi];
        const slotCenterX = cursorX + m.total * 0.5;
        cursorX += m.total + gap;

        const isWordFocused =
          !isIntro &&
          syncMode !== 'line' &&
          (activeWordGlobalIdx >= 0
            ? item.globalIndex === activeWordGlobalIdx
            : item.globalIndex === focusWordGlobalIdx);

        // Determine per-word blur:
        // - Non-active rows: strong unmistakable bokeh blur from `slot.blurPx`
        // - 2-word active row: non-current sibling word (before OR after active word) gets clear soft blur!
        const isSiblingBlurred =
          !isIntro && syncMode !== 'line' && isPair && slot.blurPx < 0.5 && !isWordFocused;
        const wordBlurPx = isSiblingBlurred ? 3.8 : slot.blurPx;
        const wordCaOffset = isSiblingBlurred ? 1.4 : slot.caOffset;
        const wordOpacity = isSiblingBlurred ? 0.58 : slot.opacity;
        const wordIsPast = isRowPast || item.globalIndex < (activeWordGlobalIdx >= 0 ? activeWordGlobalIdx : focusWordGlobalIdx);

        // FAST PATH: Cached blurred offscreen sprite for EVERY word before/after the active word
        if (wordBlurPx >= 0.45) {
          const blurQuant = Math.max(1.0, Math.round(wordBlurPx * 2) / 2);
          const sp = this.getLensFlowSprite(
            item.word.text,
            item.role,
            item.glyph,
            fontSize,
            family,
            blurQuant,
            wordCaOffset,
            wordIsPast,
            [lr, lg, lb]
          );
          ctx.save();
          ctx.globalAlpha = wordOpacity;
          ctx.drawImage(
            sp.canvas,
            slotCenterX - sp.anchorX,
            drawY - sp.anchorY,
            sp.drawW,
            sp.drawH
          );
          ctx.restore();
          continue;
        }

        // SHARP FOCAL PATH: Render active word directly at crisp native DPR with exact syllable/word highlight
        const isBoxed = item.role === 'boxed';
        const weight = isBoxed ? 900 : 800;
        const italic = isBoxed;
        const finalLs = -fontSize * 0.036;
        this.setFont(ctx, family, fontSize, weight, italic, finalLs);
        ctx.textAlign = 'left';
        const textW = m.tw;
        const glyphSpace = m.gs;
        const badgePadX = isBoxed ? fontSize * 0.2 : 0;
        const glyphOnLeft = Boolean(item.glyph && !isBoxed);
        const leftX = slotCenterX - m.total * 0.5;
        const wordX = leftX + (glyphOnLeft ? glyphSpace : 0) + badgePadX;
        const baselineY = drawY + fontSize * 0.34;

        const wState = computeWordState(item.word, adjustedMs);
        const lineState = computeLineState(item.line, adjustedMs);
        const isActWord =
          !isIntro && (syncMode === 'line' ? lineState.state === 'active' : wState.state === 'active');

        ctx.save();
        ctx.globalAlpha = wordOpacity;

        if (isActWord && !isBoxed) {
          ctx.save();
          ctx.shadowColor = `rgba(${lr}, ${lg}, ${lb}, 0.36)`;
          ctx.shadowBlur = Math.max(18, fontSize * 0.2);
          ctx.fillStyle = `rgba(${lr}, ${lg}, ${lb}, 0.25)`;
          ctx.fillText(item.word.text, wordX, baselineY);
          ctx.restore();
        }

        if (isBoxed) {
          ctx.save();
          ctx.translate(wordX + textW * 0.5, drawY);
          ctx.rotate(0.024);
          ctx.transform(1, 0, -0.05, 1, 0, 0);
          if (isActWord) {
            ctx.shadowColor = `rgba(${lr}, ${lg}, ${lb}, 0.52)`;
            ctx.shadowBlur = 24;
          }
          ctx.fillStyle = accentHex;
          drawRoundedRect(
            ctx,
            -textW * 0.5 - badgePadX,
            -fontSize * 0.52,
            textW + badgePadX * 2,
            fontSize * 1.06,
            Math.max(6, fontSize * 0.08)
          );
          ctx.fill();
          ctx.shadowBlur = 0;

          const localLeft = -textW * 0.5;
          if (!isIntro && syncMode === 'syllable' && item.word.syllables.length > 0) {
            const sWidths = item.word.syllables.map((s) =>
              Math.max(1, ctx.measureText(s.text).width)
            );
            const sSum = sWidths.reduce((a, b) => a + b, 0) || 1;
            const lastSi = item.word.syllables.length - 1;
            let sx = localLeft;
            for (let si = 0; si < item.word.syllables.length; si++) {
              const s = item.word.syllables[si];
              const sw = (sWidths[si] / sSum) * textW;
              const sState = computeSyllableState(s, adjustedMs);
              const padL = si === 0 ? 3 : 0;
              const padR = si === lastSi ? 3 : 0;

              if (sState.state === 'active') {
                ctx.fillStyle = 'rgba(255, 255, 255, 0.48)';
                drawRoundedRect(
                  ctx,
                  sx - (si === 0 ? 2 : 0),
                  -fontSize * 0.44,
                  sw + (si === 0 ? 2 : 0) + (si === lastSi ? 2 : 0),
                  fontSize * 0.92,
                  Math.max(4, fontSize * 0.07)
                );
                ctx.fill();
                ctx.fillStyle = '#050814';
                ctx.fillRect(sx, fontSize * 0.4, sw, Math.max(3, fontSize * 0.055));

                hasFrontier = true;
                fx = wordX + textW * 0.5 + sx + sw * sState.progress;
                fy = baselineY;
                lh = fontSize;
              }
              ctx.save();
              ctx.beginPath();
              ctx.rect(sx - padL, -fontSize * 0.65, sw + padL + padR, fontSize * 1.35);
              ctx.clip();
              ctx.fillStyle = sState.state === 'upcoming' ? 'rgba(5, 8, 20, 0.36)' : '#050814';
              ctx.fillText(item.word.text, localLeft, fontSize * 0.34);
              ctx.restore();
              sx += sw;
            }
          } else {
            if (!isIntro && syncMode === 'word' && isActWord) {
              ctx.fillStyle = 'rgba(255, 255, 255, 0.46)';
              drawRoundedRect(
                ctx,
                localLeft - 4,
                -fontSize * 0.44,
                textW + 8,
                fontSize * 0.92,
                Math.max(5, fontSize * 0.08)
              );
              ctx.fill();
              ctx.fillStyle = '#050814';
              ctx.fillRect(localLeft, fontSize * 0.4, textW, Math.max(3, fontSize * 0.055));
              hasFrontier = true;
              fx = wordX + textW * wState.progress;
              fy = baselineY;
              lh = fontSize;
            }
            ctx.fillStyle =
              !isIntro && syncMode === 'word' && wState.state === 'upcoming'
                ? 'rgba(5, 8, 20, 0.38)'
                : '#050814';
            ctx.fillText(item.word.text, localLeft, fontSize * 0.34);
          }
          ctx.restore();

          if (item.glyph) {
            drawWordGlyph(
              ctx,
              item.glyph,
              wordX + textW + badgePadX + fontSize * 0.38,
              drawY,
              fontSize * 0.3,
              accentHex,
              '#040712'
            );
          }
        } else {
          // Non-boxed commanding focal word (or active word inside a 2-word row)
          if (!isIntro && syncMode === 'syllable' && item.word.syllables.length > 0) {
            const sWidths = item.word.syllables.map((s) =>
              Math.max(1, ctx.measureText(s.text).width)
            );
            const sSum = sWidths.reduce((a, b) => a + b, 0) || 1;
            const lastSi = item.word.syllables.length - 1;
            let sx = wordX;

            ctx.fillStyle = `rgba(${lr}, ${lg}, ${lb}, 0.52)`;
            ctx.fillText(item.word.text, wordX, baselineY);

            for (let si = 0; si < item.word.syllables.length; si++) {
              const s = item.word.syllables[si];
              const sw = (sWidths[si] / sSum) * textW;
              const sState = computeSyllableState(s, adjustedMs);
              if (sState.state === 'upcoming') {
                sx += sw;
                continue;
              }
              const padL = si === 0 ? 4 : 0;
              const padR = si === lastSi ? 4 : 0;

              if (sState.state === 'active') {
                ctx.save();
                ctx.fillStyle = `rgba(${lr}, ${lg}, ${lb}, 0.28)`;
                drawRoundedRect(
                  ctx,
                  sx - (si === 0 ? 3 : 0),
                  baselineY - fontSize * 0.88,
                  sw + (si === 0 ? 3 : 0) + (si === lastSi ? 3 : 0),
                  fontSize * 1.06,
                  Math.max(6, fontSize * 0.1)
                );
                ctx.fill();

                ctx.save();
                ctx.beginPath();
                ctx.rect(sx - padL, baselineY - fontSize * 1.15, sw + padL + padR, fontSize * 1.55);
                ctx.clip();
                ctx.shadowColor = accentHex;
                ctx.shadowBlur = Math.max(14, fontSize * 0.16);
                ctx.fillStyle = '#FFFFFF';
                ctx.fillText(item.word.text, wordX, baselineY);
                ctx.restore();

                const uH = Math.max(3, fontSize * 0.048);
                ctx.shadowColor = accentHex;
                ctx.shadowBlur = 12;
                ctx.fillStyle = '#FFFFFF';
                drawRoundedRect(ctx, sx, baselineY + Math.max(6, fontSize * 0.1), sw, uH, uH * 0.5);
                ctx.fill();
                ctx.restore();

                hasFrontier = true;
                fx = sx + sw * sState.progress;
                fy = baselineY;
                lh = fontSize;
              } else {
                ctx.save();
                ctx.beginPath();
                ctx.rect(sx - padL, baselineY - fontSize * 1.15, sw + padL + padR, fontSize * 1.55);
                ctx.clip();
                ctx.fillStyle = accentHex;
                ctx.fillText(item.word.text, wordX, baselineY);
                ctx.restore();
              }
              sx += sw;
            }
          } else if (!isIntro && syncMode === 'word') {
            if (wState.state === 'active') {
              ctx.save();
              ctx.fillStyle = `rgba(${lr}, ${lg}, ${lb}, 0.24)`;
              drawRoundedRect(
                ctx,
                wordX - 6,
                baselineY - fontSize * 0.88,
                textW + 12,
                fontSize * 1.06,
                Math.max(8, fontSize * 0.11)
              );
              ctx.fill();

              ctx.shadowColor = accentHex;
              ctx.shadowBlur = Math.max(14, fontSize * 0.16);
              const grad = ctx.createLinearGradient(0, baselineY - fontSize * 0.88, 0, baselineY + fontSize * 0.12);
              grad.addColorStop(0, '#FFFFFF');
              grad.addColorStop(0.55, '#DCEBFF');
              grad.addColorStop(1, accentHex);
              ctx.fillStyle = grad;
              ctx.fillText(item.word.text, wordX, baselineY);

              const uH = Math.max(3, fontSize * 0.048);
              ctx.shadowBlur = 12;
              ctx.fillStyle = '#FFFFFF';
              drawRoundedRect(ctx, wordX, baselineY + Math.max(6, fontSize * 0.1), textW, uH, uH * 0.5);
              ctx.fill();
              ctx.restore();

              hasFrontier = true;
              fx = wordX + textW * wState.progress;
              fy = baselineY;
              lh = fontSize;
            } else {
              ctx.fillStyle =
                wState.state === 'past' ? accentHex : `rgba(${lr}, ${lg}, ${lb}, 0.48)`;
              ctx.fillText(item.word.text, wordX, baselineY);
            }
          } else {
            ctx.fillStyle = isActWord || isIntro ? accentHex : `rgba(${lr}, ${lg}, ${lb}, 0.62)`;
            ctx.fillText(item.word.text, wordX, baselineY);
          }

          if (item.glyph) {
            drawWordGlyph(
              ctx,
              item.glyph,
              leftX + fontSize * 0.24,
              drawY - fontSize * 0.02,
              fontSize * 0.34,
              accentHex,
              '#040712'
            );
          }
        }

        ctx.restore();
        this.clearLetterSpacing(ctx);
      }
    }

    return { hasFrontier, fx, fy, lh };
  }

  /**
   * Layout 1 (Poster): Multi-line square poster with editorial typography.
   */
  private renderSquarePoster(
    ctx: CanvasRenderingContext2D,
    track: SongTrack,
    line: LyricLine,
    activeIndex: number,
    adjustedMs: number,
    nowSec: number,
    audio: AudioMetrics,
    settings: VisualSettings,
    family: string,
    w: number,
    h: number,
    isLensMode: boolean
  ): {
    hasFrontier: boolean;
    fx: number;
    fy: number;
    lh: number;
    activeWordBox: PosterWordBox | null;
  } {
    const syncMode = getSyncDisplayMode(track.syncTier);
    const isIntro = activeIndex === -1;
    const centerX = w * 0.5;
    const centerY = h * 0.48;
    const boxSize = Math.max(260, Math.min(w * 0.68, h * 0.58, 600));

    // Memoize layout so we run 0 measureText calls/frame while a line plays
    const sqKey = `${track.id}|${line.index}|${line.text}|${w}x${h}|${isLensMode ? 1 : 0}|${family}|${settings.manualWordScale.toFixed(2)}`;
    let layout = this.cachedSquareLayout;
    if (!layout || sqKey !== this.cachedSquareKey) {
      this.cachedSquareKey = sqKey;
      layout = computeSquareWordLayout(
        line,
        centerX,
        centerY,
        boxSize,
        isLensMode,
        settings.manualWordScale,
        (text, fontSize, weight, italic, letterSpacing) => {
          this.setFont(ctx, family, fontSize, weight, italic, letterSpacing);
          const m = ctx.measureText(text).width;
          this.clearLetterSpacing(ctx);
          return m;
        }
      );
      this.cachedSquareLayout = layout;
    }

    // Persistent frosted acrylic album art + song name badge above the Poster frame (stays rock-steady)
    const badgeY = Math.max(20, Math.min(layout.bounds.y - 82, h * 0.14));
    this.drawAcrylicTrackBadge(
      ctx,
      track,
      centerX,
      badgeY,
      Math.min(420, w - 96),
      family,
      'center',
      h < 680
    );

    // Subtle section label (e.g., CHORUS) tucked neatly right under the badge when active
    if (!isIntro && line.isPeak && line.sectionLabel) {
      ctx.save();
      ctx.font = '600 11px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = this.coverTheme.softHex;
      ctx.globalAlpha = 0.82;
      const lblY = Math.min(layout.bounds.y - 12, badgeY + (h < 680 ? 70 : 78));
      ctx.fillText(line.sectionLabel, centerX, lblY);
      ctx.restore();
    }

    const beatScale = isLensMode || this.reducedMotion ? 1 : 1 + audio.beat * (line.isPeak ? 0.026 : 0.013);
    ctx.save();
    ctx.translate(centerX, centerY);
    ctx.scale(beatScale, beatScale);
    ctx.translate(-centerX, -centerY);

    // Determine currently active word index for Lens optical focus rack
    const activeWordIdx =
      !isIntro && syncMode !== 'line'
        ? resolveWordTimingIndices(line.words, adjustedMs).focusIdx
        : 0;

    let hasFrontier = false;
    let fx = centerX;
    let fy = centerY;
    let lh = 64;
    let activeWordBox: PosterWordBox | null = null;

    // In Lens mode, render back-to-front so blurred words stay behind the razor-sharp focused word
    const orderedWords = isLensMode && syncMode !== 'line'
      ? [...layout.words].sort(
          (a, b) =>
            Math.abs(b.wordIndex - activeWordIdx) - Math.abs(a.wordIndex - activeWordIdx)
        )
      : layout.words;

    const lensHalfW = Math.max(220, boxSize * 0.62);

    for (const box of orderedWords) {
      // In honest line-sync mode, keep the entire line sharp instead of fake word-by-word lens blurring
      const focus = isLensMode
        ? syncMode === 'line'
          ? { state: 'active' as const, blurPx: 0, opacity: 1, zLift: 0.45 }
          : computeWordLensFocus(box.wordIndex, activeWordIdx, isIntro)
        : null;
      if (box.wordIndex === activeWordIdx) {
        activeWordBox = box;
      }

      // FAST PATH: Blit pre-blurred offscreen word sprite through concave 3D perspective warp
      if (isLensMode && focus && !isIntro && focus.state !== 'active' && focus.blurPx > 0.1) {
        const blurQuant = Math.max(0.5, Math.round(focus.blurPx * 2) / 2);
        const sprite = this.getBlurredLensWordSprite(
          box,
          family,
          blurQuant,
          focus.state === 'past',
          isIntro
        );
        ctx.save();
        ctx.globalAlpha = focus.opacity;
        this.drawPerspective3DCanvas(
          ctx,
          sprite.canvas,
          sprite.drawX,
          sprite.drawY,
          sprite.drawW,
          sprite.drawH,
          centerX,
          centerY,
          lensHalfW
        );
        ctx.restore();
        continue;
      }

      if (isLensMode) {
        // Render sharp active/intro Lens word into a single reused scratch buffer and warp symmetrically in 3D
        const pad = Math.ceil(box.fontSize * 0.34 + 24);
        const extraRight = box.role === 'hero' && matchWordGlyph(box.text) ? box.fontSize * 1.05 : 0;
        const localW = Math.max(24, Math.ceil(box.width + extraRight + pad * 2));
        const localH = Math.max(24, Math.ceil(box.fontSize * 1.55 + pad * 2));
        const sScale = Math.min(2, Math.max(1, this.dpr));
        if (!this.activeWordScratch) {
          this.activeWordScratch = document.createElement('canvas');
        }
        const scratch = this.activeWordScratch;
        const reqW = Math.ceil(localW * sScale);
        const reqH = Math.ceil(localH * sScale);
        if (scratch.width !== reqW || scratch.height !== reqH) {
          scratch.width = reqW;
          scratch.height = reqH;
        }
        const sCtx = scratch.getContext('2d');
        if (sCtx) {
          sCtx.setTransform(1, 0, 0, 1, 0, 0);
          sCtx.clearRect(0, 0, reqW, reqH);
          sCtx.scale(sScale, sScale);
          const ox = box.x - pad;
          const oy = box.y - box.fontSize * 1.05 - pad * 0.65;
          sCtx.save();
          sCtx.translate(-ox, -oy);
          const res = this.drawWipedWordContent(
            sCtx,
            settings.mode,
            box,
            line,
            syncMode,
            family,
            adjustedMs,
            nowSec,
            audio.beat,
            settings.wipeIntensity,
            isIntro,
            true,
            focus
          );
          sCtx.restore();
          this.drawPerspective3DCanvas(
            ctx,
            scratch,
            ox,
            oy,
            localW,
            localH,
            centerX,
            centerY,
            lensHalfW
          );
          if (res.active) {
            const proj = this.projectLensPoint(res.frontierX, res.frontierY, centerX, centerY, lensHalfW);
            hasFrontier = true;
            fx = proj.x;
            fy = proj.y;
            lh = box.fontSize;
          }
          continue;
        }
      }

      const res = this.drawWipedWordContent(
        ctx,
        settings.mode,
        box,
        line,
        syncMode,
        family,
        adjustedMs,
        nowSec,
        audio.beat,
        settings.wipeIntensity,
        isIntro,
        isLensMode,
        focus
      );
      if (res.active) {
        hasFrontier = true;
        fx = res.frontierX;
        fy = res.frontierY;
        lh = box.fontSize;
      }
    }

    ctx.restore();
    return { hasFrontier, fx, fy, lh, activeWordBox: syncMode === 'line' ? null : activeWordBox };
  }

  /**
   * Layout 2: Aura Split (exact Image 2 `05 / 12` — Cover, player & scrolling synced lyrics side by side)
   */
  private renderAuraSplit(
    ctx: CanvasRenderingContext2D,
    track: SongTrack,
    activeIndex: number,
    adjustedMs: number,
    audio: AudioMetrics,
    dt: number,
    family: string,
    w: number,
    h: number,
    hidePlayer = false
  ): void {
    const isNarrow = w < 760;
    const coverSize = isNarrow
      ? Math.min(180, w * 0.42)
      : Math.min(310, Math.min(w * 0.26, h * 0.42));

    const coverX = isNarrow ? (w - coverSize) * 0.5 : Math.max(48, w * 0.14);
    const coverY = isNarrow ? 116 : h * 0.46 - coverSize * 0.54;

    if (!hidePlayer) {
      // 1. Floating Rounded Album Cover Card on Left
      ctx.save();
      const beatScale = 1 + (this.reducedMotion ? 0 : audio.beat * 0.018);
      ctx.translate(coverX + coverSize * 0.5, coverY + coverSize * 0.5);
      ctx.scale(beatScale, beatScale);
      ctx.translate(-(coverX + coverSize * 0.5), -(coverY + coverSize * 0.5));

      ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
      ctx.shadowBlur = 42;
      ctx.shadowOffsetY = 18;
      drawRoundedRect(ctx, coverX, coverY, coverSize, coverSize, Math.max(16, coverSize * 0.08));
      ctx.fillStyle = '#081226';
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;

      ctx.save();
      drawRoundedRect(ctx, coverX, coverY, coverSize, coverSize, Math.max(16, coverSize * 0.08));
      ctx.clip();
      if (this.coverImage) {
        ctx.drawImage(this.coverImage, coverX, coverY, coverSize, coverSize);
      } else if (this.blurredCover) {
        ctx.drawImage(this.blurredCover, coverX, coverY, coverSize, coverSize);
        // Clean vinyl artwork emblem fallback
        ctx.strokeStyle = 'rgba(255,255,255,0.16)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(coverX + coverSize * 0.5, coverY + coverSize * 0.5, coverSize * 0.28, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();

      // Subtle crisp glass rim around album cover
      drawRoundedRect(ctx, coverX, coverY, coverSize, coverSize, Math.max(16, coverSize * 0.08));
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();

      // Track title, artist & hairline progress bar right beneath the cover
      const metaY = coverY + coverSize + 26;
      const cx = coverX + coverSize * 0.5;
      ctx.save();
      ctx.textAlign = 'center';
      ctx.font = `700 ${Math.max(16, Math.round(coverSize * 0.068))}px ${family}`;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(track.title, cx, metaY, coverSize);

      ctx.font = `500 ${Math.max(12, Math.round(coverSize * 0.048))}px "Plus Jakarta Sans", system-ui, sans-serif`;
      ctx.fillStyle = 'rgba(226, 232, 240, 0.72)';
      ctx.fillText(track.artist, cx, metaY + 20, coverSize);

      // Hairline scrubber bar
      const barY = metaY + 38;
      const safeDur = Math.max(1000, track.durationMs);
      const pct = Math.max(0, Math.min(1, adjustedMs / safeDur));
      ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
      drawRoundedRect(ctx, coverX, barY, coverSize, 3, 2);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      drawRoundedRect(ctx, coverX, barY, Math.max(3, coverSize * pct), 3, 2);
      ctx.fill();

      ctx.font = '500 11px "JetBrains Mono", monospace';
      ctx.fillStyle = 'rgba(203, 213, 225, 0.6)';
      ctx.textAlign = 'left';
      ctx.fillText(formatTimeMs(adjustedMs), coverX, barY + 18);
      ctx.textAlign = 'right';
      ctx.fillText(`-${formatTimeMs(Math.max(0, safeDur - adjustedMs))}`, coverX + coverSize, barY + 18);
      ctx.restore();
    } else {
      // Wallpaper Mode: keep album art & song name gracefully visible as a frosted acrylic badge
      this.drawAcrylicTrackBadge(
        ctx,
        track,
        w * 0.5,
        Math.max(22, h * 0.065),
        Math.min(440, w - 96),
        family,
        'center',
        h < 680
      );
    }

    // 2. Vertically Scrolling Synced Lyrics Column (full-width centered when player is hidden in Wallpaper Mode)
    const targetIdx = Math.max(0, activeIndex);
    this.auraScrollY += (targetIdx - this.auraScrollY) * Math.min(1, dt * 6.5);

    const listX = hidePlayer
      ? w * 0.5
      : isNarrow
        ? 28
        : coverX + coverSize + Math.max(54, w * 0.065);
    const maxListW = hidePlayer
      ? Math.max(260, w * 0.82)
      : isNarrow
        ? w - 56
        : Math.max(260, w - listX - Math.max(48, w * 0.08));
    const anchorY = hidePlayer
      ? Math.max(h * 0.53, 180)
      : isNarrow
        ? coverY + coverSize + 135
        : h * 0.45;
    const rowStep = hidePlayer
      ? Math.max(56, Math.min(78, h * 0.088))
      : isNarrow
        ? 44
        : Math.max(48, Math.min(64, h * 0.072));
    const activeFont = hidePlayer
      ? Math.max(28, Math.min(48, h * 0.054))
      : isNarrow
        ? 22
        : Math.max(24, Math.min(34, h * 0.038));

    ctx.save();
    ctx.beginPath();
    if (hidePlayer) {
      const topClip = Math.max(96, h * 0.065 + 78);
      ctx.rect(0, topClip, w, Math.max(120, h - topClip - 52));
    } else {
      ctx.rect(
        listX - 24,
        isNarrow ? coverY + coverSize + 86 : 72,
        maxListW + 48,
        isNarrow ? h - (coverY + coverSize + 190) : h - 180
      );
    }
    ctx.clip();

    for (let i = 0; i < track.lines.length; i++) {
      const dist = i - this.auraScrollY;
      if (Math.abs(dist) > 5.5) continue;

      const line = track.lines[i];
      const y = anchorY + dist * rowStep;
      const absD = Math.abs(dist);
      const isCurrent = i === targetIdx;
      const isPast = i < targetIdx;
      // Asymmetric optical depth: already-played lines stay crisper & brighter than upcoming lines
      const alpha = isCurrent
        ? 1
        : isPast
          ? Math.max(0.32, 0.72 - absD * 0.1)
          : Math.max(0.12, 0.44 - absD * 0.1);
      const fSize = isCurrent ? activeFont : activeFont * Math.max(0.84, 0.94 - absD * 0.02);

      if (!isCurrent) {
        // Offscreen cached blurred sprite for inactive Aura lines (ZERO full-canvas ctx.filter!)
        const blurRaw = isPast
          ? Math.min(1.5, 0.3 + absD * 0.26)
          : Math.min(5.0, 2.0 + absD * 1.1);
        const blurQuant = Math.max(0.5, Math.round(blurRaw * 2) / 2);
        const sp = this.getBlurredAuraLineSprite(line.text, family, fSize, maxListW, blurQuant);
        const drawX = hidePlayer ? listX - sp.drawW * 0.5 : listX - sp.padX;
        const drawY = y - sp.padY - (Math.round(fSize * 2) / 2) * 0.95;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.drawImage(sp.canvas, drawX, drawY, sp.drawW, sp.drawH);
        ctx.restore();
        continue;
      }

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.textAlign = hidePlayer ? 'center' : 'left';
      this.setFont(ctx, family, fSize, 800, false, -fSize * 0.025);

      const syncMode = getSyncDisplayMode(track.syncTier);

      if ((syncMode === 'syllable' || syncMode === 'word') && line.words.length > 0) {
        // Memoize active Aura line token measurements so we run 0 measureText calls/frame while line holds
        const mKey = `${track.id}|${line.index}|${Math.round(fSize * 2)}|${family}|${Math.round(maxListW)}`;
        let meas = this.auraActiveCache.get(mKey);
        if (!meas) {
          if (this.auraActiveCache.size >= 24) {
            const oldest = this.auraActiveCache.keys().next().value;
            if (oldest) this.auraActiveCache.delete(oldest);
          }
          const spaceRaw = Math.max(6, ctx.measureText(' ').width);
          const rawWordW = line.words.map((wd) => ctx.measureText(wd.text).width);
          const rawLineW =
            rawWordW.reduce((s, mw) => s + mw, 0) + Math.max(0, line.words.length - 1) * spaceRaw;
          const fitScale = rawLineW > maxListW ? maxListW / rawLineW : 1;
          const renderFont = fSize * fitScale;
          this.setFont(ctx, family, renderFont, 800, false, -renderFont * 0.025);
          const spaceW = Math.max(5, ctx.measureText(' ').width);
          const words = line.words.map((wd) => {
            const width = ctx.measureText(wd.text).width;
            const syllWidths = wd.syllables.map((sy) => Math.max(1, ctx.measureText(sy.text).width));
            return { width, syllWidths };
          });
          meas = { renderFont, spaceW, rawLineW, fitScale, words };
          this.auraActiveCache.set(mKey, meas);
        } else {
          this.setFont(ctx, family, meas.renderFont, 800, false, -meas.renderFont * 0.025);
        }

        const { renderFont, spaceW, rawLineW, fitScale, words: wordMetrics } = meas;
        let curX = hidePlayer ? listX - rawLineW * fitScale * 0.5 : listX;
        ctx.textAlign = 'left';

        for (let wi = 0; wi < line.words.length; wi++) {
          const wd = line.words[wi];
          const wWidth = wordMetrics[wi].width;

          if (syncMode === 'syllable' && wd.syllables.length > 0) {
            // Preserve exact font kerning by clipping full word text to each syllable's exact span
            const sWidths = wordMetrics[wi].syllWidths;
            const sSum = sWidths.reduce((a, b) => a + b, 0) || 1;
            const lastSi = wd.syllables.length - 1;
            let sx = curX;

            for (let si = 0; si < wd.syllables.length; si++) {
              const sy = wd.syllables[si];
              const sw = (sWidths[si] / sSum) * wWidth;
              const sState = computeSyllableState(sy, adjustedMs);
              const padL = si === 0 ? 3 : 0;
              const padR = si === lastSi ? 3 : 0;

              if (sState.state === 'active') {
                const liftY = this.reducedMotion ? 0 : -sState.pulse * 2.2;
                ctx.save();
                // Tight luminous cover-adaptive pill strictly behind the exact active syllable
                ctx.fillStyle = this.coverTheme.glowRgba(0.30 + sState.pulse * 0.14);
                drawRoundedRect(
                  ctx,
                  sx - (si === 0 ? 2 : 0),
                  y - renderFont * 0.86 + liftY,
                  sw + (si === 0 ? 2 : 0) + (si === lastSi ? 2 : 0),
                  renderFont * 1.12,
                  Math.max(5, renderFont * 0.16)
                );
                ctx.fill();

                ctx.save();
                ctx.beginPath();
                ctx.rect(sx - padL, y - renderFont * 1.15, sw + padL + padR, renderFont * 1.55);
                ctx.clip();
                ctx.shadowColor = this.coverTheme.softHex;
                ctx.shadowBlur = 14;
                ctx.fillStyle = '#FFFFFF';
                ctx.fillText(wd.text, curX, y + liftY);
                ctx.restore();

                // Razor-sharp glowing accent underline directly under the exact active syllable
                ctx.shadowColor = this.coverTheme.softHex;
                ctx.shadowBlur = 10;
                ctx.fillStyle = this.coverTheme.softHex;
                drawRoundedRect(
                  ctx,
                  sx,
                  y + renderFont * 0.24 + liftY,
                  sw,
                  Math.max(2.5, renderFont * 0.085),
                  2
                );
                ctx.fill();
                ctx.restore();
              } else {
                ctx.save();
                ctx.beginPath();
                ctx.rect(sx - padL, y - renderFont * 1.15, sw + padL + padR, renderFont * 1.55);
                ctx.clip();
                ctx.fillStyle =
                  sState.state === 'past'
                    ? '#FFFFFF'
                    : 'rgba(226, 232, 240, 0.34)';
                ctx.fillText(wd.text, curX, y);
                ctx.restore();
              }
              sx += sw;
            }
          } else {
            // Exact word sync: highlight whole word cleanly with zero mid-word breaks
            const wState = computeWordState(wd, adjustedMs);
            if (wState.state === 'active') {
              const liftY = this.reducedMotion ? 0 : -wState.pulse * 2.0;
              ctx.save();
              ctx.fillStyle = this.coverTheme.glowRgba(0.26 + wState.pulse * 0.12);
              drawRoundedRect(
                ctx,
                curX - 3,
                y - renderFont * 0.86 + liftY,
                wWidth + 6,
                renderFont * 1.12,
                Math.max(6, renderFont * 0.18)
              );
              ctx.fill();

              ctx.shadowColor = this.coverTheme.softHex;
              ctx.shadowBlur = 14;
              ctx.fillStyle = '#FFFFFF';
              ctx.fillText(wd.text, curX, y + liftY);

              ctx.shadowBlur = 10;
              ctx.fillStyle = this.coverTheme.softHex;
              drawRoundedRect(
                ctx,
                curX,
                y + renderFont * 0.24 + liftY,
                wWidth,
                Math.max(2.5, renderFont * 0.08),
                2
              );
              ctx.fill();
              ctx.restore();
            } else {
              ctx.fillStyle =
                wState.state === 'past'
                  ? '#FFFFFF'
                  : 'rgba(226, 232, 240, 0.34)';
              ctx.fillText(wd.text, curX, y);
            }
          }

          curX += wWidth + spaceW;
        }
      } else {
        // Line sync (or inactive lines): clean full-line rendering
        ctx.fillStyle = isCurrent ? '#FFFFFF' : 'rgba(226, 232, 240, 0.9)';
        ctx.fillText(line.text, listX, y, maxListW);

        // Subtle luminous accent underline on active line
        if (isCurrent) {
          const lPct = computeLineState(line, adjustedMs).progress;
          const tw = Math.min(maxListW, ctx.measureText(line.text).width);
          ctx.fillStyle = this.coverTheme.softHex;
          ctx.globalAlpha = 0.72;
          const barLeft = hidePlayer ? listX - tw * 0.5 : listX;
          ctx.fillRect(barLeft, y + 10, tw * lPct, 2);
        }
      }

      if (this.supportsFilter) {
        ctx.filter = 'none';
      }
      this.clearLetterSpacing(ctx);
      ctx.restore();
    }
    ctx.restore();
  }

  /**
   * Layout 3: Constellation Words (exact Image 3 `06 / 12` — Words plotted as connected stars!)
   */
  private spawnConstellationBurst(x: number, y: number, color: string, isBig: boolean): void {
    if (this.reducedMotion) return;
    this.constellationPulses.push({
      x,
      y,
      radius: isBig ? 8 : 5,
      maxRadius: isBig ? 96 : 52,
      life: 0,
      maxLife: isBig ? 0.72 : 0.45,
      color,
      lineWidth: isBig ? 2.1 : 1.3,
    });
    const count = isBig ? 14 : 6;
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.25;
      const spd = (isBig ? 75 : 42) + Math.random() * (isBig ? 90 : 48);
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * spd,
        vy: Math.sin(angle) * spd,
        size: (isBig ? 2.8 : 1.9) + Math.random() * 1.4,
        life: 0,
        maxLife: 0.42 + Math.random() * 0.34,
        kind: 'starburst',
        hue: this.coverTheme.hue,
        alpha: isBig ? 0.92 : 0.72,
        seed: Math.random() * 100,
      });
    }
  }

  private drawConstellationSnapshot(
    ctx: CanvasRenderingContext2D,
    nodes: ConstellationWordNode[],
    line: LyricLine,
    syncMode: SyncDisplayMode,
    family: string,
    adjustedMs: number,
    nowSec: number,
    beat: number,
    color: string,
    envAlpha: number,
    driftY: number,
    scale: number,
    threadProgress: number,
    elapsedInLineSec: number,
    isOutgoing: boolean,
    isIntro: boolean,
    activeWordIdx: number,
    focusWordIdx: number,
    w: number,
    h: number
  ): void {
    if (nodes.length === 0 || envAlpha <= 0.01) return;

    ctx.save();
    ctx.globalAlpha = envAlpha;
    ctx.translate(w * 0.5, h * 0.48 + driftY);
    ctx.scale(scale, scale);
    ctx.translate(-w * 0.5, -h * 0.48);

    const getStarAccent = () => {
      const [cr, cg, cb] = this.coverTheme.rgb;
      const sr = Math.round(cr * 0.35 + 126 * 0.65);
      const sg = Math.round(cg * 0.35 + 167 * 0.65);
      const sb = Math.round(cb * 0.35 + 255 * 0.65);
      return { rgb: [sr, sg, sb] as [number, number, number], hex: `rgb(${sr}, ${sg}, ${sb})` };
    };
    const starAccent = getStarAccent();
    const chartEdges = isOutgoing
      ? (this.outgoingConstellation?.edges ?? computeConstellationEdges(nodes))
      : this.cachedConstellationEdges.length > 0
        ? this.cachedConstellationEdges
        : computeConstellationEdges(nodes);

    // 1. Hairline astronomical constellation threads (primary singing chain + delicate triangulation chords)
    const totalSegments = Math.max(1, nodes.length - 1);
    for (const edge of chartEdges) {
      const prev = nodes[edge.from];
      const cur = nodes[edge.to];
      if (!prev || !cur) continue;
      const segOrder = edge.isPrimary ? edge.to - 1 : Math.min(totalSegments - 1, edge.to - 1);
      const segProgress = isOutgoing
        ? 1
        : Math.max(0, Math.min(1, threadProgress * totalSegments - segOrder));
      if (segProgress <= 0.01) continue;

      const endX = prev.starX + (cur.starX - prev.starX) * segProgress;
      const endY = prev.starY + (cur.starY - prev.starY) * segProgress;
      const isLit = !isIntro && (syncMode === 'line' || edge.to <= focusWordIdx);

      ctx.save();
      ctx.strokeStyle = isLit
        ? `rgba(${starAccent.rgb[0]}, ${starAccent.rgb[1]}, ${starAccent.rgb[2]}, ${edge.isPrimary ? 0.78 : 0.44})`
        : `rgba(${starAccent.rgb[0]}, ${starAccent.rgb[1]}, ${starAccent.rgb[2]}, ${edge.isPrimary ? 0.48 : 0.28})`;
      ctx.lineWidth = edge.isPrimary ? (isLit ? 1.35 : 1.05) : 0.9;
      ctx.beginPath();
      ctx.moveTo(prev.starX, prev.starY);
      ctx.lineTo(endX, endY);
      ctx.stroke();

      // Delicate travelling comet pulse along active primary edge
      if (
        edge.isPrimary &&
        !isOutgoing &&
        !isIntro &&
        syncMode !== 'line' &&
        activeWordIdx >= 0 &&
        edge.to === activeWordIdx &&
        !this.reducedMotion
      ) {
        const wSpan = Math.max(80, cur.word.endMs - cur.word.startMs);
        const travel = Math.max(0, Math.min(1, (adjustedMs - (prev.word.endMs - 140)) / (wSpan * 0.72)));
        const cx = prev.starX + (cur.starX - prev.starX) * travel;
        const cy = prev.starY + (cur.starY - prev.starY) * travel;
        const tailT = Math.max(0, travel - 0.28);
        const tx = prev.starX + (cur.starX - prev.starX) * tailT;
        const ty = prev.starY + (cur.starY - prev.starY) * tailT;

        ctx.globalCompositeOperation = 'lighter';
        const grad = ctx.createLinearGradient(tx, ty, cx, cy);
        grad.addColorStop(0, 'rgba(255,255,255,0)');
        grad.addColorStop(1, '#FFFFFF');
        ctx.strokeStyle = grad;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(cx, cy);
        ctx.stroke();

        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(cx, cy, 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // 2. Plot crisp flat astronomical star flares & tight-tracked labels (Image 2 aesthetic)
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      const reveal = isOutgoing
        ? { alpha: 1, scale: 1, offsetY: 0 }
        : computeStarReveal(elapsedInLineSec, i, nodes.length);
      if (reveal.alpha <= 0.01) continue;

      const isActive =
        !isIntro && (syncMode === 'line' ? true : activeWordIdx >= 0 && node.wordIndex === activeWordIdx);
      const isLit =
        !isIntro &&
        (syncMode === 'line' ||
          (activeWordIdx >= 0 ? node.wordIndex < activeWordIdx : node.wordIndex <= focusWordIdx && adjustedMs >= node.word.endMs));
      const starColor = isActive || isLit ? starAccent.hex : `rgba(${starAccent.rgb[0]}, ${starAccent.rgb[1]}, ${starAccent.rgb[2]}, 0.72)`;
      const sy = node.starY + reveal.offsetY;

      ctx.save();
      ctx.globalAlpha = envAlpha * reveal.alpha;
      ctx.translate(node.starX, sy);
      ctx.scale(reveal.scale, reveal.scale);
      ctx.translate(-node.starX, -sy);

      drawStarFlare(
        ctx,
        node.starX,
        sy,
        node.role === 'hero' ? 10.5 : isActive ? 9.5 : 6.2,
        starColor,
        isActive && !isOutgoing && (syncMode !== 'line' || node.wordIndex === 0),
        nowSec,
        beat
      );

      ctx.save();
      ctx.textAlign = 'center';
      this.setFont(
        ctx,
        family,
        node.fontSize,
        node.fontWeight,
        false,
        -node.fontSize * 0.036
      );
      ctx.shadowColor = isActive ? `rgba(${starAccent.rgb[0]}, ${starAccent.rgb[1]}, ${starAccent.rgb[2]}, 0.42)` : 'rgba(0, 0, 0, 0.75)';
      ctx.shadowBlur = isActive ? 10 : 4;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;

      const ly = node.labelY + reveal.offsetY;

      if (!isOutgoing && !isIntro && syncMode === 'syllable' && isActive && node.word.syllables.length > 0) {
        // Exact syllable-level highlight right on the constellation star label (works for 1+ syllables, preserves kerning)
        const fullW = ctx.measureText(node.text).width;
        const sWidths = node.word.syllables.map((s) => Math.max(1, ctx.measureText(s.text).width));
        const sSum = sWidths.reduce((a, b) => a + b, 0) || 1;
        const labelLeft = node.labelX - fullW * 0.5;
        const lastSi = node.word.syllables.length - 1;
        let sx = labelLeft;
        ctx.textAlign = 'left';
        for (let si = 0; si < node.word.syllables.length; si++) {
          const s = node.word.syllables[si];
          const sw = (sWidths[si] / sSum) * fullW;
          const sState = computeSyllableState(s, adjustedMs);
          const padL = si === 0 ? 3 : 0;
          const padR = si === lastSi ? 3 : 0;

          if (sState.state === 'active') {
            const liftY = this.reducedMotion ? 0 : -sState.pulse * 2.0;
            ctx.save();
            ctx.shadowBlur = 0;
            ctx.shadowOffsetX = 0;
            ctx.shadowOffsetY = 0;
            ctx.fillStyle = this.coverTheme.glowRgba(0.32 + sState.pulse * 0.14);
            drawRoundedRect(
              ctx,
              sx - (si === 0 ? 3 : 0),
              ly - node.fontSize * 0.86 + liftY,
              sw + (si === 0 ? 3 : 0) + (si === lastSi ? 3 : 0),
              node.fontSize * 1.12,
              Math.max(4, node.fontSize * 0.16)
            );
            ctx.fill();

            ctx.save();
            ctx.beginPath();
            ctx.rect(sx - padL, ly - node.fontSize * 1.15, sw + padL + padR, node.fontSize * 1.55);
            ctx.clip();
            ctx.shadowColor = color;
            ctx.shadowBlur = 14;
            ctx.fillStyle = '#FFFFFF';
            ctx.fillText(node.text, labelLeft, ly + liftY);
            ctx.restore();

            ctx.shadowColor = color;
            ctx.shadowBlur = 10;
            ctx.fillStyle = color;
            drawRoundedRect(
              ctx,
              sx,
              ly + Math.max(4, node.fontSize * 0.12) + liftY,
              sw,
              Math.max(2.4, node.fontSize * 0.08),
              2
            );
            ctx.fill();
            ctx.restore();
          } else {
            ctx.save();
            ctx.beginPath();
            ctx.rect(sx - padL, ly - node.fontSize * 1.15, sw + padL + padR, node.fontSize * 1.55);
            ctx.clip();
            ctx.fillStyle =
              sState.state === 'past' ? '#FFFFFF' : 'rgba(226, 232, 240, 0.34)';
            ctx.fillText(node.text, labelLeft, ly);
            ctx.restore();
          }
          sx += sw;
        }
      } else if (!isOutgoing && !isIntro && syncMode === 'word' && isActive) {
        // Exact word-level highlight pill + crisp underline on the active constellation star
        const fullW = ctx.measureText(node.text).width;
        const labelLeft = node.labelX - fullW * 0.5;
        const wState = computeWordState(node.word, adjustedMs);
        const liftY = this.reducedMotion ? 0 : -wState.pulse * 2.0;

        ctx.save();
        ctx.shadowBlur = 0;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 0;
        ctx.fillStyle = this.coverTheme.glowRgba(0.28 + wState.pulse * 0.12);
        drawRoundedRect(
          ctx,
          labelLeft - 4,
          ly - node.fontSize * 0.86 + liftY,
          fullW + 8,
          node.fontSize * 1.12,
          Math.max(5, node.fontSize * 0.18)
        );
        ctx.fill();

        ctx.shadowColor = color;
        ctx.shadowBlur = 14;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(node.text, node.labelX, ly + liftY);

        ctx.shadowBlur = 10;
        ctx.fillStyle = color;
        drawRoundedRect(
          ctx,
          labelLeft,
          ly + Math.max(4, node.fontSize * 0.12) + liftY,
          fullW,
          Math.max(2.4, node.fontSize * 0.08),
          2
        );
        ctx.fill();
        ctx.restore();
      } else {
        if (isActive) {
          ctx.fillStyle = starAccent.hex;
        } else if (isLit || isIntro) {
          ctx.fillStyle =
            syncMode === 'line'
              ? starAccent.hex
              : `rgba(${starAccent.rgb[0]}, ${starAccent.rgb[1]}, ${starAccent.rgb[2]}, 0.9)`;
        } else {
          ctx.fillStyle = `rgba(${starAccent.rgb[0]}, ${starAccent.rgb[1]}, ${starAccent.rgb[2]}, 0.56)`;
        }
        ctx.fillText(node.text, node.labelX, ly);
      }

      this.clearLetterSpacing(ctx);
      ctx.restore();
      ctx.restore();
    }

    ctx.restore();
    // Silence unused parameter lint note if line.index is used later
    void line;
  }

  /**
   * Layout 3: Constellation Words with smooth fade-in/fade-out cross-fades,
   * staggered star ignition, travelling comet threads & supernova shockwave rings.
   */
  private renderConstellationWords(
    ctx: CanvasRenderingContext2D,
    track: SongTrack,
    line: LyricLine,
    nextLineStartMs: number | null,
    activeIndex: number,
    adjustedMs: number,
    nowSec: number,
    dt: number,
    beat: number,
    family: string,
    w: number,
    h: number,
    manualScale: number
  ): void {
    const syncMode = getSyncDisplayMode(track.syncTier);
    const prevCachedNodes = this.cachedConstellationNodes;
    const prevCachedEdges = this.cachedConstellationEdges;
    const cKey = `${track.id}:${activeIndex}:${line.text}:${w}x${h}:${manualScale.toFixed(2)}`;
    let nodes = this.cachedConstellationNodes;
    if (cKey !== this.cachedConstellationKey || nodes.length === 0) {
      this.cachedConstellationKey = cKey;
      nodes = computeConstellationPath(line, w, h, manualScale);
      this.cachedConstellationNodes = nodes;
      this.cachedConstellationEdges = computeConstellationEdges(nodes);
    }
    if (nodes.length === 0) return;

    const isIntro = activeIndex === -1;
    const wordIdxInfo = !isIntro
      ? resolveWordTimingIndices(
          nodes.map((n) => n.word),
          adjustedMs
        )
      : { exactActiveIdx: -1, focusIdx: 0 };
    const exactActiveWordIdx = wordIdxInfo.exactActiveIdx;
    const focusWordIdx = wordIdxInfo.focusIdx;

    // Track line changes to trigger smooth fade-out of the previous constellation + fade-in of the new one
    const lineKey = `${track.id}:${activeIndex}:${line.text}`;
    if (lineKey !== this.constellationLineKey) {
      if (this.lastRenderedLine && this.lastRenderedTrackId === track.id && this.lastRenderedLine !== line) {
        const outNodes =
          prevCachedNodes.length === this.lastRenderedLine.words.length
            ? prevCachedNodes
            : computeConstellationPath(this.lastRenderedLine, w, h, manualScale);
        this.outgoingConstellation = {
          line: this.lastRenderedLine,
          nodes: outNodes,
          edges:
            prevCachedEdges.length > 0 && outNodes === prevCachedNodes
              ? prevCachedEdges
              : computeConstellationEdges(outNodes),
          exitedAt: nowSec,
          color: this.coverTheme.softHex,
          lastWordIdx: Math.max(0, this.constellationLastWordIdx),
          syncMode,
        };
      } else if (this.lastRenderedTrackId !== track.id) {
        this.outgoingConstellation = null;
      }
      this.constellationLineKey = lineKey;
      this.constellationEnteredAt = nowSec;
      this.constellationLastWordIdx = -1;
      this.constellationLastSyllKey = '';
      this.lastRenderedLine = line;
      this.lastRenderedTrackId = track.id;

      // Subtle entrance supernova burst on the first star when a new line arrives
      if (!isIntro && nodes[0]) {
        this.spawnConstellationBurst(nodes[0].starX, nodes[0].starY, this.coverTheme.softHex, true);
      }
    }

    // Fire shockwave + sparks whenever a new active word or syllable ignites
    if (!isIntro && syncMode !== 'line' && exactActiveWordIdx >= 0) {
      const activeNode = nodes[exactActiveWordIdx];
      if (activeNode) {
        if (exactActiveWordIdx !== this.constellationLastWordIdx) {
          this.constellationLastWordIdx = exactActiveWordIdx;
          this.spawnConstellationBurst(activeNode.starX, activeNode.starY, this.coverTheme.softHex, true);
        } else if (syncMode === 'syllable' && activeNode.word.syllables.length > 1) {
          const si = activeNode.word.syllables.findIndex(
            (s) => adjustedMs >= s.startMs && adjustedMs < s.endMs
          );
          const sKey = `${exactActiveWordIdx}:${si}`;
          if (si > 0 && sKey !== this.constellationLastSyllKey) {
            this.constellationLastSyllKey = sKey;
            this.spawnConstellationBurst(activeNode.starX, activeNode.starY, '#FFFFFF', false);
          }
        }
      }
    }

    // Update & render expanding supernova shockwave rings
    for (let i = this.constellationPulses.length - 1; i >= 0; i--) {
      const p = this.constellationPulses[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.constellationPulses.splice(i, 1);
        continue;
      }
      const t = p.life / p.maxLife;
      const eased = 1 - Math.pow(1 - t, 3);
      p.radius = 6 + (p.maxRadius - 6) * eased;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = (1 - t) * 0.72;
      ctx.strokeStyle = p.color;
      ctx.lineWidth = p.lineWidth * (1 - t * 0.5);
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Draw outgoing constellation fading gracefully out
    if (this.outgoingConstellation) {
      const outElapsed = nowSec - this.outgoingConstellation.exitedAt;
      const outDur = 0.52;
      if (outElapsed >= outDur) {
        this.outgoingConstellation = null;
      } else {
        const outT = easeInOutCubic(outElapsed / outDur);
        this.drawConstellationSnapshot(
          ctx,
          this.outgoingConstellation.nodes,
          this.outgoingConstellation.line,
          this.outgoingConstellation.syncMode,
          family,
          adjustedMs,
          nowSec,
          beat,
          this.outgoingConstellation.color,
          1 - outT,
          -outT * 18,
          1 + outT * 0.048,
          1,
          2,
          true,
          false,
          this.outgoingConstellation.lastWordIdx,
          this.outgoingConstellation.lastWordIdx,
          w,
          h
        );
      }
    }

    // Draw incoming / active constellation with smooth fade-in, hold, and fade-out envelope
    const elapsedInLineSec = Math.max(0, nowSec - this.constellationEnteredAt);
    const env = computeConstellationEnvelope(
      elapsedInLineSec,
      line.endMs,
      nextLineStartMs,
      adjustedMs
    );
    this.drawConstellationSnapshot(
      ctx,
      nodes,
      line,
      syncMode,
      family,
      adjustedMs,
      nowSec,
      beat,
      this.coverTheme.softHex,
      isIntro ? Math.min(0.88, env.alpha) : env.alpha,
      env.driftY,
      env.scale,
      env.threadProgress,
      elapsedInLineSec,
      false,
      isIntro,
      exactActiveWordIdx,
      focusWordIdx,
      w,
      h
    );
  }

  public renderFrame(
    track: SongTrack | null,
    currentMs: number,
    isPlaying: boolean,
    settings: VisualSettings,
    beatEngine: BeatEngine,
    nowSec: number,
    dtSec: number,
    hidePlayer = false
  ): AudioMetrics {
    this.resize();
    const dt = Math.min(0.05, Math.max(0.001, dtSec));
    const w = this.width;
    const h = this.height;
    const ctx = this.ctx;
    const mode = settings.mode;

    if (mode !== this.lastMode) {
      this.lastMode = mode;
      this.particles = [];
      this.ripples = [];
      this.meteors = [];
    }

    const p0 = this.coverTheme.palette[0]?.join(',') ?? '';
    const p1 = this.coverTheme.palette[1]?.join(',') ?? '';
    const wantKey = `${this.coverTheme.hex}|${p0}|${p1}|${settings.albumBlur}|${this.coverImage?.src ?? 'synth'}`;
    if (!this.blurredCover || wantKey !== this.lastCoverKey) {
      this.blurredCover = buildBlurredCoverBuffer(
        this.coverImage,
        this.coverTheme,
        settings.albumBlur
      );
      this.lastCoverKey = wantKey;
    }

    const bpm = settings.bpmOverride ?? track?.mood.bpm ?? 98;
    const adjustedMsForAudio = track ? currentMs - settings.audioOffsetMs : currentMs;
    let activeVocalEnergy = 0;
    let cachedActiveIdx = -1;
    if (track && track.lines.length > 0) {
      cachedActiveIdx = findActiveLineState(track.lines, adjustedMsForAudio).activeIndex;
      if (cachedActiveIdx >= 0) {
        const ln = track.lines[cachedActiveIdx];
        const lState = computeLineState(ln, adjustedMsForAudio);
        activeVocalEnergy = lState.state === 'active' ? (0.42 + ln.energy * 0.48 + lState.pulse * 0.25) : 0.14;
      }
    }

    const audio = beatEngine.sample(
      nowSec,
      dt,
      bpm,
      isPlaying,
      track?.mood.energy ?? 0.48,
      settings.reactiveStrength,
      currentMs / 1000,
      activeVocalEnergy
    );

    if (
      audio.isBeatHit &&
      !this.reducedMotion &&
      (mode === 'constellation' || settings.layout === 'stars') &&
      Math.random() < 0.28 &&
      this.meteors.length < 2
    ) {
      this.meteors.push({
        x: Math.random() * w * 0.65,
        y: Math.random() * h * 0.24,
        vx: 540 + Math.random() * 260,
        vy: 190 + Math.random() * 120,
        life: 0,
        maxLife: 0.7 + Math.random() * 0.35,
        length: 95 + Math.random() * 105,
      });
    }

    for (let i = this.meteors.length - 1; i >= 0; i--) {
      const m = this.meteors[i];
      m.life += dt;
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      if (m.life >= m.maxLife) this.meteors.splice(i, 1);
    }

    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const r = this.ripples[i];
      r.life += dt;
      if (r.life >= r.maxLife) {
        this.ripples.splice(i, 1);
      } else {
        const p = r.life / r.maxLife;
        r.radius = 24 + (r.maxRadius - 24) * (1 - Math.pow(1 - p, 2.4));
      }
    }

    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    // 1. Minimal Obsidian-Black & Midnight-Blue Stage + Blurred Album Art + Atmospheric Mode
    drawBackgroundAtmosphere(
      ctx,
      w,
      h,
      mode,
      nowSec,
      audio,
      this.stars,
      this.meteors,
      this.ripples,
      settings.particleDensity,
      this.coverTheme,
      settings.coverTintStrength,
      this.blurredCover,
      settings.showAlbumBackdrop
    );

    // 2. Active lyric timing (when a track is loaded)
    let frontier = { hasFrontier: false, fx: w * 0.5, fy: h * 0.5, lh: 60 };
    if (track) {
      const adjustedMs = adjustedMsForAudio;
      const activeIndex = cachedActiveIdx;
      const activeLine = activeIndex >= 0 ? track.lines[activeIndex] : track.lines[0];
      const nextLineStartMs =
        activeIndex >= 0 && activeIndex + 1 < track.lines.length
          ? track.lines[activeIndex + 1].startMs
          : null;

      if (activeIndex !== this.lastLineIndex) {
        for (const p of this.particles) {
          if (p.kind === 'flame' || p.kind === 'droplet' || p.kind === 'starburst') {
            p.life = Math.max(p.life, p.maxLife * 0.72);
          }
        }
      }

      const family = getFontFamily(settings.fontStyle);

      // 3. Render Selected Signature Layout
      if (activeLine) {
        if (settings.layout === 'aura') {
          this.outgoingConstellation = null;
          this.renderAuraSplit(
            ctx,
            track,
            activeIndex,
            adjustedMs,
            audio,
            dt,
            family,
            w,
            h,
            hidePlayer
          );
        } else if (settings.layout === 'stars') {
          this.renderConstellationWords(
            ctx,
            track,
            activeLine,
            nextLineStartMs,
            activeIndex,
            adjustedMs,
            nowSec,
            dt,
            audio.beat,
            family,
            w,
            h,
            settings.manualWordScale
          );
        } else if (settings.layout === 'lens') {
          this.outgoingConstellation = null;
          const res = this.renderLensFlow(
            ctx,
            track,
            activeIndex,
            adjustedMs,
            dt,
            settings,
            family,
            w,
            h
          );
          frontier = { hasFrontier: res.hasFrontier, fx: res.fx, fy: res.fy, lh: res.lh };
          this.renderLensOptics(ctx, w, h, dt, null);
        } else {
          const res = this.renderSquarePoster(
            ctx,
            track,
            activeLine,
            activeIndex,
            adjustedMs,
            nowSec,
            audio,
            settings,
            family,
            w,
            h,
            false
          );
          frontier = { hasFrontier: res.hasFrontier, fx: res.fx, fy: res.fy, lh: res.lh };
        }
      }
      this.lastLineIndex = activeIndex;
    } else if (settings.layout === 'lens') {
      // Keep the subtle optical vignette active during Live Bridge standby
      this.outgoingConstellation = null;
      this.renderLensOptics(ctx, w, h, dt, null);
    } else {
      this.outgoingConstellation = null;
    }

    // 4. Restrained atmospheric frontier particles (trailing off sung syllables)
    if (frontier.hasFrontier && isPlaying && !this.reducedMotion && nowSec - this.lastSpawnAt > 0.018) {
      this.lastSpawnAt = nowSec;
      spawnFrontierParticles(
        this.particles,
        mode,
        frontier.fx,
        frontier.fy,
        frontier.lh,
        settings.wipeIntensity * settings.particleDensity,
        dt
      );

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const sprites = getSprites();
      const flareR = Math.max(22, frontier.lh * 0.52 * settings.wipeIntensity);
      const flareSprite =
        mode === 'inferno'
          ? sprites.softGlowWarm
          : mode === 'aurora'
            ? sprites.softGlowEmerald
            : sprites.softGlowCool;
      ctx.globalAlpha = mode === 'inferno' ? 0.44 : 0.36;
      ctx.drawImage(
        flareSprite,
        frontier.fx - flareR,
        frontier.fy - frontier.lh * 0.34 - flareR,
        flareR * 2,
        flareR * 2
      );
      ctx.restore();
    }

    // 5. Minimal luminous horizon audio filament wave
    if (settings.layout !== 'aura') {
      drawHorizonWave(ctx, w, h, audio, this.coverTheme);
    }

    // 6. Live purposeful particles
    if (!this.reducedMotion) {
      updateAndDrawParticles(
        ctx,
        this.particles,
        w,
        h,
        mode,
        dt,
        nowSec,
        audio,
        this.coverTheme
      );
    }

    // 7. Subtle film grain finish
    if (settings.filmGrain) {
      drawFilmGrain(ctx, w, h, nowSec);
    }

    ctx.restore();
    return audio;
  }
}
