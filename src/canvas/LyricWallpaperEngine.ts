import type {
  FontStyle,
  LyricLine,
  SongTrack,
  VisualMode,
  VisualSettings,
} from '../types/lyrics';
import { computeDynamicFontSize, findActiveLineState } from '../utils/lyricAnalyzer';
import { deriveThemeFromTitle, type CoverTheme } from '../utils/coverPalette';
import type { AudioMetrics, BeatEngine } from '../audio/beatEngine';
import type {
  Meteor,
  Particle,
  PlacedWord,
  Ripple,
  StarNode,
  SyllableAnchor,
} from './particleTypes';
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
    case 'fraunces':
      return '"Fraunces", Georgia, serif';
    case 'oswald':
      return '"Oswald", system-ui, sans-serif';
    default:
      return '"Outfit", system-ui, sans-serif';
  }
}

export class LyricWallpaperEngine {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private particles: Particle[] = [];
  private ripples: Ripple[] = [];
  private stars: StarNode[] = [];
  private meteors: Meteor[] = [];
  private anchors: SyllableAnchor[] = [];
  private lastLineIndex = -2;
  private lastSyllableKey = '';
  private width = 1280;
  private height = 720;
  private dpr = 1;
  private lastSpawnAt = 0;
  private reducedMotion = false;
  private lastMode: VisualMode = 'inferno';

