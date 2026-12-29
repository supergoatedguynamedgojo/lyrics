import type {
  HighlightSegment,
  LyricLine,
  SongMoodProfile,
  VisualMode,
} from '../types/lyrics';
import { createMoodProfile } from './moods';

const MODE_KEYWORDS: Record<VisualMode, string[]> = {
  inferno: [
    'fire', 'flame', 'burn', 'burning', 'ash', 'ashes', 'ember', 'heat', 'blaze',
    'smoke', 'hell', 'wild', 'ignite', 'spark', 'fever', 'sun', 'molten', 'scream',
    'rage', 'run', 'alive', 'explode', 'gasoline', 'lighter', 'phoenix',
  ],
  tide: [
    'water', 'ocean', 'sea', 'wave', 'waves', 'tide', 'rain', 'drown', 'swim',
    'deep', 'blue', 'river', 'tears', 'cry', 'flow', 'drift', 'float', 'shore',
    'storm', 'flood', 'underwater', 'dive', 'glass', 'mist', 'ripple',
  ],
  constellation: [
    'star', 'stars', 'sky', 'moon', 'galaxy', 'space', 'orbit', 'night', 'dream',
    'light', 'lights', 'shine', 'constellation', 'heaven', 'astral', 'cosmos',
    'midnight', 'nebula', 'universe', 'gravity', 'comet', 'glow', 'satellite',
  ],
  aurora: [
    'aurora', 'ice', 'snow', 'cold', 'frozen', 'winter', 'breeze', 'wind',
    'emerald', 'northern', 'horizon', 'silk', 'breathe', 'cloud', 'clouds',
    'silver', 'crystal', 'echo', 'wonder', 'bloom', 'glowing',
  ],
  storm: [
    'thunder', 'lightning', 'electric', 'bass', 'beat', 'pulse', 'rush', 'crash',
    'boom', 'loud', 'fast', 'power', 'break', 'shatter', 'danger', 'speed',
    'tonight', 'party', 'jump', 'higher', 'energy', 'drop', 'heart', 'beating',
  ],
  noir: [
    'shadow', 'shadows', 'dark', 'gold', 'velvet', 'ghost', 'memory', 'alone',
    'silence', 'whisper', 'late', 'cigarette', 'wine', 'slow', 'slowly', 'gone',
    'broken', 'fade', 'fading', 'street', 'midnight', 'forever', 'goodbye',
  ],
};

function normalizeLineKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Classifies lyric mood, energy level, and estimated BPM deterministically.
 */
export function classifyLyricMood(lines: LyricLine[], title = '', artist = ''): SongMoodProfile {
  const fullText = `${title} ${artist} ${lines.map((l) => l.text).join(' ')}`.toLowerCase();
  const tokens = fullText.split(/[^a-z0-9]+/).filter(Boolean);

  const scores: Record<VisualMode, number> = {
    inferno: 0.4,
    tide: 0.35,
    constellation: 0.45,
    aurora: 0.2,
    storm: 0.25,
    noir: 0.3,
  };

  for (const tok of tokens) {
    (Object.keys(MODE_KEYWORDS) as VisualMode[]).forEach((mode) => {
      if (MODE_KEYWORDS[mode].includes(tok)) {
        scores[mode] += 1;
      }
    });
  }

  let bestMode: VisualMode = 'constellation';
  let maxScore = -1;
  (Object.keys(scores) as VisualMode[]).forEach((mode) => {
    if (scores[mode] > maxScore) {
      maxScore = scores[mode];
      bestMode = mode;
    }
  });

  // Estimate energy from words-per-second density and punctuation
  let totalWords = 0;
  let totalSeconds = 0;
  let exclamations = 0;
  for (const l of lines) {
    totalWords += Math.max(1, l.words.length);
    totalSeconds += Math.max(0.5, (l.endMs - l.startMs) / 1000);
    if (l.text.includes('!')) exclamations += 1;
  }
  const wps = totalSeconds > 0 ? totalWords / totalSeconds : 2.1;
  const rawEnergy = Math.min(1, Math.max(0.25, (wps - 1.0) / 2.6 + exclamations * 0.04));
  const bpm = Math.round(Math.min(148, Math.max(72, 74 + rawEnergy * 64)));

  return createMoodProfile(bestMode, {
    energy: Number(rawEnergy.toFixed(2)),
    bpm,
  });
}

/**
 * Scores every line and detects the best song parts (Chorus, Peak Hook, Bridge, Climax).
 */
