import type {
  FontStyle,
  LyricLine,
  SongTrack,
  VisualMode,
  VisualSettings,
} from '../types/lyrics';
import { findActiveLineState } from '../utils/lyricAnalyzer';
import { deriveThemeFromTitle, type CoverTheme } from '../utils/coverPalette';
import { formatTimeMs } from '../utils/lyricsParser';
import {
  computeConstellationPath,
  computeCurvedLensLineLayout,
  computeSquareWordLayout,
  computeWordLensFocus,
  type LensFocusState,
  type LensRibbonWordBox,
  type PosterWordBox,
} from '../utils/posterLayout';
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

function drawStarFlare(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: string,
  active: boolean
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.globalCompositeOperation = 'lighter';

  // Soft pinpoint glow
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, radius * (active ? 2.4 : 1.7));
  g.addColorStop(0, '#FFFFFF');
  g.addColorStop(0.35, color);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, radius * (active ? 2.4 : 1.7), 0, Math.PI * 2);
  ctx.fill();

  // Sharp 4-point astronomical glint
  const r = radius * (active ? 1.5 : 1.1);
  const inner = r * 0.16;
  ctx.fillStyle = '#FFFFFF';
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

  // Single razor-thin reticle circle ONLY on the currently active constellation word node
  if (active) {
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.72;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(0, 0, radius * 2.75, 0, Math.PI * 2);
    ctx.stroke();
  }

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

  // Smooth motorized Lens rack-focus tracking state
  private focusX = 640;
  private focusY = 360;
  private focusW = 140;
  private focusH = 68;
  private focusInitialized = false;
  private lastFocusWordKey = '';
  private focusLock = 1;
  private lensFocusFloat = 0;
  private lensFocusLineIdx = -99;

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
    this.lastCoverKey = `${theme.hex}|${blurStrength}|${image?.src ?? 'synth'}`;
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

    const wordProgress =
      adjustedMs >= box.word.endMs
        ? 1
        : adjustedMs <= box.word.startMs
          ? 0
          : (adjustedMs - box.word.startMs) / Math.max(40, box.word.endMs - box.word.startMs);

    const isWordActive = wordProgress > 0 && wordProgress < 1;
    const isWordSung = wordProgress >= 1;

    // Subtle rotation + live micro-tilt wobble & Z-depth breath (respecting reduced motion)
    const ribbonBox = isLensMode ? (box as Partial<LensRibbonWordBox>) : null;
    const wobble = this.reducedMotion ? 0 : Math.sin(nowSec * 1.15 + box.wordIndex * 1.65) * 0.006;
    const floatY = this.reducedMotion ? 0 : Math.cos(nowSec * 1.35 + box.wordIndex * 2.05) * 1.6 * box.depth;
    const lensPersp = ribbonBox?.perspectiveScale ?? 1.0;
    const lensSkewY = ribbonBox?.skewY ?? 0;
    const lensLiftScale = isLensMode && focusState ? 0.96 + focusState.zLift * 0.08 : 1.0;
    const pop = isWordActive ? 1 + Math.sin(wordProgress * Math.PI) * 0.045 : 1;
    const totalScale = pop * lensLiftScale * lensPersp;

    ctx.save();
    ctx.translate(box.centerX, box.centerY + floatY);
    if (isLensMode && lensSkewY !== 0) {
      // 3D yaw-right curved-lens shear (tilts the baseline plane toward the right vanishing point)
      ctx.transform(1, lensSkewY, 0.06, 1, 0, 0);
    }
    ctx.rotate(box.rotationRad + wobble);
    ctx.scale(box.scaleX * totalScale, totalScale);
    ctx.translate(-box.centerX, -box.centerY);

    this.setFont(ctx, family, box.fontSize, box.fontWeight, box.italic, box.letterSpacing);
    ctx.textAlign = 'left';

    // Subtle chromatic aberration fringe ONLY on strongly blurred upcoming words in Lens mode
    if (isLensMode && !isIntro && focusState?.state === 'upcoming' && focusState.blurPx >= 2.0) {
      const caOffset = Math.min(2.6, focusState.blurPx * 0.34);
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.globalAlpha = 0.24;
      ctx.fillStyle = '#38bdf8';
      ctx.fillText(box.text, box.x - caOffset, box.y);
      ctx.fillStyle = this.coverTheme.softHex;
      ctx.fillText(box.text, box.x + caOffset, box.y);
      ctx.restore();
    }

    // Layered oblique 3D extrusion for sculptural floating typography
    const depthScale = Math.max(0.55, Math.min(1.6, box.fontSize / 64)) * box.depth;
    const layers = Math.max(3, Math.min(7, Math.round(3 + box.depth * 4)));
    const stepX = 0.85 * depthScale;
    const stepY = 1.05 * depthScale;
    const [cr, cg, cb] = this.coverTheme.rgb;

    // Soft floating drop shadow beneath the extrusion block (skipped on heavily blurred bokeh words for clean optics & 60fps)
    const isHeavilyBlurred = isLensMode && !isIntro && focusState !== null && focusState.blurPx >= 2.0;
    if (!isHeavilyBlurred) {
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
      ctx.shadowBlur = Math.max(6, 14 * depthScale);
      ctx.shadowOffsetX = stepX * (layers + 1.2);
      ctx.shadowOffsetY = stepY * (layers + 2.0);
      ctx.fillStyle = 'rgba(2, 5, 14, 0.65)';
      ctx.fillText(box.text, box.x, box.y);
      ctx.restore();
    }

    // Extrusion slices (back → front) shaded from deep obsidian toward subtle cover-tinted midnight
    const extrudeAlpha = isIntro ? 0.55 : isWordSung || isWordActive ? 0.9 : 0.42;
    ctx.save();
    for (let li = layers; li >= 1; li--) {
      const t = 1 - li / layers; // 0 = deepest back, 1 = nearest front face
      const rCol = Math.round(6 + cr * (0.08 + t * 0.14));
      const gCol = Math.round(10 + cg * (0.08 + t * 0.14));
      const bCol = Math.round(22 + cb * (0.1 + t * 0.16));
      ctx.fillStyle = `rgba(${rCol}, ${gCol}, ${bCol}, ${extrudeAlpha * (0.62 + t * 0.35)})`;
      ctx.fillText(box.text, box.x + stepX * li, box.y + stepY * li);
    }
    ctx.restore();

    // Pass A: Base unsung crisp cool white face
    ctx.fillStyle = isIntro
      ? 'rgba(248, 250, 252, 0.82)'
      : 'rgba(248, 250, 252, 0.28)';
    ctx.fillText(box.text, box.x, box.y);

    // Pass B: Syllable-by-syllable luminous wipe fill
    if (!isIntro) {
      for (const s of box.syllableBoxes) {
        const dur = Math.max(40, s.endMs - s.startMs);
        const progress =
          adjustedMs >= s.endMs ? 1 : adjustedMs > s.startMs ? (adjustedMs - s.startMs) / dur : 0;
        if (progress <= 0) continue;

        const wipeX = s.x + s.width * progress;
        const topY = box.y - box.fontSize * 1.12;
        const clipH = box.fontSize * 1.5;

        ctx.save();
        ctx.beginPath();
        if (mode === 'tide') {
          ctx.moveTo(s.x - 6, topY);
          ctx.lineTo(wipeX, topY);
          for (let i = 0; i <= 6; i++) {
            const sy = topY + (i / 6) * clipH;
            ctx.lineTo(wipeX + Math.sin(sy * 0.14 + nowSec * 8) * (4 + beat * 4) * wipeIntensity, sy);
          }
          ctx.lineTo(s.x - 6, topY + clipH);
          ctx.closePath();
        } else if (mode === 'inferno') {
          ctx.moveTo(s.x - 6, topY);
          ctx.lineTo(wipeX, topY);
          for (let i = 0; i <= 8; i++) {
            const sy = topY + (i / 8) * clipH;
            ctx.lineTo(
              wipeX + (Math.sin(sy * 0.24 + nowSec * 14) * 4 + Math.cos(sy * 0.42 - nowSec * 20) * 2.5) * wipeIntensity,
              sy
            );
          }
          ctx.lineTo(s.x - 6, topY + clipH);
          ctx.closePath();
        } else {
          ctx.rect(s.x - 6, topY, s.width * progress + 12, clipH);
        }
        ctx.clip();

        // Hero/accent words gleam with a refined cover-theme tint; connectors stay crisp pure white
        let grad: CanvasGradient;
        if (mode === 'inferno' && (box.role === 'hero' || box.role === 'accent')) {
          grad = ctx.createLinearGradient(box.x, box.y - box.fontSize * 0.9, box.x, box.y + box.fontSize * 0.1);
          grad.addColorStop(0, '#FFFFFF');
          grad.addColorStop(0.55, '#FFF7ED');
          grad.addColorStop(1, '#FB923C');
        } else if (box.role === 'hero' || box.role === 'accent') {
          grad = ctx.createLinearGradient(box.x, box.y - box.fontSize * 0.85, box.x + box.width, box.y + box.fontSize * 0.12);
          grad.addColorStop(0, '#FFFFFF');
          grad.addColorStop(0.42, this.coverTheme.softHex);
          grad.addColorStop(1, '#FFFFFF');
        } else {
          grad = ctx.createLinearGradient(box.x, box.y - box.fontSize * 0.8, box.x, box.y);
          grad.addColorStop(0, '#FFFFFF');
          grad.addColorStop(1, '#E2E8F0');
        }

        ctx.fillStyle = grad;
        ctx.fillText(box.text, box.x, box.y);

        // Specular bevel catchlight on front edge of 3D hero/accent glyphs
        if (box.role === 'hero' || box.role === 'accent') {
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.36)';
          ctx.lineWidth = 0.85;
          ctx.strokeText(box.text, box.x, box.y);
        }
        ctx.restore();

        if (progress > 0 && progress < 1) {
          frontierX = wipeX;
          frontierY = box.y;
          active = true;
        }
      }
    } else if (box.role === 'hero' || box.role === 'accent') {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
      ctx.lineWidth = 0.75;
      ctx.strokeText(box.text, box.x, box.y);
    }

    this.clearLetterSpacing(ctx);
    ctx.restore();
    return { frontierX, frontierY, active };
  }

  /**
   * Minimal authentic prime camera-lens optical pass:
   * fast aperture edge vignette, whisper-soft halation bloom near focus plane,
   * and delicate corner autofocus L-brackets smoothly tracking the active word.
   * Zero boxes, zero center circles.
   */
  private renderLensOptics(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    dt: number,
    targetBox: PosterWordBox | null,
    isIntro: boolean
  ): void {
    const tx = targetBox ? targetBox.centerX : w * 0.5;
    const ty = targetBox ? targetBox.centerY : h * 0.47;
    const tw = targetBox ? Math.max(46, targetBox.width * 1.06) : 140;
    const th = targetBox ? Math.max(30, targetBox.fontSize * 0.92) : 64;

    const wordKey = targetBox ? `${targetBox.wordIndex}:${targetBox.text}` : 'intro';
    if (wordKey !== this.lastFocusWordKey) {
      this.lastFocusWordKey = wordKey;
      this.focusLock = 0;
    }
    this.focusLock = Math.min(1, this.focusLock + dt * 3.8);

    if (!this.focusInitialized) {
      this.focusX = tx;
      this.focusY = ty;
      this.focusW = tw;
      this.focusH = th;
      this.focusInitialized = true;
    } else {
      const k = 1 - Math.exp(-dt * 9.5);
      this.focusX += (tx - this.focusX) * k;
      this.focusY += (ty - this.focusY) * k;
      this.focusW += (tw - this.focusW) * k;
      this.focusH += (th - this.focusH) * k;
    }

    // 1. Subtle 50mm curved prime aperture edge vignette centered near active focus plane
    const outerR = Math.hypot(w, h) * 0.65;
    const innerR = Math.min(w, h) * 0.22;
    const vig = ctx.createRadialGradient(
      this.focusX,
      this.focusY,
      innerR,
      w * 0.5,
      h * 0.5,
      outerR
    );
    vig.addColorStop(0, 'rgba(2, 4, 12, 0)');
    vig.addColorStop(0.52, 'rgba(2, 4, 12, 0.16)');
    vig.addColorStop(1, 'rgba(1, 3, 9, 0.68)');
    ctx.save();
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);

    // 2. Curved glass rim sheen arcs (left & right vertical margins — evokes viewing through a curved lens)
    ctx.save();
    const edgePad = Math.max(18, w * 0.032);
    const arcBow = Math.max(36, w * 0.055);
    ctx.lineCap = 'round';
    ctx.lineWidth = 1.4;

    const leftRim = ctx.createLinearGradient(0, h * 0.08, 0, h * 0.92);
    leftRim.addColorStop(0, 'rgba(255,255,255,0)');
    leftRim.addColorStop(0.32, 'rgba(148, 210, 255, 0.14)');
    leftRim.addColorStop(0.55, this.coverTheme.glowRgba(0.16));
    leftRim.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.strokeStyle = leftRim;
    ctx.beginPath();
    ctx.moveTo(edgePad + arcBow, h * 0.08);
    ctx.quadraticCurveTo(edgePad - arcBow * 0.35, h * 0.5, edgePad + arcBow, h * 0.92);
    ctx.stroke();

    const rightRim = ctx.createLinearGradient(0, h * 0.08, 0, h * 0.92);
    rightRim.addColorStop(0, 'rgba(255,255,255,0)');
    rightRim.addColorStop(0.35, this.coverTheme.glowRgba(0.14));
    rightRim.addColorStop(0.62, 'rgba(148, 210, 255, 0.11)');
    rightRim.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.strokeStyle = rightRim;
    ctx.beginPath();
    ctx.moveTo(w - edgePad - arcBow, h * 0.08);
    ctx.quadraticCurveTo(w - edgePad + arcBow * 0.35, h * 0.5, w - edgePad - arcBow, h * 0.92);
    ctx.stroke();

    // Ultra-soft chromatic cyan outer-rim lens flare along curved right edge
    ctx.globalCompositeOperation = 'screen';
    const edgeGlowR = Math.max(120, h * 0.34);
    const edgeGlow = ctx.createRadialGradient(w - 6, h * 0.48, 0, w - 6, h * 0.48, edgeGlowR);
    edgeGlow.addColorStop(0, 'rgba(56, 189, 248, 0.055)');
    edgeGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = edgeGlow;
    ctx.fillRect(w - edgeGlowR, 0, edgeGlowR, h);
    ctx.restore();

    // 3. Subtle top/bottom anamorphic depth-of-field edge softening veil
    const topVeil = ctx.createLinearGradient(0, 0, 0, h * 0.16);
    topVeil.addColorStop(0, 'rgba(2, 4, 10, 0.46)');
    topVeil.addColorStop(1, 'rgba(2, 4, 10, 0)');
    ctx.fillStyle = topVeil;
    ctx.fillRect(0, 0, w, h * 0.16);

    const botVeil = ctx.createLinearGradient(0, h * 0.84, 0, h);
    botVeil.addColorStop(0, 'rgba(2, 4, 10, 0)');
    botVeil.addColorStop(1, 'rgba(2, 4, 10, 0.52)');
    ctx.fillStyle = botVeil;
    ctx.fillRect(0, h * 0.84, w, h);

    // 4. Whisper-soft coated glass halation bloom at focal point
    ctx.globalCompositeOperation = 'lighter';
    const halR = Math.max(120, Math.min(w, h) * 0.24);
    const hal = ctx.createRadialGradient(this.focusX, this.focusY, 0, this.focusX, this.focusY, halR);
    hal.addColorStop(0, this.coverTheme.glowRgba(0.068));
    hal.addColorStop(0.5, 'rgba(148, 197, 255, 0.025)');
    hal.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = hal;
    ctx.beginPath();
    ctx.arc(this.focusX, this.focusY, halR, 0, Math.PI * 2);
    ctx.fill();

    // 5. Delicate 4-corner autofocus L-brackets smoothly tracking the active word (never a box)
    if (!isIntro && targetBox) {
      ctx.globalCompositeOperation = 'source-over';
      const easeLock = 1 - Math.pow(1 - this.focusLock, 3);
      const breath = (1 - easeLock) * 6;
      const padX = 16 + breath;
      const padY = 10 + breath * 0.7;
      const left = this.focusX - this.focusW * 0.5 - padX;
      const right = this.focusX + this.focusW * 0.5 + padX;
      const top = this.focusY - this.focusH * 0.5 - padY;
      const bottom = this.focusY + this.focusH * 0.5 + padY;
      const tick = 10;

      ctx.strokeStyle = this.coverTheme.softHex;
      ctx.globalAlpha = 0.24 + (1 - easeLock) * 0.36;
      ctx.lineWidth = 1.25;
      ctx.lineCap = 'round';
      ctx.beginPath();
      // Top-left
      ctx.moveTo(left, top + tick);
      ctx.lineTo(left, top);
      ctx.lineTo(left + tick, top);
      // Top-right
      ctx.moveTo(right - tick, top);
      ctx.lineTo(right, top);
      ctx.lineTo(right, top + tick);
      // Bottom-right
      ctx.moveTo(right, bottom - tick);
      ctx.lineTo(right, bottom);
      ctx.lineTo(right - tick, bottom);
      // Bottom-left
      ctx.moveTo(left + tick, bottom);
      ctx.lineTo(left, bottom);
      ctx.lineTo(left, bottom - tick);
      ctx.stroke();
    }

    ctx.restore();
  }

  /**
   * Layout 4 (Lens): Single horizontal line tilted in 3D right, viewed through a curved optical lens.
   * Words already played stay clearer on the left; upcoming words recede right & blur softly.
   */
  private renderCurvedLensLine(
    ctx: CanvasRenderingContext2D,
    track: SongTrack,
    line: LyricLine,
    activeIndex: number,
    adjustedMs: number,
    nowSec: number,
    dt: number,
    audio: AudioMetrics,
    settings: VisualSettings,
    family: string,
    w: number,
    h: number
  ): {
    hasFrontier: boolean;
    fx: number;
    fy: number;
    lh: number;
    activeWordBox: PosterWordBox | null;
    isIntro: boolean;
  } {
    const isIntro = activeIndex === -1;

    let activeWordIdx = 0;
    if (!isIntro) {
      const hit = line.words.findIndex((wd) => adjustedMs >= wd.startMs && adjustedMs <= wd.endMs);
      if (hit >= 0) {
        activeWordIdx = hit;
      } else {
        const past = line.words.filter((wd) => adjustedMs > wd.endMs).length;
        activeWordIdx = Math.max(0, Math.min(line.words.length - 1, past - 1));
      }
    }

    // Smooth motorized glide along the single horizontal line
    if (activeIndex !== this.lensFocusLineIdx) {
      this.lensFocusLineIdx = activeIndex;
      this.lensFocusFloat = activeWordIdx;
    } else {
      const k = 1 - Math.exp(-dt * (this.reducedMotion ? 24 : 7.5));
      this.lensFocusFloat += (activeWordIdx - this.lensFocusFloat) * k;
    }

    const layout = computeCurvedLensLineLayout(
      line,
      w,
      h,
      this.lensFocusFloat,
      settings.manualWordScale,
      (text, fontSize, weight, italic, letterSpacing) => {
        this.setFont(ctx, family, fontSize, weight, italic, letterSpacing);
        const m = ctx.measureText(text).width;
        this.clearLetterSpacing(ctx);
        return m;
      }
    );

    const beatScale = 1 + (this.reducedMotion ? 0 : audio.beat * (line.isPeak ? 0.022 : 0.01));
    ctx.save();
    ctx.translate(layout.focusAnchorX, layout.focusAnchorY);
    ctx.scale(beatScale, beatScale);
    ctx.translate(-layout.focusAnchorX, -layout.focusAnchorY);

    // Subtle eyebrow whisper above the curved lens focal point
    const eyebrowText = isIntro
      ? `${track.title} · ${track.artist}`
      : line.isPeak && line.sectionLabel
        ? line.sectionLabel
        : '';
    if (eyebrowText) {
      ctx.save();
      ctx.font = '600 12px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = this.coverTheme.softHex;
      ctx.globalAlpha = 0.8;
      ctx.fillText(eyebrowText, layout.focusAnchorX, layout.focusAnchorY - Math.max(76, h * 0.14));
      ctx.restore();
    }

    let hasFrontier = false;
    let fx = layout.focusAnchorX;
    let fy = layout.focusAnchorY;
    let lh = 72;
    let activeWordBox: PosterWordBox | null = null;

    // Draw back-to-front (far right upcoming first, active focus last so it sits crisp on top!)
    const sorted = [...layout.words].sort((a, b) => {
      const aDist = Math.abs(a.wordIndex - activeWordIdx);
      const bDist = Math.abs(b.wordIndex - activeWordIdx);
      return bDist - aDist;
    });

    for (const box of sorted) {
      // Skip words completely off the curved glass edges
      if (box.centerX < -box.width - 120 || box.centerX > w + box.width + 160) continue;

      const focus = computeWordLensFocus(box.wordIndex, activeWordIdx, isIntro);
      if (box.wordIndex === activeWordIdx) {
        activeWordBox = box;
      }

      ctx.save();
      if (!isIntro && focus.state !== 'active') {
        if (this.supportsFilter && focus.blurPx > 0.1) {
          ctx.filter = `blur(${focus.blurPx.toFixed(2)}px)`;
        }
        ctx.globalAlpha = focus.opacity;
      }

      const res = this.drawWipedWordContent(
        ctx,
        settings.mode,
        box,
        family,
        adjustedMs,
        nowSec,
        audio.beat,
        settings.wipeIntensity,
        isIntro,
        true,
        focus
      );
      if (res.active) {
        hasFrontier = true;
        fx = res.frontierX;
        fy = res.frontierY;
        lh = box.fontSize * box.perspectiveScale;
      }
      if (this.supportsFilter) {
        ctx.filter = 'none';
      }
      ctx.restore();
    }

    ctx.restore();
    return { hasFrontier, fx, fy, lh, activeWordBox, isIntro };
  }

  /**
   * Layout 1 (Poster): Multi-line square poster with subtle rotation & 3D extrusion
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
    isIntro: boolean;
  } {
    const isIntro = activeIndex === -1;
    const centerX = w * 0.5;
    const centerY = h * 0.47;
    const boxSize = Math.max(260, Math.min(w * 0.64, h * 0.56, 560));

    // Always pass allowBoxed = false so Lens and Poster render pure 3D floating typography with zero boxes
    const layout = computeSquareWordLayout(
      line,
      centerX,
      centerY,
      boxSize,
      false,
      settings.manualWordScale,
      (text, fontSize, weight, italic, letterSpacing) => {
        this.setFont(ctx, family, fontSize, weight, italic, letterSpacing);
        const m = ctx.measureText(text).width;
        this.clearLetterSpacing(ctx);
        return m;
      }
    );

    const beatScale = 1 + (this.reducedMotion ? 0 : audio.beat * (line.isPeak ? 0.026 : 0.013));
    ctx.save();
    ctx.translate(centerX, centerY);
    ctx.scale(beatScale, beatScale);
    ctx.translate(-centerX, -centerY);

    // Subtle square poster guide corners on Poster mode only (keeps Lens viewfinder clean)
    if (!isLensMode && settings.showNeighbors && (line.isPeak || isIntro)) {
      const b = layout.bounds;
      const tick = 14;
      ctx.save();
      ctx.strokeStyle = this.coverTheme.glowRgba(0.28);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(b.x, b.y + tick);
      ctx.lineTo(b.x, b.y);
      ctx.lineTo(b.x + tick, b.y);
      ctx.moveTo(b.x + b.size - tick, b.y + b.size);
      ctx.lineTo(b.x + b.size, b.y + b.size);
      ctx.lineTo(b.x + b.size, b.y + b.size - tick);
      ctx.stroke();
      ctx.restore();
    }

    // Minimal eyebrow above the square frame
    const eyebrowText = isIntro
      ? `${track.title} · ${track.artist}`
      : line.isPeak && line.sectionLabel
        ? line.sectionLabel
        : '';
    if (eyebrowText) {
      ctx.save();
      ctx.font = '600 12px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = this.coverTheme.softHex;
      ctx.globalAlpha = 0.85;
      ctx.fillText(eyebrowText, centerX, layout.bounds.y - 16);
      ctx.restore();
    }

    // Determine currently active word index for Lens optical focus rack
    let activeWordIdx = 0;
    if (!isIntro) {
      const hit = line.words.findIndex((wd) => adjustedMs >= wd.startMs && adjustedMs <= wd.endMs);
      if (hit >= 0) {
        activeWordIdx = hit;
      } else {
        const past = line.words.filter((wd) => adjustedMs > wd.endMs).length;
        activeWordIdx = Math.max(0, Math.min(line.words.length - 1, past - 1));
      }
    }

    let hasFrontier = false;
    let fx = centerX;
    let fy = centerY;
    let lh = 64;
    let activeWordBox: PosterWordBox | null = null;

    for (const box of layout.words) {
      const focus = isLensMode ? computeWordLensFocus(box.wordIndex, activeWordIdx, isIntro) : null;
      if (box.wordIndex === activeWordIdx) {
        activeWordBox = box;
      }

      ctx.save();
      if (isLensMode && focus && !isIntro && focus.state !== 'active') {
        if (this.supportsFilter && focus.blurPx > 0.1) {
          ctx.filter = `blur(${focus.blurPx.toFixed(2)}px)`;
        }
        ctx.globalAlpha = focus.opacity;
      }

      const res = this.drawWipedWordContent(
        ctx,
        settings.mode,
        box,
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
      if (this.supportsFilter) {
        ctx.filter = 'none';
      }
      ctx.restore();
    }

    ctx.restore();
    return { hasFrontier, fx, fy, lh, activeWordBox, isIntro };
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
    h: number
  ): void {
    const isNarrow = w < 760;
    const coverSize = isNarrow
      ? Math.min(180, w * 0.42)
      : Math.min(310, Math.min(w * 0.26, h * 0.42));

    const coverX = isNarrow ? (w - coverSize) * 0.5 : Math.max(48, w * 0.14);
    const coverY = isNarrow ? 116 : h * 0.46 - coverSize * 0.54;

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

    // 2. Vertically Scrolling Synced Lyrics Column on Right (with optical depth blur!)
    const targetIdx = Math.max(0, activeIndex);
    this.auraScrollY += (targetIdx - this.auraScrollY) * Math.min(1, dt * 6.5);

    const listX = isNarrow ? 28 : coverX + coverSize + Math.max(54, w * 0.065);
    const maxListW = isNarrow ? w - 56 : Math.max(260, w - listX - Math.max(48, w * 0.08));
    const anchorY = isNarrow ? coverY + coverSize + 135 : h * 0.45;
    const rowStep = isNarrow ? 44 : Math.max(48, Math.min(64, h * 0.072));
    const activeFont = isNarrow ? 22 : Math.max(24, Math.min(34, h * 0.038));

    ctx.save();
    ctx.beginPath();
    ctx.rect(listX - 24, isNarrow ? coverY + coverSize + 86 : 72, maxListW + 48, isNarrow ? h - (coverY + coverSize + 190) : h - 180);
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

      ctx.save();
      if (this.supportsFilter && !isCurrent) {
        const blurPx = isPast
          ? Math.min(1.5, 0.3 + absD * 0.26)
          : Math.min(5.2, 2.0 + absD * 1.15);
        ctx.filter = `blur(${blurPx.toFixed(2)}px)`;
      }
      ctx.globalAlpha = alpha;
      ctx.textAlign = 'left';
      this.setFont(
        ctx,
        family,
        fSize,
        isCurrent ? 800 : 600,
        false,
        -fSize * 0.025
      );
      ctx.fillStyle = isCurrent ? '#FFFFFF' : 'rgba(226, 232, 240, 0.9)';
      ctx.fillText(line.text, listX, y, maxListW);

      // Subtle luminous accent underline on active line
      if (isCurrent) {
        const lPct = Math.max(
          0,
          Math.min(1, (adjustedMs - line.startMs) / Math.max(400, line.endMs - line.startMs))
        );
        const tw = Math.min(maxListW, ctx.measureText(line.text).width);
        ctx.fillStyle = this.coverTheme.softHex;
        ctx.globalAlpha = 0.72;
        ctx.fillRect(listX, y + 10, tw * lPct, 2);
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
  private renderConstellationWords(
    ctx: CanvasRenderingContext2D,
    line: LyricLine,
    activeIndex: number,
    adjustedMs: number,
    family: string,
    w: number,
    h: number,
    manualScale: number
  ): void {
    const nodes = computeConstellationPath(line, w, h, manualScale);
    if (nodes.length === 0) return;

    const isIntro = activeIndex === -1;
    let activeWordIdx = 0;
    if (!isIntro) {
      const hit = nodes.findIndex((n) => adjustedMs >= n.word.startMs && adjustedMs <= n.word.endMs);
      if (hit >= 0) {
        activeWordIdx = hit;
      } else {
        const past = nodes.filter((n) => adjustedMs > n.word.endMs).length;
        activeWordIdx = Math.max(0, Math.min(nodes.length - 1, past - 1));
      }
    }

    // 1. Crisp sequential constellation lines joining words in exact singing order
    ctx.save();
    for (let i = 1; i < nodes.length; i++) {
      const prev = nodes[i - 1];
      const cur = nodes[i];
      const lit = !isIntro && i <= activeWordIdx;
      ctx.strokeStyle = lit
        ? this.coverTheme.glowRgba(0.75)
        : 'rgba(186, 214, 255, 0.24)';
      ctx.lineWidth = lit ? 1.35 : 0.9;
      ctx.beginPath();
      ctx.moveTo(prev.starX, prev.starY);
      ctx.lineTo(cur.starX, cur.starY);
      ctx.stroke();
    }
    ctx.restore();

    // 2. Plot crisp 4-point star flare + label at each word node
    for (const node of nodes) {
      const isActive = !isIntro && node.wordIndex === activeWordIdx;
      const isLit = !isIntro && node.wordIndex < activeWordIdx;
      const starColor = isActive || isLit ? this.coverTheme.softHex : 'rgba(226, 232, 240, 0.65)';

      drawStarFlare(
        ctx,
        node.starX,
        node.starY,
        node.role === 'hero' ? 11 : 8,
        starColor,
        isActive
      );

      ctx.save();
      ctx.textAlign = 'center';
      this.setFont(
        ctx,
        family,
        node.fontSize,
        node.fontWeight,
        false,
        -node.fontSize * 0.03
      );
      ctx.shadowColor = 'rgba(0, 0, 0, 0.78)';
      ctx.shadowBlur = 6;
      ctx.shadowOffsetX = 1.5;
      ctx.shadowOffsetY = 2;
      if (isActive) {
        ctx.fillStyle = this.coverTheme.softHex;
        ctx.globalAlpha = 1;
      } else if (isLit || isIntro) {
        ctx.fillStyle = '#FFFFFF';
        ctx.globalAlpha = isIntro ? 0.76 : 0.94;
      } else {
        ctx.fillStyle = 'rgba(226, 232, 240, 0.36)';
        ctx.globalAlpha = 1;
      }
      ctx.fillText(node.text, node.labelX, node.labelY);
      this.clearLetterSpacing(ctx);
      ctx.restore();
    }
  }

  public renderFrame(
    track: SongTrack | null,
    currentMs: number,
    isPlaying: boolean,
    settings: VisualSettings,
    beatEngine: BeatEngine,
    nowSec: number,
    dtSec: number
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

    const wantKey = `${this.coverTheme.hex}|${settings.albumBlur}|${this.coverImage?.src ?? 'synth'}`;
    if (!this.blurredCover || wantKey !== this.lastCoverKey) {
      this.blurredCover = buildBlurredCoverBuffer(
        this.coverImage,
        this.coverTheme,
        settings.albumBlur
      );
      this.lastCoverKey = wantKey;
    }

    const bpm = settings.bpmOverride ?? track?.mood.bpm ?? 98;
    const audio = beatEngine.sample(
      nowSec,
      dt,
      bpm,
      isPlaying,
      track?.mood.energy ?? 0.48,
      settings.reactiveStrength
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
      const adjustedMs = currentMs - settings.audioOffsetMs;
      const { activeIndex } = findActiveLineState(track.lines, adjustedMs);
      const activeLine = activeIndex >= 0 ? track.lines[activeIndex] : track.lines[0];

      if (activeIndex !== this.lastLineIndex) {
        this.lastLineIndex = activeIndex;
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
          this.renderAuraSplit(
            ctx,
            track,
            activeIndex,
            adjustedMs,
            audio,
            dt,
            family,
            w,
            h
          );
        } else if (settings.layout === 'stars') {
          this.renderConstellationWords(
            ctx,
            activeLine,
            activeIndex,
            adjustedMs,
            family,
            w,
            h,
            settings.manualWordScale
          );
        } else if (settings.layout === 'lens') {
          const res = this.renderCurvedLensLine(
            ctx,
            track,
            activeLine,
            activeIndex,
            adjustedMs,
            nowSec,
            dt,
            audio,
            settings,
            family,
            w,
            h
          );
          frontier = { hasFrontier: res.hasFrontier, fx: res.fx, fy: res.fy, lh: res.lh };
          this.renderLensOptics(ctx, w, h, dt, res.activeWordBox, res.isIntro);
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
    } else if (settings.layout === 'lens') {
      // Keep the subtle curved glass vignette active during Live Bridge standby
      this.renderLensOptics(ctx, w, h, dt, null, true);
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