  private coverImage: HTMLImageElement | null = null;
  private coverTheme: CoverTheme = deriveThemeFromTitle('', '', 'inferno');
  private blurredCover: HTMLCanvasElement | null = null;
  private lastCoverKey = '';

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Could not acquire 2D canvas context');
    }
    this.ctx = context;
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
        size: 0.6 + Math.random() * 1.85,
        twinklePhase: Math.random() * Math.PI * 2,
        twinkleSpeed: 0.9 + Math.random() * 2.2,
        vx: (Math.random() - 0.5) * 0.0036,
        vy: -0.0008 - Math.random() * 0.0026,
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

  /**
   * Subtle interactive ripple triggered ONLY on intentional canvas click.
   */
  public triggerBurst(accentColor?: string): void {
    this.ripples.push({
      x: this.width * 0.5,
      y: this.height * 0.5,
      radius: 24,
      maxRadius: Math.min(this.width, this.height) * 0.36,
      life: 0,
      maxLife: 0.9,
      color: accentColor ?? this.coverTheme.softHex,
      lineWidth: 1.4,
    });
  }

  private layoutWords(
    line: LyricLine,
    fontSize: number,
    fontFamily: string,
    maxWidth: number,
    centerX: number,
    centerY: number,
    align: 'center' | 'left',
    letterSpacing: number
  ): { rows: PlacedWord[][]; totalHeight: number } {
    const ctx = this.ctx;
    ctx.font = `700 ${fontSize}px ${fontFamily}`;
    if ('letterSpacing' in ctx) {
      (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${letterSpacing}px`;
    }

    const spaceW = ctx.measureText(' ').width * 1.04;
    const lineHeight = fontSize * 1.24;

    const measured = line.words.map((w, idx) => ({
      word: w,
      idx,
      width: ctx.measureText(w.text).width,
    }));

    const rowsRaw: typeof measured[] = [];
    let current: typeof measured = [];
    let curW = 0;

    for (const item of measured) {
      const nextW = current.length === 0 ? item.width : curW + spaceW + item.width;
      if (current.length > 0 && nextW > maxWidth) {
        rowsRaw.push(current);
        current = [item];
        curW = item.width;
      } else {
        current.push(item);
        curW = nextW;
      }
    }
    if (current.length > 0) rowsRaw.push(current);

    if (rowsRaw.length === 2 && rowsRaw[1].length === 1 && rowsRaw[0].length >= 4) {
      const moved = rowsRaw[0].pop();
      if (moved) rowsRaw[1].unshift(moved);
    }

    const totalHeight = rowsRaw.length * lineHeight;
    const startBaseline = centerY - totalHeight * 0.5 + lineHeight * 0.72;

    const rows: PlacedWord[][] = rowsRaw.map((rowItems, rIdx) => {
      const rowWidth =
        rowItems.reduce((sum, it) => sum + it.width, 0) +
        Math.max(0, rowItems.length - 1) * spaceW;
      let cursorX = align === 'center' ? centerX - rowWidth * 0.5 : centerX - maxWidth * 0.5;
      const baselineY = startBaseline + rIdx * lineHeight;

      return rowItems.map((it) => {
        const wordX = cursorX;
        let sx = wordX;
        const placedSylls = it.word.syllables.map((s) => {
          const sw = ctx.measureText(s.text).width;
          const obj = {
            text: s.text,
            x: sx,
            width: sw,
            startMs: s.startMs,
            endMs: s.endMs,
          };
          sx += sw;
          return obj;
        });

        cursorX += it.width + spaceW;
        return {
          wordIndex: it.idx,
          text: it.word.text,
          x: wordX,
          y: baselineY,
          width: it.width,
          height: fontSize,
          startMs: it.word.startMs,
          endMs: it.word.endMs,
          syllables: placedSylls,
        };
      });
    });

    if ('letterSpacing' in ctx) {
      (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '0px';
    }

    return { rows, totalHeight };
  }

  private drawWipedSyllable(
    ctx: CanvasRenderingContext2D,
    mode: VisualMode,
    syllText: string,
    x: number,
    y: number,
    width: number,
    height: number,
    progress: number,
    nowSec: number,
    beat: number,
    wipeIntensity: number
  ): void {
    const clamped = Math.max(0, Math.min(1, progress));
    if (clamped <= 0) return;

    const wipeX = x + width * clamped;
    const topY = y - height * 1.08;
    const clipH = height * 1.48;

    ctx.save();
    ctx.beginPath();
    if (mode === 'tide') {
      ctx.moveTo(x - 4, topY);
      ctx.lineTo(wipeX, topY);
      const steps = 8;
      for (let i = 0; i <= steps; i++) {
        const sy = topY + (i / steps) * clipH;
        const wave = Math.sin(sy * 0.14 + nowSec * 8.2) * (5 + beat * 5) * wipeIntensity;
        ctx.lineTo(wipeX + wave, sy);
      }
      ctx.lineTo(x - 4, topY + clipH);
      ctx.closePath();
    } else if (mode === 'inferno') {
      ctx.moveTo(x - 4, topY);
      ctx.lineTo(wipeX, topY);
      const steps = 10;
      for (let i = 0; i <= steps; i++) {
        const sy = topY + (i / steps) * clipH;
        const tongue =
          (Math.sin(sy * 0.24 + nowSec * 15) * 4.5 +
            Math.cos(sy * 0.44 - nowSec * 21) * 3.0) *
          wipeIntensity;
        ctx.lineTo(wipeX + tongue, sy);
      }
      ctx.lineTo(x - 4, topY + clipH);
      ctx.closePath();
    } else {
      ctx.rect(x - 4, topY, width * clamped + 8, clipH);
    }
    ctx.clip();

    // Crisp white primary lyrics with a subtle hint of the song's cover theme color
    let fillGrad: CanvasGradient;
    if (mode === 'inferno') {
      fillGrad = ctx.createLinearGradient(x, y - height * 0.9, x, y + height * 0.1);
      fillGrad.addColorStop(0, '#FFFFFF');
      fillGrad.addColorStop(0.58, '#FFF7ED');
      fillGrad.addColorStop(0.86, '#FDBA74');
      fillGrad.addColorStop(1, '#EA580C');
    } else if (mode === 'tide') {
      fillGrad = ctx.createLinearGradient(x, y - height * 0.9, x + width, y + height * 0.1);
      fillGrad.addColorStop(0, '#FFFFFF');
      fillGrad.addColorStop(0.65, '#F0F9FF');
      fillGrad.addColorStop(1, this.coverTheme.softHex);
    } else {
      fillGrad = ctx.createLinearGradient(x, y - height * 0.9, x + width, y + height * 0.12);
      fillGrad.addColorStop(0, '#FFFFFF');
      fillGrad.addColorStop(0.7, '#F8FAFC');
      fillGrad.addColorStop(1, this.coverTheme.softHex);
    }

    ctx.fillStyle = fillGrad;
    ctx.fillText(syllText, x, y);

    // Subtle luminous lip right at the singing frontier
    if (clamped > 0.04 && clamped < 0.97) {
      ctx.globalCompositeOperation = 'lighter';
      const rim = ctx.createLinearGradient(wipeX - 12, 0, wipeX + 5, 0);
      rim.addColorStop(0, 'rgba(255,255,255,0)');
      rim.addColorStop(0.75, 'rgba(255,255,255,0.68)');
      rim.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = rim;
      ctx.fillText(syllText, x, y);
    }

    ctx.restore();
  }

  private drawConstellationLinks(
    ctx: CanvasRenderingContext2D,
    nowSec: number,
    beat: number
  ): void {
    if (this.anchors.length < 2) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 1; i < this.anchors.length; i++) {
      const a = this.anchors[i - 1];
      const b = this.anchors[i];
      const age = nowSec - b.litAt;
      const alpha = Math.max(0.1, Math.min(0.55, 0.55 - age * 0.07)) * (0.85 + beat * 0.25);

      ctx.strokeStyle = this.coverTheme.glowRgba(alpha);
      ctx.lineWidth = 0.95;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      const midX = (a.x + b.x) * 0.5;
      const midY = (a.y + b.y) * 0.5 - Math.sin(i * 1.4) * 16;
      ctx.quadraticCurveTo(midX, midY, b.x, b.y);
      ctx.stroke();

      ctx.fillStyle = `rgba(255, 255, 255, ${(alpha * 0.95).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(b.x, b.y, 1.6 + beat * 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawStormMicroArc(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    height: number
  ): void {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = 'rgba(224, 242, 254, 0.85)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(x, y - height * 0.9);
    const segs = 5;
    for (let i = 1; i <= segs; i++) {
      const sy = y - height * 0.9 + (i / segs) * height * 1.05;
      const jx = x + (Math.random() - 0.5) * 18;
      ctx.lineTo(jx, sy);
    }
    ctx.stroke();
    ctx.restore();
  }

  public renderFrame(
    track: SongTrack,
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
      this.anchors = [];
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

    const bpm = settings.bpmOverride ?? track.mood.bpm ?? 108;
    const audio = beatEngine.sample(
      nowSec,
      dt,
      bpm,
      isPlaying,
      track.mood.energy,
      settings.reactiveStrength
    );

    // Purposeful beat event: occasional shooting meteor in Constellation sky only
    if (
      audio.isBeatHit &&
      !this.reducedMotion &&
      mode === 'constellation' &&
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

    // Update meteors
    for (let i = this.meteors.length - 1; i >= 0; i--) {
      const m = this.meteors[i];
      m.life += dt;
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      if (m.life >= m.maxLife) this.meteors.splice(i, 1);
    }

    // Update user-triggered click ripples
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

    // 1. Minimal Midnight-Blue / Obsidian Stage + Blurred Album Art + Atmospheric Mode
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

    // 2. Minimal Luminous Audio Filament Wave
    drawHorizonWave(ctx, w, h, audio, this.coverTheme);

    // 3. Active lyric line calculation
    const adjustedMs = currentMs - settings.audioOffsetMs;
    const { activeIndex, isBetween } = findActiveLineState(track.lines, adjustedMs);

    if (activeIndex !== this.lastLineIndex) {
      this.lastLineIndex = activeIndex;
      this.anchors = [];
      this.lastSyllableKey = '';
      for (const p of this.particles) {
        if (p.kind === 'flame' || p.kind === 'droplet' || p.kind === 'starburst') {
          p.life = Math.max(p.life, p.maxLife * 0.72);
        }
      }
    }

    const fontFamily = getFontFamily(settings.fontStyle);
    const activeLine = activeIndex >= 0 ? track.lines[activeIndex] : track.lines[0];
    const centerX = w * 0.5;
    const centerY = h * 0.48;
    const align: 'center' | 'left' = settings.layout === 'editorial' ? 'left' : 'center';
    const maxLineW = Math.min(w * 0.84, settings.layout === 'editorial' ? 960 : 1120);

    // 4. Neighbor lines in crisp translucent white
    if (settings.showNeighbors && track.lines.length > 1) {
      const prevLine = activeIndex > 0 ? track.lines[activeIndex - 1] : null;
      const nextLine =
        activeIndex >= 0 && activeIndex + 1 < track.lines.length
          ? track.lines[activeIndex + 1]
          : activeIndex === -1 && track.lines[1]
            ? track.lines[1]
            : null;

      ctx.save();
      const neighborFontSize = Math.max(18, Math.min(32, Math.min(w, h) * 0.034));
      ctx.font = `500 ${neighborFontSize}px ${fontFamily}`;
      ctx.textAlign = align;
      const nx = align === 'center' ? centerX : centerX - maxLineW * 0.5;

      if (prevLine) {
        ctx.fillStyle = 'rgba(248, 250, 252, 0.25)';
        ctx.fillText(prevLine.text, nx, h * 0.23, maxLineW);
      }
      if (nextLine) {
        ctx.fillStyle = 'rgba(248, 250, 252, 0.26)';
        ctx.fillText(nextLine.text, nx, h * 0.77, maxLineW);
      }
      ctx.restore();
    }

    // 5. Active line with clean typography, subtle beat breath & purposeful wipe FX
    if (activeLine) {
      const dynamicSize = computeDynamicFontSize(
        activeLine.text,
        w,
        h,
        Boolean(activeLine.isPeak),
        settings.layout,
        settings.manualWordScale
      );
      const letterSpacing = activeLine.text.length <= 16 ? 1.6 : 0.35;
      const { rows } = this.layoutWords(
        activeLine,
        dynamicSize,
        fontFamily,
        maxLineW,
        centerX,
        centerY,
        align,
        letterSpacing
      );

      // Refined optical beat lift (purposeful, never jumpy)
      const beatScale = 1 + (this.reducedMotion ? 0 : audio.beat * (activeLine.isPeak ? 0.032 : 0.018));
      ctx.save();
      ctx.translate(centerX, centerY);
      ctx.scale(beatScale, beatScale);
      ctx.translate(-centerX, -centerY);

      if (mode === 'constellation') {
        this.drawConstellationLinks(ctx, nowSec, audio.beat);
      }

      // Eyebrow label: peak section OR minimal song title during intro gap
      if (activeIndex === -1) {
        ctx.save();
        const labelSize = Math.max(11, Math.round(Math.min(w, h) * 0.016));
        ctx.font = `500 ${labelSize}px "Manrope", system-ui, sans-serif`;
        ctx.textAlign = align;
        ctx.fillStyle = this.coverTheme.softHex;
        ctx.globalAlpha = 0.85;
        const lx = align === 'center' ? centerX : centerX - maxLineW * 0.5;
        ctx.fillText(`${track.title} · ${track.artist}`, lx, rows[0][0].y - dynamicSize * 1.18);
        ctx.restore();
      } else if (activeLine.isPeak && activeLine.sectionLabel) {
        ctx.save();
        const labelSize = Math.max(11, Math.round(Math.min(w, h) * 0.016));
        ctx.font = `600 ${labelSize}px "Manrope", system-ui, sans-serif`;
        ctx.textAlign = align;
        ctx.fillStyle = this.coverTheme.softHex;
        ctx.globalAlpha = 0.86;
        const lx = align === 'center' ? centerX : centerX - maxLineW * 0.5;
        ctx.fillText(activeLine.sectionLabel, lx, rows[0][0].y - dynamicSize * 1.18);
        ctx.restore();
      }

      // Subtle shimmering water reflection cleanly beneath active baseline
      if (mode === 'tide') {
        ctx.save();
        ctx.font = `700 ${dynamicSize}px ${fontFamily}`;
        ctx.textAlign = 'left';
        const lastRow = rows[rows.length - 1];
        const baseY = lastRow[0].y;
        const mirrorY = baseY + dynamicSize * 0.16;
        ctx.translate(0, mirrorY);
        ctx.scale(1, -0.32);
        ctx.translate(0, -baseY);
        const refGrad = ctx.createLinearGradient(0, baseY, 0, baseY - dynamicSize * 0.9);
        refGrad.addColorStop(0, this.coverTheme.glowRgba(0.2));
        refGrad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = refGrad;
        for (const pw of lastRow) {
          ctx.fillText(pw.text, pw.x + Math.sin(nowSec * 2.4 + pw.x * 0.025) * 2.6, baseY);
        }
        ctx.restore();
      }

      ctx.font = `700 ${dynamicSize}px ${fontFamily}`;
      ctx.textAlign = 'left';
      if ('letterSpacing' in ctx) {
        (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${letterSpacing}px`;
      }

      let frontierX = 0;
      let frontierY = 0;
      let hasFrontier = false;

      // Pass A: Crisp translucent unsung white text (brighter during intro so it looks intentional)
      for (const row of rows) {
        for (const pw of row) {
          ctx.fillStyle =
            activeIndex === -1
              ? 'rgba(248, 250, 252, 0.72)'
              : 'rgba(248, 250, 252, 0.24)';
          ctx.fillText(pw.text, pw.x, pw.y);
        }
      }

      // Pass B: True syllable-by-syllable luminous wipe masks
      if (activeIndex >= 0) {
        for (const row of rows) {
          for (const pw of row) {
            for (let sIdx = 0; sIdx < pw.syllables.length; sIdx++) {
              const s = pw.syllables[sIdx];
              const dur = Math.max(40, s.endMs - s.startMs);
              let progress = 0;
              if (adjustedMs >= s.endMs) {
                progress = 1;
              } else if (adjustedMs > s.startMs) {
                progress = (adjustedMs - s.startMs) / dur;
              }

              if (progress > 0 && progress < 1) {
                const pop = 1 + Math.sin(progress * Math.PI) * 0.055;
                ctx.save();
                const cx = s.x + s.width * 0.5;
                const cy = pw.y - dynamicSize * 0.35;
                ctx.translate(cx, cy);
                ctx.scale(pop, pop);
                ctx.translate(-cx, -cy);

                this.drawWipedSyllable(
                  ctx,
                  mode,
                  s.text,
                  s.x,
                  pw.y,
                  s.width,
                  dynamicSize,
                  progress,
                  nowSec,
                  audio.beat,
                  settings.wipeIntensity
                );
                ctx.restore();

                frontierX = s.x + s.width * progress;
                frontierY = pw.y;
                hasFrontier = true;

                const sKey = `${activeIndex}-${pw.wordIndex}-${sIdx}`;
                if (sKey !== this.lastSyllableKey) {
                  this.lastSyllableKey = sKey;
                  if (mode === 'constellation') {
                    this.anchors.push({
                      x: s.x + s.width * 0.5,
                      y: pw.y - dynamicSize * 0.34,
                      wordIndex: pw.wordIndex,
                      syllableIndex: sIdx,
                      litAt: nowSec,
                      energy: 1,
                    });
                  }
                }
              } else if (progress >= 1) {
                this.drawWipedSyllable(
                  ctx,
                  mode,
                  s.text,
                  s.x,
                  pw.y,
                  s.width,
                  dynamicSize,
                  1,
                  nowSec,
                  audio.beat * 0.5,
                  settings.wipeIntensity * 0.78
                );
              }
            }
          }
        }
      }

      if ('letterSpacing' in ctx) {
        (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '0px';
      }

      // Pass C: Soft restrained frontier glow (never blows out into a white rectangle!)
      if (hasFrontier && isPlaying && !this.reducedMotion && nowSec - this.lastSpawnAt > 0.016) {
        this.lastSpawnAt = nowSec;
        spawnFrontierParticles(
          this.particles,
          mode,
          frontierX,
          frontierY,
          dynamicSize,
          settings.wipeIntensity * settings.particleDensity,
          dt
        );

        if (mode === 'storm' && Math.random() < 0.4) {
          this.drawStormMicroArc(ctx, frontierX, frontierY, dynamicSize);
        }

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const sprites = getSprites();
        const flareR = Math.max(
          26,
          dynamicSize * (mode === 'inferno' ? 0.68 : 0.54) * settings.wipeIntensity
        );
        const flareSprite =
          mode === 'inferno'
            ? sprites.softGlowWarm
            : mode === 'aurora'
              ? sprites.softGlowEmerald
              : sprites.softGlowCool;
        ctx.globalAlpha = mode === 'inferno' ? 0.52 : 0.44;
        ctx.drawImage(
          flareSprite,
          frontierX - flareR,
          frontierY - dynamicSize * 0.34 - flareR,
          flareR * 2,
          flareR * 2
        );
        ctx.restore();
      }

      // Minimal hairline peak chorus progress rule
      if (activeLine.isPeak && !isBetween) {
        const lineSpan = Math.min(w * 0.36, 280);
        const lineP = Math.max(
          0,
          Math.min(
            1,
            (adjustedMs - activeLine.startMs) / Math.max(400, activeLine.endMs - activeLine.startMs)
          )
        );
        const lastRow = rows[rows.length - 1];
        const uy = lastRow[0].y + dynamicSize * 0.26;
        const uxStart =
          align === 'center' ? centerX - lineSpan * lineP * 0.5 : centerX - maxLineW * 0.5;
        ctx.save();
        ctx.globalAlpha = 0.68;
        ctx.fillStyle = this.coverTheme.hex;
        ctx.fillRect(uxStart, uy, lineSpan * lineP, 1.4);
        ctx.restore();
      }

      ctx.restore();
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

    // 7. Subtle cinema film grain finish
    if (settings.filmGrain) {
      drawFilmGrain(ctx, w, h, nowSec);
    }

    ctx.restore();
    return audio;
  }
}
