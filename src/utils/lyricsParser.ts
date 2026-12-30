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

function parseYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    const inner = trimmed.slice(1, -1);
    return inner
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

/**
 * Parses LRCLIB Lyricsfile YAML v1.0 format with optional word- or syllable-level timings:
 * version: "1.0"
 * metadata:
 *   duration_ms: 215000
 *   instrumental: false
 * lines:
 *   - text: "Hello world"
 *     start_ms: 1200
 *     end_ms: 4200
 *     words:
 *       - text: "Hello"
 *         start_ms: 1200
 *         end_ms: 2400
 */
export function parseLyricsfileYaml(
  raw: string,
  fallbackDurationMs = 180_000
): ParsedLyricResult | null {
  if (!raw || !raw.trim()) return null;
  const cleaned = raw.replace(/^\uFEFF/, '');
  const rawLines = cleaned.split(/\r?\n/);

  interface RawYamlWord {
    text: string;
    startMs?: number;
    endMs?: number;
  }
  interface RawYamlLine {
    text: string;
    startMs?: number;
    endMs?: number;
    words: RawYamlWord[];
  }

  let section: 'root' | 'metadata' | 'lines' | 'plain' = 'root';
  let plainBlockIndent = -1;
  const plainChunks: string[] = [];
  let plainInline = '';
  let durationMsMeta = 0;
  let instrumental = false;

  const yamlLines: RawYamlLine[] = [];
  let currentLine: RawYamlLine | null = null;
  let inWords = false;
  let wordsIndent = -1;
  let currentWord: RawYamlWord | null = null;

  const flushWord = () => {
    if (currentWord && currentLine) {
      currentLine.words.push(currentWord);
    }
    currentWord = null;
  };
  const flushLine = () => {
    flushWord();
    if (currentLine) {
      yamlLines.push(currentLine);
    }
    currentLine = null;
    inWords = false;
    wordsIndent = -1;
  };

  for (const rLine of rawLines) {
    const trimmed = rLine.trim();
    const indent = rLine.length - rLine.trimStart().length;

    if (section === 'plain' && plainBlockIndent >= 0) {
      if (trimmed === '') {
        plainChunks.push('');
        continue;
      }
      if (indent > plainBlockIndent) {
        plainChunks.push(rLine.slice(Math.min(rLine.length, plainBlockIndent + 2)));
        continue;
      }
      // Dropped out of plain block
      plainBlockIndent = -1;
      section = 'root';
    }

    if (!trimmed || trimmed.startsWith('#') || trimmed === '---' || trimmed === '...') {
      continue;
    }

    // Top-level keys
    if (indent === 0) {
      flushLine();
      if (trimmed === 'metadata:') {
        section = 'metadata';
        continue;
      }
      if (trimmed === 'lines:') {
        section = 'lines';
        continue;
      }
      if (trimmed.startsWith('plain:')) {
        const rest = trimmed.slice('plain:'.length).trim();
        if (rest === '|' || rest === '|-' || rest === '>' || rest === '>-') {
          section = 'plain';
          plainBlockIndent = 0;
        } else {
          plainInline = parseYamlScalar(rest);
          section = 'root';
        }
        continue;
      }
      section = 'root';
      continue;
    }

    if (section === 'metadata') {
      const m = trimmed.match(/^([a-zA-Z0-9_]+)\s*:\s*(.*)$/);
      if (m) {
        const k = m[1];
        const v = m[2].trim();
        if (k === 'duration_ms') {
          const n = Number(v);
          if (Number.isFinite(n) && n > 0) durationMsMeta = Math.round(n);
        } else if (k === 'instrumental') {
          instrumental = v.toLowerCase() === 'true';
        }
      }
      continue;
    }

    if (section === 'lines') {
      // Detect new word item when inside words:
      if (inWords && indent >= wordsIndent && trimmed.startsWith('-')) {
        flushWord();
        currentWord = { text: '' };
        const afterDash = trimmed.slice(1).trim();
        if (afterDash) {
          const kv = afterDash.match(/^([a-zA-Z0-9_]+)\s*:\s*(.*)$/);
          if (kv) {
            if (kv[1] === 'text') currentWord.text = parseYamlScalar(kv[2]);
            else if (kv[1] === 'start_ms') {
              const n = Number(kv[2]);
              if (Number.isFinite(n)) currentWord.startMs = Math.max(0, Math.round(n));
            } else if (kv[1] === 'end_ms') {
              const n = Number(kv[2]);
              if (Number.isFinite(n)) currentWord.endMs = Math.max(0, Math.round(n));
            }
          }
        }
        continue;
      }

      // Properties of the active word item
      if (inWords && currentWord && indent > wordsIndent) {
        const kv = trimmed.match(/^([a-zA-Z0-9_]+)\s*:\s*(.*)$/);
        if (kv) {
          if (kv[1] === 'text') currentWord.text = parseYamlScalar(kv[2]);
          else if (kv[1] === 'start_ms') {
            const n = Number(kv[2]);
            if (Number.isFinite(n)) currentWord.startMs = Math.max(0, Math.round(n));
          } else if (kv[1] === 'end_ms') {
            const n = Number(kv[2]);
            if (Number.isFinite(n)) currentWord.endMs = Math.max(0, Math.round(n));
          }
          continue;
        }
      }

      // New line item (indent <= wordsIndent or not inside words)
      if (trimmed.startsWith('-')) {
        flushLine();
        currentLine = { text: '', words: [] };
        const afterDash = trimmed.slice(1).trim();
        if (afterDash) {
          const kv = afterDash.match(/^([a-zA-Z0-9_]+)\s*:\s*(.*)$/);
          if (kv) {
            if (kv[1] === 'text') currentLine.text = parseYamlScalar(kv[2]);
            else if (kv[1] === 'start_ms') {
              const n = Number(kv[2]);
              if (Number.isFinite(n)) currentLine.startMs = Math.max(0, Math.round(n));
            } else if (kv[1] === 'end_ms') {
              const n = Number(kv[2]);
              if (Number.isFinite(n)) currentLine.endMs = Math.max(0, Math.round(n));
            }
          }
        }
        continue;
      }

      // Properties of current line item
      if (currentLine) {
        if (trimmed === 'words:' || trimmed === 'words: []') {
          inWords = trimmed === 'words:';
          wordsIndent = indent + 2;
          continue;
        }
        const kv = trimmed.match(/^([a-zA-Z0-9_]+)\s*:\s*(.*)$/);
        if (kv) {
          inWords = false;
          if (kv[1] === 'text') currentLine.text = parseYamlScalar(kv[2]);
          else if (kv[1] === 'start_ms') {
            const n = Number(kv[2]);
            if (Number.isFinite(n)) currentLine.startMs = Math.max(0, Math.round(n));
          } else if (kv[1] === 'end_ms') {
            const n = Number(kv[2]);
            if (Number.isFinite(n)) currentLine.endMs = Math.max(0, Math.round(n));
          }
        }
      }
    }
  }
  flushLine();

  if (instrumental) return null;

  const targetDur = Math.max(fallbackDurationMs, durationMsMeta || 0);
  const validLines = yamlLines.filter(
    (l) => typeof l.startMs === 'number' && (l.text.trim().length > 0 || l.words.length > 0)
  );

  if (validLines.length === 0) {
    const plainText = (plainChunks.join('\n').trim() || plainInline.trim());
    if (!plainText) return null;
    return parsePlainLyrics(plainText, targetDur);
  }

  validLines.sort((a, b) => (a.startMs ?? 0) - (b.startMs ?? 0));

  let hasAnyTimedWords = false;
  let multiSyllableDetected = false;

  const parsedLines: LyricLine[] = validLines.map((entry, idx) => {
    const startMs = entry.startMs ?? 0;
    const nextStart = validLines[idx + 1]?.startMs;
    const fallbackText =
      entry.text.trim() ||
      entry.words.map((w) => w.text).join('').trim().replace(/\s+/g, ' ');
    const defaultEnd =
      typeof entry.endMs === 'number' && entry.endMs > startMs
        ? entry.endMs
        : nextStart && nextStart > startMs
          ? Math.max(startMs + 400, nextStart - 60)
          : startMs + Math.max(2200, Math.min(5500, fallbackText.length * 120));

    const timedWords = entry.words.filter(
      (w) => typeof w.startMs === 'number' && w.text.replace(/\s+/g, '').length > 0
    );

    if (timedWords.length > 0) {
      hasAnyTimedWords = true;
      const usesSpaceDelimiters = timedWords.some((w) => /^\s|\s$/.test(w.text));

      if (usesSpaceDelimiters) {
        const words: LyricWord[] = [];
        let curSylls: LyricSyllable[] = [];
        let curText = '';
        const pushWord = () => {
          const clean = curText.trim();
          if (!clean || curSylls.length === 0) {
            curSylls = [];
            curText = '';
            return;
          }
          if (curSylls.length > 1) multiSyllableDetected = true;
          words.push({
            text: clean,
            startMs: curSylls[0].startMs,
            endMs: curSylls[curSylls.length - 1].endMs,
            syllables: curSylls,
          });
          curSylls = [];
          curText = '';
        };
        for (let i = 0; i < timedWords.length; i++) {
          const tw = timedWords[i];
          const wStart = tw.startMs ?? startMs;
          const nextWStart = timedWords[i + 1]?.startMs;
          const wEnd =
            typeof tw.endMs === 'number' && tw.endMs > wStart
              ? tw.endMs
              : Math.max(wStart + 50, nextWStart ?? defaultEnd);
          const startsSpace = /^\s/.test(tw.text);
          const endsSpace = /\s$/.test(tw.text);
          if (startsSpace && curSylls.length > 0) pushWord();
          const tokClean = tw.text.trim();
          if (tokClean) {
            curSylls.push({ text: tokClean, startMs: wStart, endMs: wEnd });
            curText += tw.text;
          }
          if (endsSpace) pushWord();
        }
        pushWord();

        const joined = entry.text.trim() || words.map((w) => w.text).join(' ');
        const endMs = Math.max(defaultEnd, words[words.length - 1]?.endMs ?? defaultEnd);
        return {
          index: idx,
          text: joined,
          startMs,
          endMs,
          words,
          energy: 0.5,
        };
      }

      const words: LyricWord[] = timedWords.map((tw, wi) => {
        const wStart = tw.startMs ?? startMs;
        const nextWStart = timedWords[wi + 1]?.startMs;
        const wEnd =
          typeof tw.endMs === 'number' && tw.endMs > wStart
            ? tw.endMs
            : Math.max(wStart + 60, nextWStart ?? defaultEnd);
        const clean = tw.text.trim();
        return {
          text: clean,
          startMs: wStart,
          endMs: wEnd,
          syllables: [{ text: clean, startMs: wStart, endMs: wEnd }],
        };
      });
      const joined = entry.text.trim() || words.map((w) => w.text).join(' ');
      const endMs = Math.max(defaultEnd, words[words.length - 1]?.endMs ?? defaultEnd);
      return {
        index: idx,
        text: joined,
        startMs,
        endMs,
        words,
        energy: 0.5,
      };
    }

    const words = buildWordsForLine(fallbackText, startMs, defaultEnd);
    return {
      index: idx,
      text: fallbackText,
      startMs,
      endMs: Math.max(startMs + 400, defaultEnd),
      words,
      energy: 0.5,
    };
  });

  const lastEnd = parsedLines[parsedLines.length - 1].endMs;
  const syncTier: SyncTier = hasAnyTimedWords
    ? multiSyllableDetected
      ? 'syllable'
      : 'word'
    : 'line';

  return {
    lines: parsedLines,
    syncTier,
    isEstimatedTiming: !hasAnyTimedWords,
    durationMs: Math.max(targetDur, lastEnd + 3500),
    offsetMs: 0,
  };
}

