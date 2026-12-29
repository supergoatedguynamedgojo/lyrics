import type { LyricLine, LyricSyllable, LyricWord, SyncTier } from '../types/lyrics';

export interface ParsedLyricResult {
  lines: LyricLine[];
  syncTier: SyncTier;
  isEstimatedTiming: boolean;
  durationMs: number;
  offsetMs: number;
}

function parseTimestampToken(raw: string): number | null {
  const match = raw.match(/(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?/);
  if (!match) return null;
  const mins = parseInt(match[1], 10);
  const secs = parseInt(match[2], 10);
  const fracRaw = match[3] ?? '0';
  const ms =
    fracRaw.length === 1
      ? parseInt(fracRaw, 10) * 100
      : fracRaw.length === 2
        ? parseInt(fracRaw, 10) * 10
        : parseInt(fracRaw.slice(0, 3), 10);
  return mins * 60_000 + secs * 1000 + ms;
}

/**
 * Splits a single word into natural phonetic-ish syllable chunks
 * so wipes flow smoothly even when upstream APIs provide only word or line sync.
 */
export function splitWordIntoSyllables(word: string): string[] {
  const clean = word.trim();
  if (!clean) return [];
  if (clean.length <= 3) return [clean];

  // Match vowel clusters with consonant onset/coda approximations
  const regex = /[^aeiouyAEIOUY]*[aeiouyAEIOUY]+(?:[^aeiouyAEIOUY](?![aeiouyAEIOUY]))?/g;
  const matches = clean.match(regex);
  if (!matches || matches.length === 0) return [clean];

  // Ensure exact reconstruction (append any leftover trailing consonants)
  const joined = matches.join('');
  if (joined.length < clean.length) {
    matches[matches.length - 1] += clean.slice(joined.length);
  }
  return matches.filter(Boolean);
}

/**
 * Builds weighted syllable timings across a given [startMs, endMs] word window.
 */
export function buildSyllablesForWord(
  text: string,
  startMs: number,
  endMs: number
): LyricSyllable[] {
  const chunks = splitWordIntoSyllables(text);
  if (chunks.length <= 1) {
    return [{ text, startMs, endMs: Math.max(startMs + 80, endMs) }];
  }
  const safeEnd = Math.max(startMs + chunks.length * 40, endMs);
  const totalLen = chunks.reduce((sum, c) => sum + Math.max(1, c.length), 0);
  let cursor = startMs;
  return chunks.map((chunk, i) => {
    const isLast = i === chunks.length - 1;
    const share = (Math.max(1, chunk.length) / totalLen) * (safeEnd - startMs);
    const sEnd = isLast ? safeEnd : Math.round(cursor + share);
    const item: LyricSyllable = {
      text: chunk,
      startMs: Math.round(cursor),
      endMs: Math.max(Math.round(cursor) + 30, sEnd),
    };
    cursor = item.endMs;
    return item;
  });
}

/**
 * Distributes word timings evenly weighted by character count across a line window.
 */
export function buildWordsForLine(
  lineText: string,
  startMs: number,
  endMs: number
): LyricWord[] {
  const tokens = lineText.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const totalWeight = tokens.reduce((sum, w) => sum + Math.max(1.5, w.length + 0.6), 0);
  const span = Math.max(400, endMs - startMs);
  // Leave slight breath pause at end of long lines so wipe finishes cleanly
  const activeSpan = span * 0.94;
  let cursor = startMs;

  return tokens.map((word, idx) => {
    const weight = Math.max(1.5, word.length + 0.6);
    const isLast = idx === tokens.length - 1;
    const wEnd = isLast
      ? Math.round(startMs + activeSpan)
      : Math.round(cursor + (weight / totalWeight) * activeSpan);
    const safeEnd = Math.max(Math.round(cursor) + 60, wEnd);
    const syllables = buildSyllablesForWord(word, Math.round(cursor), safeEnd);
    cursor = safeEnd;
    return {
      text: word,
      startMs: syllables[0].startMs,
      endMs: syllables[syllables.length - 1].endMs,
      syllables,
    };
  });
}

/**
 * Parses NetEase YRC syllable-synced format:
 * [12340,3420](12340,220,0)Hel(12560,260,0)lo (12820,400,0)world
 */
export function parseYrcLyrics(raw: string, fallbackDurationMs = 180_000): ParsedLyricResult | null {
  const lineRegex = /^\[(\d+),(\d+)\](.+)$/;
  const tokenRegex = /\((\d+),(\d+),\d+\)([^\(]*)/g;
  const parsedLines: LyricLine[] = [];

  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('{')) continue;
    const match = trimmed.match(lineRegex);
    if (!match) continue;
    const lineStart = parseInt(match[1], 10);
    const lineDur = parseInt(match[2], 10);
    const body = match[3];

    const rawTokens: { text: string; startMs: number; endMs: number }[] = [];
    let tMatch: RegExpExecArray | null;
    tokenRegex.lastIndex = 0;
    while ((tMatch = tokenRegex.exec(body)) !== null) {
      const s = parseInt(tMatch[1], 10);
      const d = Math.max(40, parseInt(tMatch[2], 10));
      const txt = tMatch[3];
      if (!txt) continue;
      rawTokens.push({ text: txt, startMs: s, endMs: s + d });
    }

    if (rawTokens.length === 0) continue;

    // Group adjacent syllable tokens (no trailing space) into words
    const words: LyricWord[] = [];
    let curSylls: LyricSyllable[] = [];
    let curWordText = '';

    const flushWord = () => {
      if (!curWordText.trim() || curSylls.length === 0) {
        curSylls = [];
        curWordText = '';
        return;
      }
      words.push({
        text: curWordText.trim(),
        startMs: curSylls[0].startMs,
        endMs: curSylls[curSylls.length - 1].endMs,
        syllables: curSylls.map((s) => ({ ...s, text: s.text.replace(/\s+/g, '') })).filter((s) => s.text),
      });
      curSylls = [];
      curWordText = '';
    };

    for (const tok of rawTokens) {
      const endsWithSpace = /\s$/.test(tok.text);
      const startsWithSpace = /^\s/.test(tok.text);
      if (startsWithSpace && curSylls.length > 0) {
        flushWord();
      }
      const cleaned = tok.text.trim();
      if (cleaned) {
        curSylls.push({ text: cleaned, startMs: tok.startMs, endMs: tok.endMs });
        curWordText += tok.text;
      }
      if (endsWithSpace) {
        flushWord();
      }
    }
    flushWord();

    const text = words.map((w) => w.text).join(' ').trim();
    if (!text) continue;
    // Filter out credits metadata lines like "作词 : ..."
    if (/^(作词|作曲|编曲|制作人|Lyricist|Composer|Arranger)\s*[:：]/i.test(text)) continue;

    parsedLines.push({
      index: parsedLines.length,
      text,
      startMs: lineStart,
      endMs: Math.max(lineStart + lineDur, words[words.length - 1]?.endMs ?? lineStart + 2500),
      words,
      energy: 0.5,
    });
  }

  if (parsedLines.length < 2) return null;
  const lastEnd = parsedLines[parsedLines.length - 1].endMs;
  const hasMultipleSyllablesPerWord = parsedLines.some((l) =>
    l.words.some((w) => w.syllables.length > 1)
  );

  return {
    lines: parsedLines,
    syncTier: hasMultipleSyllablesPerWord ? 'syllable' : 'word',
    isEstimatedTiming: false,
    durationMs: Math.max(fallbackDurationMs, lastEnd + 4000),
    offsetMs: 0,
  };
}