export function analyzeSongStructure(lines: LyricLine[], durationMs = 180_000): {
  lines: LyricLine[];
  highlights: HighlightSegment[];
} {
  if (lines.length === 0) {
    return { lines: [], highlights: [] };
  }

  const freqMap = new Map<string, number>();
  for (const l of lines) {
    const key = normalizeLineKey(l.text);
    if (key.length >= 4) {
      freqMap.set(key, (freqMap.get(key) ?? 0) + 1);
    }
  }

  const safeDur = Math.max(durationMs, lines[lines.length - 1].endMs + 1000);

  const scoredLines: LyricLine[] = lines.map((line, i) => {
    const key = normalizeLineKey(line.text);
    const repeatCount = freqMap.get(key) ?? 1;
    const repeatScore = Math.min(1, (repeatCount - 1) / 2.5);

    const pos = line.startMs / safeDur;
    // Pop/rock songs peak around 26%-48% (Chorus 1) and 58%-88% (Final Chorus/Climax)
    const arcBoost =
      pos > 0.58 && pos < 0.88
        ? 0.36
        : pos > 0.22 && pos < 0.48
          ? 0.26
          : pos < 0.14
            ? -0.14
            : 0.04;

    const wordLen = line.words.length;
    const hookBrevity = wordLen >= 2 && wordLen <= 8 ? 0.22 : 0.08;
    const punctBoost = /[!?]/.test(line.text) ? 0.12 : 0;

    const energy = Math.min(
      1,
      Math.max(0.18, 0.28 + repeatScore * 0.46 + arcBoost + hookBrevity * 0.5 + punctBoost)
    );

    return {
      ...line,
      energy: Number(energy.toFixed(3)),
      isPeak: false,
      sectionLabel: undefined,
    };
  });

  // Group into sliding windows of 3–4 consecutive lines to find the highest-scoring segments
  const winSize = Math.min(4, Math.max(2, Math.floor(scoredLines.length / 4)));
  const candidates: { start: number; end: number; score: number }[] = [];

  for (let i = 0; i <= scoredLines.length - winSize; i++) {
    let sum = 0;
    for (let j = i; j < i + winSize; j++) {
      sum += scoredLines[j].energy;
    }
    const avg = (sum / winSize) * 100;
    candidates.push({ start: i, end: i + winSize - 1, score: Math.round(avg) });
  }

  candidates.sort((a, b) => b.score - a.score);

  const selected: HighlightSegment[] = [];
  const used = new Set<number>();
  const usedLabels = new Set<string>();

  for (const cand of candidates) {
    if (selected.length >= 3) break;
    let overlaps = false;
    for (let idx = cand.start - 1; idx <= cand.end + 1; idx++) {
      if (used.has(idx)) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) continue;

    for (let idx = cand.start; idx <= cand.end; idx++) used.add(idx);

    const startMs = scoredLines[cand.start].startMs;
    const endMs = scoredLines[cand.end].endMs;
    const pos = startMs / safeDur;

    const repeatedInside = scoredLines
      .slice(cand.start, cand.end + 1)
      .some((l) => (freqMap.get(normalizeLineKey(l.text)) ?? 1) >= 2);

    const rank = selected.length;
    let label: string;
    if (rank === 0) {
      label = repeatedInside ? 'Peak Chorus' : 'Main Highlight';
    } else if (pos > 0.62 && !usedLabels.has('Final Climax')) {
      label = 'Final Climax';
    } else if (pos >= 0.2 && pos < 0.5 && repeatedInside && !usedLabels.has('First Chorus')) {
      label = 'First Chorus';
    } else if (pos < 0.22 && !usedLabels.has('Opening Verse')) {
      label = 'Opening Verse';
    } else if (!usedLabels.has('Bridge Lift')) {
      label = 'Bridge Lift';
    } else {
      label = 'Peak Moment';
    }
    usedLabels.add(label);

    const reason =
      rank === 0
        ? repeatedInside
          ? 'Strongest recurring hook & peak phrasing'
          : 'Highest lyric energy & emotional apex'
        : repeatedInside
          ? 'High-impact refrain return'
          : 'Contrasting dynamic moment';

    selected.push({
      id: `hl-${cand.start}-${cand.end}`,
      label,
      reason,
      startLineIndex: cand.start,
      endLineIndex: cand.end,
      startMs,
      endMs,
      score: cand.score,
    });
  }

  selected.sort((a, b) => a.startMs - b.startMs);

  // Mark lines belonging to highlights
  for (const seg of selected) {
    for (let idx = seg.startLineIndex; idx <= seg.endLineIndex; idx++) {
      scoredLines[idx].isPeak = true;
      scoredLines[idx].sectionLabel = seg.label;
    }
  }

  return { lines: scoredLines, highlights: selected };
}

/**
 * Computes responsive font size for variable-length lyric lines so short hooks
 * appear monumental while long verses stay balanced and readable.
 */
export function computeDynamicFontSize(
  text: string,
  viewportWidth: number,
  viewportHeight: number,
  isPeak: boolean,
  layout: string,
  manualScale = 1
): number {
  const len = Math.max(1, text.trim().length);
  const baseMin = Math.min(viewportWidth, viewportHeight);

  let lengthFactor: number;
  if (len <= 10) lengthFactor = 1.48;
  else if (len <= 18) lengthFactor = 1.24;
  else if (len <= 28) lengthFactor = 1.04;
  else if (len <= 42) lengthFactor = 0.84;
  else lengthFactor = 0.68;

  const layoutFactor =
    layout === 'square' || layout === 'lens'
      ? 1.15
      : layout === 'aura'
        ? 0.86
        : layout === 'stars'
          ? 0.92
          : layout === 'burst'
            ? 1.18
            : layout === 'editorial'
              ? 0.92
              : 1.0;
  const peakFactor = isPeak ? 1.09 : 1.0;
  const basePx = Math.max(28, Math.min(92, baseMin * 0.095));

  const computed = basePx * lengthFactor * layoutFactor * peakFactor * manualScale;
  const maxAllowed = Math.max(40, Math.min(138, viewportWidth * 0.11));
  const minAllowed = Math.max(22, Math.min(34, viewportWidth * 0.042));

  return Math.round(Math.max(minAllowed, Math.min(maxAllowed, computed)));
}

/**
 * Returns the active line index and progress [0..1] for a playback timestamp.
 */
export function findActiveLineState(
  lines: LyricLine[],
  currentMs: number
): { activeIndex: number; isBetween: boolean } {
  if (lines.length === 0) return { activeIndex: -1, isBetween: true };
  if (currentMs < lines[0].startMs) return { activeIndex: -1, isBetween: true };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (currentMs >= line.startMs && currentMs <= line.endMs) {
      return { activeIndex: i, isBetween: false };
    }
    const next = lines[i + 1];
    if (next && currentMs > line.endMs && currentMs < next.startMs) {
      return { activeIndex: i, isBetween: true };
    }
  }

  return { activeIndex: lines.length - 1, isBetween: true };
}
