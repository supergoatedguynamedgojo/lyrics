import type { LyricLine, LyricSyllable, LyricWord, SyncTier } from '../types/lyrics';

export type SyncDisplayMode = 'syllable' | 'word' | 'line';

export const SYNC_TIER_RANK: Record<SyncTier, number> = {
  syllable: 3,
  word: 2,
  line: 1,
  plain: 0,
};

export function syncTierRank(tier: SyncTier): number {
  return SYNC_TIER_RANK[tier] ?? 0;
}

/**
 * Maps a track's real sync tier strictly into the honest visual highlight granularity:
 * syllable -> syllable highlights, word -> whole-word highlights, line/plain -> full-line highlight.
 */
export function getSyncDisplayMode(tier?: SyncTier): SyncDisplayMode {
  if (tier === 'syllable') return 'syllable';
  if (tier === 'word') return 'word';
  return 'line';
}

export function getSyncTierLabel(tier?: SyncTier, compact = false): string {
  switch (tier) {
    case 'syllable':
      return compact ? 'Syllable' : 'Syllable Sync';
    case 'word':
      return compact ? 'Word' : 'Word Sync';
    case 'line':
      return compact ? 'Line' : 'Line Sync';
    default:
      return compact ? 'Estimated' : 'Estimated Pacing';
  }
}

export interface TimingVisualState {
  state: 'past' | 'active' | 'upcoming';
  progress: number; // 0..1
  pulse: number; // 0..1 sin peak while active
}

export function computeTimingState(
  startMs: number,
  endMs: number,
  adjustedMs: number,
  minSpanMs = 40
): TimingVisualState {
  const dur = Math.max(minSpanMs, endMs - startMs);
  if (adjustedMs >= endMs) {
    return { state: 'past', progress: 1, pulse: 0 };
  }
  if (adjustedMs < startMs) {
    return { state: 'upcoming', progress: 0, pulse: 0 };
  }
  const progress = Math.max(0, Math.min(1, (adjustedMs - startMs) / dur));
  return {
    state: 'active',
    progress,
    pulse: Math.sin(progress * Math.PI),
  };
}

export function computeSyllableState(
  syllable: Pick<LyricSyllable, 'startMs' | 'endMs'>,
  adjustedMs: number
): TimingVisualState {
  return computeTimingState(syllable.startMs, syllable.endMs, adjustedMs, 40);
}

export function computeWordState(
  word: Pick<LyricWord, 'startMs' | 'endMs'>,
  adjustedMs: number
): TimingVisualState {
  return computeTimingState(word.startMs, word.endMs, adjustedMs, 60);
}

export function computeLineState(
  line: Pick<LyricLine, 'startMs' | 'endMs'>,
  adjustedMs: number
): TimingVisualState {
  return computeTimingState(line.startMs, line.endMs, adjustedMs, 350);
}

export function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

export function easeInOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

/**
 * Analytical frame-rate-independent critically damped spring (zero overshoot, silky start/settle).
 */
export function stepCriticalSpring(
  value: number,
  velocity: number,
  target: number,
  omega: number,
  dt: number
): { value: number; velocity: number } {
  const safeDt = Math.max(0, Math.min(0.1, dt));
  const exp = Math.exp(-omega * safeDt);
  const delta = value - target;
  const temp = (velocity + omega * delta) * safeDt;
  const nextVelocity = (velocity - omega * temp) * exp;
  const nextValue = target + (delta + temp) * exp;
  if (Math.abs(nextValue - target) < 0.0004 && Math.abs(nextVelocity) < 0.002) {
    return { value: target, velocity: 0 };
  }
  return { value: nextValue, velocity: nextVelocity };
}

/**
 * Computes continuous cross-fade weights across three static pre-rendered optical MIP levels
 * (sharp 0px, soft ~5.5px, heavy ~13.5px) so Lens bokeh glides smoothly with zero per-frame blurs.
 */