/**
 * Parses Enhanced LRC (syllable/word `<mm:ss.xx>` tags inside lines)
 * OR standard time-synced LRC (`[mm:ss.xx]line`).
 */
export function parseLrcLyrics(raw: string, fallbackDurationMs = 180_000): ParsedLyricResult | null {
  let offsetMs = 0;
  const rawEntries: {
    startMs: number;
    content: string;
  }[] = [];

  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const offsetMatch = trimmed.match(/^\[offset:([+-]?\d+)\]/i);
    if (offsetMatch) {
      offsetMs = parseInt(offsetMatch[1], 10);
      continue;
    }

    // Skip metadata tags like [ar:], [ti:], [al:], [by:]
    if (/^\[[a-zA-Z]+:.*\]$/.test(trimmed)) continue;

    const tsMatches = [...trimmed.matchAll(/\[(\d{1,2}:\d{2}(?:[.:]\d{1,3})?)\]/g)];
    if (tsMatches.length === 0) continue;

    const lastTag = tsMatches[tsMatches.length - 1];
    const content = trimmed.slice((lastTag.index ?? 0) + lastTag[0].length).trim();
    if (!content) continue;

    for (const m of tsMatches) {
      const ms = parseTimestampToken(m[1]);
      if (ms !== null) {
        rawEntries.push({ startMs: Math.max(0, ms + offsetMs), content });
      }
    }
  }

  if (rawEntries.length === 0) return null;
  rawEntries.sort((a, b) => a.startMs - b.startMs);

  const enhancedTagRegex = /<(\d{1,2}:\d{2}(?:[.:]\d{1,3})?)>([^<]*)/g;
  const hasEnhancedTags = rawEntries.some((e) => /<\d{1,2}:\d{2}(?:[.:]\d{1,3})?>/.test(e.content));
  let multiSyllableDetected = false;

  const lines: LyricLine[] = rawEntries.map((entry, idx) => {
    const nextStart = rawEntries[idx + 1]?.startMs;
    const defaultEnd = nextStart
      ? Math.max(entry.startMs + 450, nextStart - 80)
      : entry.startMs + Math.max(2500, Math.min(5500, entry.content.length * 110));

    if (hasEnhancedTags && /<\d{1,2}:\d{2}(?:[.:]\d{1,3})?>/.test(entry.content)) {
      const rawSegs: { startMs: number; text: string }[] = [];
      let m: RegExpExecArray | null;
      enhancedTagRegex.lastIndex = 0;
      while ((m = enhancedTagRegex.exec(entry.content)) !== null) {
        const ms = parseTimestampToken(m[1]);
        if (ms === null) continue;
        rawSegs.push({ startMs: Math.max(0, ms + offsetMs), text: m[2] });
      }

      const words: LyricWord[] = [];
      let curSylls: LyricSyllable[] = [];
      let curText = '';

      const flush = () => {
        if (!curText.trim() || curSylls.length === 0) {
          curSylls = [];
          curText = '';
          return;
        }
        if (curSylls.length > 1) multiSyllableDetected = true;
        words.push({
          text: curText.trim(),
          startMs: curSylls[0].startMs,
          endMs: curSylls[curSylls.length - 1].endMs,
          syllables: curSylls,
        });
        curSylls = [];
        curText = '';
      };

      for (let i = 0; i < rawSegs.length; i++) {
        const seg = rawSegs[i];
        const nextSeg = rawSegs[i + 1];
        const segEnd = nextSeg
          ? Math.max(seg.startMs + 50, nextSeg.startMs)
          : Math.max(seg.startMs + 300, defaultEnd);

        const startsSpace = /^\s/.test(seg.text);
        const endsSpace = /\s$/.test(seg.text);
        const pieces = seg.text.trim().split(/\s+/).filter(Boolean);

        if (startsSpace && curSylls.length > 0) flush();

        if (pieces.length === 1) {
          curSylls.push({ text: pieces[0], startMs: seg.startMs, endMs: segEnd });
          curText += seg.text;
          if (endsSpace) flush();
        } else if (pieces.length > 1) {
          // Multiple words under one tag — distribute time cleanly
          flush();
          const built = buildWordsForLine(seg.text.trim(), seg.startMs, segEnd);
          words.push(...built);
        }
      }
      flush();

      const plainText = words.map((w) => w.text).join(' ').trim();
      const lineEnd = words[words.length - 1]?.endMs ?? defaultEnd;
      return {
        index: idx,
        text: plainText,
        startMs: entry.startMs,
        endMs: Math.max(entry.startMs + 400, Math.min(lineEnd, nextStart ?? lineEnd)),
        words,
        energy: 0.5,
      };
    }

    const cleanText = entry.content.replace(/<\d{1,2}:\d{2}(?:[.:]\d{1,3})?>/g, '').trim();
    const cappedEnd = Math.min(defaultEnd, entry.startMs + Math.max(2200, cleanText.length * 160));
    const words = buildWordsForLine(cleanText, entry.startMs, cappedEnd);

    return {
      index: idx,
      text: cleanText,
      startMs: entry.startMs,
      endMs: Math.max(entry.startMs + 450, cappedEnd),
      words,
      energy: 0.5,
    };
  }).filter((l) => l.text.length > 0);

  // Re-index consecutively
  lines.forEach((l, i) => {
    l.index = i;
  });

  if (lines.length === 0) return null;
  const lastEnd = lines[lines.length - 1].endMs;

  return {
    lines,
    syncTier: hasEnhancedTags ? (multiSyllableDetected ? 'syllable' : 'word') : 'line',
    isEstimatedTiming: !hasEnhancedTags,
    durationMs: Math.max(fallbackDurationMs, lastEnd + 3500),
    offsetMs,
  };
}