/**
 * Parses KuGou KRC syllable-synced format (after base64 + XOR + zlib inflate):
 * [12340,3420]<0,220,0>Hel<220,260,0>lo <480,400,0>world
 */
export function parseKrcLyrics(raw: string, fallbackDurationMs = 180_000): ParsedLyricResult | null {
  const lineRegex = /^\[(\d+),(\d+)\](.+)$/;
  const tokenRegex = /<(\d+),(\d+),\d+>([^<]*)/g;
  const parsedLines: LyricLine[] = [];

  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^\[[a-zA-Z]+:.*\]$/.test(trimmed)) continue;
    const match = trimmed.match(lineRegex);
    if (!match) continue;
    const lineStart = parseInt(match[1], 10);
    const lineDur = parseInt(match[2], 10);
    const body = match[3];

    const rawTokens: { text: string; startMs: number; endMs: number }[] = [];
    let tMatch: RegExpExecArray | null;
    tokenRegex.lastIndex = 0;
    while ((tMatch = tokenRegex.exec(body)) !== null) {
      const off = parseInt(tMatch[1], 10);
      const dur = Math.max(40, parseInt(tMatch[2], 10));
      const txt = tMatch[3];
      if (!txt) continue;
      rawTokens.push({ text: txt, startMs: lineStart + off, endMs: lineStart + off + dur });
    }
    if (rawTokens.length === 0) continue;

    const words: LyricWord[] = [];
    let curSylls: LyricSyllable[] = [];
    let curText = '';

    const flush = () => {
      const clean = curText.trim();
      if (!clean || curSylls.length === 0) {
        curSylls = [];
        curText = '';
        return;
      }
      words.push({
        text: clean,
        startMs: curSylls[0].startMs,
        endMs: curSylls[curSylls.length - 1].endMs,
        syllables: curSylls.map((s) => ({ ...s, text: s.text.replace(/\s+/g, '') })).filter((s) => s.text),
      });
      curSylls = [];
      curText = '';
    };

    for (const tok of rawTokens) {
      const startsSpace = /^\s/.test(tok.text);
      const endsSpace = /\s$/.test(tok.text);
      if (startsSpace && curSylls.length > 0) flush();
      const cleaned = tok.text.trim();
      if (cleaned) {
        curSylls.push({ text: cleaned, startMs: tok.startMs, endMs: tok.endMs });
        curText += tok.text;
      }
      if (endsSpace) flush();
    }
    flush();

    const text = words.map((w) => w.text).join(' ').trim();
    if (!text) continue;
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
  const hasMultipleSyllables = parsedLines.some((l) => l.words.some((w) => w.syllables.length > 1));

  return {
    lines: parsedLines,
    syncTier: hasMultipleSyllables ? 'syllable' : 'word',
    isEstimatedTiming: false,
    durationMs: Math.max(fallbackDurationMs, lastEnd + 4000),
    offsetMs: 0,
  };
}