export function computeLensBlurWeights(
  blurPx: number,
  softLevel = 5.5,
  heavyLevel = 13.5
): { sharpAlpha: number; softAlpha: number; heavyAlpha: number } {
  const b = Math.max(0, blurPx);
  if (b <= 0.01) {
    return { sharpAlpha: 1, softAlpha: 0, heavyAlpha: 0 };
  }
  if (b < softLevel) {
    const t = b / softLevel;
    // Slight smooth crossfade keeping total visual energy rich
    const s = t * t * (3 - 2 * t);
    return { sharpAlpha: 1 - s, softAlpha: s, heavyAlpha: 0 };
  }
  if (b < heavyLevel) {
    const t = (b - softLevel) / Math.max(0.1, heavyLevel - softLevel);
    const s = t * t * (3 - 2 * t);
    return { sharpAlpha: 0, softAlpha: 1 - s, heavyAlpha: s };
  }
  return { sharpAlpha: 0, softAlpha: 0, heavyAlpha: 1 };
}

export interface ConstellationEnvelope {
  alpha: number; // 0..1 overall fade
  driftY: number; // subtle vertical drift in px
  scale: number; // subtle zoom/breathe scale
  threadProgress: number; // 0..1 filament draw progress
  fadePhase: 'in' | 'hold' | 'out';
}

/**
 * Computes smooth fade-in, hold, and fade-out envelope for constellation star lyrics.
 */
export function computeConstellationEnvelope(
  elapsedInLineSec: number,
  lineEndMs: number,
  nextLineStartMs: number | null,
  adjustedMs: number,
  fadeInSec = 0.56,
  fadeOutSec = 0.52
): ConstellationEnvelope {
  const inT = Math.max(0, Math.min(1, elapsedInLineSec / Math.max(0.1, fadeInSec)));
  const inEase = easeOutCubic(inT);

  // Fade out gently during long instrumental breaks or right before the next line arrives
  let outAlpha = 1;
  let fadePhase: 'in' | 'hold' | 'out' = inT < 1 ? 'in' : 'hold';

  const fadeOutMs = fadeOutSec * 1000;
  if (nextLineStartMs !== null && nextLineStartMs - lineEndMs > 900) {
    // Long pause between lines: gracefully dim out after the line finishes
    const afterEndMs = adjustedMs - (lineEndMs + 220);
    if (afterEndMs > 0) {
      const outT = Math.max(0, Math.min(1, afterEndMs / fadeOutMs));
      outAlpha = 1 - easeInOutCubic(outT) * 0.92;
      fadePhase = 'out';
    }
  } else if (nextLineStartMs !== null && nextLineStartMs > lineEndMs - 100) {
    // Tight transition: whisper fade right at the very tail of the line
    const msLeft = nextLineStartMs - adjustedMs;
    if (msLeft >= 0 && msLeft < 180) {
      const tailT = 1 - msLeft / 180;
      outAlpha = 1 - easeInOutCubic(tailT) * 0.35;
      fadePhase = 'out';
    }
  } else if (nextLineStartMs === null) {
    // Final line of the song: fade gently out after ending
    const afterEndMs = adjustedMs - (lineEndMs + 320);
    if (afterEndMs > 0) {
      const outT = Math.max(0, Math.min(1, afterEndMs / Math.max(600, fadeOutMs * 1.6)));
      outAlpha = 1 - easeInOutCubic(outT);
      fadePhase = 'out';
    }
  }

  const alpha = Math.max(0, Math.min(1, inEase * outAlpha));
  const outAmount = 1 - outAlpha;
  const driftY = (1 - inEase) * 18 - outAmount * 14;
  const scale = 0.955 + inEase * 0.045 + outAmount * 0.032;
  const threadProgress = easeOutCubic(Math.max(0, Math.min(1, elapsedInLineSec / Math.max(0.2, fadeInSec * 1.15))));

  return {
    alpha,
    driftY,
    scale,
    threadProgress,
    fadePhase,
  };
}

/**
 * Per-star staggered entrance reveal inside a constellation line.
 */
export function computeStarReveal(
  elapsedInLineSec: number,
  starIndex: number,
  totalStars: number
): { alpha: number; scale: number; offsetY: number } {
  const stagger = totalStars <= 1 ? 0 : Math.min(0.065, 0.34 / Math.max(1, totalStars - 1));
  const localT = (elapsedInLineSec - starIndex * stagger) / 0.38;
  const clamped = Math.max(0, Math.min(1, localT));
  const eased = easeOutCubic(clamped);
  // Subtle overshoot pop as each star blinks awake
  const overshoot = clamped > 0 && clamped < 1 ? Math.sin(clamped * Math.PI) * 0.22 : 0;
  return {
    alpha: eased,
    scale: 0.25 + eased * 0.75 + overshoot,
    offsetY: (1 - eased) * 14,
  };
}