/**
 * Parses plain unsynced lyrics into smoothly paced timed lines.
 */
export function parsePlainLyrics(raw: string, fallbackDurationMs = 180_000): ParsedLyricResult {
  const rawLines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^\[.*\]$/.test(l));

  if (rawLines.length === 0) {
    return {
      lines: [],
      syncTier: 'plain',
      isEstimatedTiming: true,
      durationMs: fallbackDurationMs,
      offsetMs: 0,
    };
  }

  const introMs = 3000;
  const outroMs = 6000;
  const usableSpan = Math.max(rawLines.length * 3000, fallbackDurationMs - introMs - outroMs);
  const perLineWeights = rawLines.map((l) => Math.max(6, Math.min(48, l.length)) + 6);
  const totalWeight = perLineWeights.reduce((a, b) => a + b, 0);

  let cursor = introMs;
  const lines: LyricLine[] = rawLines.map((text, idx) => {
    const dur = Math.max(2200, Math.round((perLineWeights[idx] / totalWeight) * usableSpan));
    const startMs = Math.round(cursor);
    const endMs = startMs + dur - 180;
    cursor += dur;
    return {
      index: idx,
      text,
      startMs,
      endMs: Math.max(startMs + 1000, endMs),
      words: buildWordsForLine(text, startMs, Math.max(startMs + 1000, endMs)),
      energy: 0.5,
    };
  });

  return {
    lines,
    syncTier: 'plain',
    isEstimatedTiming: true,
    durationMs: Math.max(fallbackDurationMs, cursor + outroMs),
    offsetMs: 0,
  };
}

/**
 * Smart multi-format parser preferring syllable-synced -> word-synced -> time-synced -> plain.
 */
export function parseBestLyrics(
  sources: { yrc?: string | null; enhancedLrc?: string | null; lrc?: string | null; plain?: string | null },
  durationMs = 180_000
): ParsedLyricResult {
  if (sources.yrc) {
    const yrcParsed = parseYrcLyrics(sources.yrc, durationMs);
    if (yrcParsed && yrcParsed.lines.length >= 2) return yrcParsed;
  }
  if (sources.enhancedLrc) {
    const elrc = parseLrcLyrics(sources.enhancedLrc, durationMs);
    if (elrc && elrc.lines.length >= 2 && (elrc.syncTier === 'syllable' || elrc.syncTier === 'word')) {
      return elrc;
    }
  }
  if (sources.lrc) {
    const lrc = parseLrcLyrics(sources.lrc, durationMs);
    if (lrc && lrc.lines.length >= 2) return lrc;
  }
  return parsePlainLyrics(sources.plain ?? '', durationMs);
}

/**
 * Formats milliseconds into m:ss for UI readouts.
 */
export function formatTimeMs(ms: number): string {
  const safe = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}
