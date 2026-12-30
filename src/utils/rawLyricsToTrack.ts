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
  krc?: string | null;
  klyric?: string | null;
  lyricsfile?: string | null;
  enhancedLrc?: string | null;
  lrc?: string | null;
  qqLrc?: string | null;
  kugouLrc?: string | null;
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
      krc: raw.krc ?? null,
      klyric: raw.klyric ?? null,
      lyricsfile: raw.lyricsfile ?? null,
      enhancedLrc: raw.enhancedLrc ?? null,
      lrc: raw.lrc ?? null,
      qqLrc: raw.qqLrc ?? null,
      kugouLrc: raw.kugouLrc ?? null,
      plain: raw.plain ?? null,
    },
    durationMs
  );

  if (parsed.lines.length === 0) return null;

  const { lines, highlights } = analyzeSongStructure(parsed.lines, parsed.durationMs);
  const mood = classifyLyricMood(lines, title, artist);

  let source = raw.source?.trim() || '';
  if (!source) {
    if (parsed.syncTier === 'syllable' || parsed.syncTier === 'word') {
      if (raw.yrc && parseBestLyrics({ yrc: raw.yrc }, durationMs).syncTier === parsed.syncTier) {
        source = 'NetEase YRC';
      } else if (raw.krc && parseBestLyrics({ krc: raw.krc }, durationMs).syncTier === parsed.syncTier) {
        source = 'KuGou KRC';
      } else if (
        raw.lyricsfile &&
        parseBestLyrics({ lyricsfile: raw.lyricsfile }, durationMs).syncTier === parsed.syncTier
      ) {
        source = 'LRCLIB Lyricsfile';
      } else if (
        raw.klyric &&
        parseBestLyrics({ klyric: raw.klyric }, durationMs).syncTier === parsed.syncTier
      ) {
        source = 'NetEase KLyric';
      } else if (raw.enhancedLrc) {
        source = 'ELRC Word/Syllable';
      } else if (raw.qqLrc && parseBestLyrics({ qqLrc: raw.qqLrc }, durationMs).syncTier === parsed.syncTier) {
        source = 'QQ Music';
      } else {
        source = 'NetEase YRC';
      }
    } else if (parsed.syncTier === 'line') {
      source = raw.lrc
        ? 'LRCLIB'
        : raw.qqLrc
          ? 'QQ Music'
          : raw.kugouLrc
            ? 'KuGou LRC'
            : raw.lyricsfile
              ? 'LRCLIB Lyricsfile'
              : 'Synced LRC';
    } else {
      source = 'Plain Lyrics';
    }
  }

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