const TIER_SCORE: Record<SyncTier, number> = {
  syllable: 3,
  word: 2,
  line: 1,
  plain: 0,
};

/**
 * Smart multi-format parser enforcing strict priority:
 * syllable-synced -> word-synced -> line-synced -> plain.
 * Evaluates all supplied candidates across every provider so e.g. KuGou KRC or
 * syllable-synced ELRC beats a word-only YRC or line-synced LRC.
 */
export function parseBestLyrics(
  sources: {
    yrc?: string | null;
    krc?: string | null;
    klyric?: string | null;
    lyricsfile?: string | null;
    enhancedLrc?: string | null;
    lrc?: string | null;
    qqLrc?: string | null;
    kugouLrc?: string | null;
    plain?: string | null;
  },
  durationMs = 180_000
): ParsedLyricResult {
  const candidates: { result: ParsedLyricResult; pref: number }[] = [];

  if (sources.yrc) {
    const yrcParsed = parseYrcLyrics(sources.yrc, durationMs);
    if (yrcParsed && yrcParsed.lines.length >= 2) {
      candidates.push({ result: yrcParsed, pref: 8 });
    }
  }
  if (sources.krc) {
    const krcParsed = parseKrcLyrics(sources.krc, durationMs);
    if (krcParsed && krcParsed.lines.length >= 2) {
      candidates.push({ result: krcParsed, pref: 7 });
    }
  }
  if (sources.lyricsfile) {
    const yamlParsed = parseLyricsfileYaml(sources.lyricsfile, durationMs);
    if (yamlParsed && yamlParsed.lines.length >= 2) {
      candidates.push({ result: yamlParsed, pref: 6 });
    }
  }
  if (sources.klyric) {
    const kParsed = parseYrcLyrics(sources.klyric, durationMs);
    if (kParsed && kParsed.lines.length >= 2) {
      candidates.push({ result: kParsed, pref: 5 });
    }
  }
  if (sources.enhancedLrc) {
    const elrc = parseLrcLyrics(sources.enhancedLrc, durationMs);
    if (elrc && elrc.lines.length >= 2) {
      candidates.push({ result: elrc, pref: 4 });
    }
  }
  if (sources.lrc) {
    const lrc = parseLrcLyrics(sources.lrc, durationMs);
    if (lrc && lrc.lines.length >= 2) {
      candidates.push({ result: lrc, pref: 3 });
    }
  }
  if (sources.qqLrc) {
    const qq = parseLrcLyrics(sources.qqLrc, durationMs);
    if (qq && qq.lines.length >= 2) {
      candidates.push({ result: qq, pref: 2 });
    }
  }
  if (sources.kugouLrc) {
    const kg = parseLrcLyrics(sources.kugouLrc, durationMs);
    if (kg && kg.lines.length >= 2) {
      candidates.push({ result: kg, pref: 1 });
    }
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => {
      const rankDiff = TIER_SCORE[b.result.syncTier] - TIER_SCORE[a.result.syncTier];
      if (rankDiff !== 0) return rankDiff;
      return b.pref - a.pref;
    });
    return candidates[0].result;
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
