import type { SongTrack } from '../types/lyrics';
import { parseBestLyrics } from './lyricsParser';
import { analyzeSongStructure, classifyLyricMood } from './lyricAnalyzer';

export interface RawLyricsPayload {
  title: string;
  artist?: string;
  album?: string;
  durationMs?: number;
  artworkUrl?: string;
  previewUrl?: string;
  source?: string;
  yrc?: string | null;
  enhancedLrc?: string | null;
  lrc?: string | null;
  plain?: string | null;
}

/**
 * Converts a raw multi-API lyrics payload (returned by the standalone Rust server)
 * into a full analyzed SongTrack using the exact same syllable parser, structure
 * highlighter, and mood classifier as the cloud Node backend.
 */
export function buildTrackFromRawLyrics(raw: RawLyricsPayload): SongTrack | null {
  const title = (raw.title || '').trim();
  if (!title) return null;
  const artist = (raw.artist || '').trim() || 'Unknown Artist';
  const durationMs = Math.max(30_000, Math.round(raw.durationMs || 180_000));

  const parsed = parseBestLyrics(
    {
      yrc: raw.yrc ?? null,
      enhancedLrc: raw.enhancedLrc ?? null,
      lrc: raw.lrc ?? null,
      plain: raw.plain ?? null,
    },
    durationMs
  );

  if (parsed.lines.length === 0) return null;

  const { lines, highlights } = analyzeSongStructure(parsed.lines, parsed.durationMs);
  const mood = classifyLyricMood(lines, title, artist);

  const source =
    raw.source?.trim() ||
    (raw.yrc && (parsed.syncTier === 'syllable' || parsed.syncTier === 'word')
      ? 'NetEase YRC'
      : raw.enhancedLrc && (parsed.syncTier === 'syllable' || parsed.syncTier === 'word')
        ? 'LRCLIB ELRC'
        : raw.lrc && parsed.syncTier === 'line'
          ? 'LRCLIB'
          : 'Plain Lyrics');

  return {
    id: `rust-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title,
    artist,
    album: raw.album?.trim() || undefined,
    durationMs: parsed.durationMs,
    artworkUrl: raw.artworkUrl?.trim() || undefined,
    previewUrl: raw.previewUrl?.trim() || undefined,
    source,
    syncTier: parsed.syncTier,
    isEstimatedTiming: parsed.isEstimatedTiming,
    lines,
    highlights,
    mood,
  };
}

/**
 * Resolves either a pre-parsed SongTrack (Node server) or a rawLyrics bundle
 * (standalone local Rust server) into a ready-to-render SongTrack.
 */
export function resolveTrackFromResponse(data: {
  track?: SongTrack | null;
  rawLyrics?: RawLyricsPayload | null;
}): SongTrack | null {
  if (data.track) return data.track;
  if (data.rawLyrics) return buildTrackFromRawLyrics(data.rawLyrics);
  return null;
}
