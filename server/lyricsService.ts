import type { SearchResultItem, SongTrack } from '../src/types/lyrics';
import { parseBestLyrics } from '../src/utils/lyricsParser';
import { analyzeSongStructure, classifyLyricMood } from '../src/utils/lyricAnalyzer';

interface LrcLibRecord {
  id: number;
  trackName?: string;
  name?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
  instrumental?: boolean;
}

interface NetEaseSong {
  id: number;
  name?: string;
  artists?: { name: string }[];
  ar?: { name: string }[];
  album?: { name?: string; picUrl?: string };
  al?: { name?: string; picUrl?: string };
  duration?: number;
  dt?: number;
}

interface ItunesItem {
  trackId: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  trackTimeMillis?: number;
  artworkUrl100?: string;
  previewUrl?: string;
}

const DEFAULT_HEADERS = {
  'User-Agent': 'Lyricframe/1.0 (https://lyricframe.local)',
  Accept: 'application/json',
};

const NETEASE_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Referer: 'https://music.163.com/',
  Accept: 'application/json',
};

function cleanStr(val: unknown, maxLen = 160): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function normKey(title: string, artist: string): string {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/\(.*?\)|\[.*?\]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  return `${norm(title)}|${norm(artist)}`;
}

async function safeFetchJson<T>(
  url: string,
  headers: Record<string, string> = DEFAULT_HEADERS,
  timeoutMs = 5500
): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function isSafeHttpsUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      return u.protocol === 'http:' ? raw.replace(/^http:\/\//, 'https://') : raw;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function searchItunes(query: string): Promise<ItunesItem[]> {
  const url = `https://itunes.apple.com/search?${new URLSearchParams({
    term: query,
    media: 'music',
    entity: 'song',
    limit: '8',
  }).toString()}`;
  const data = await safeFetchJson<{ results?: ItunesItem[] }>(url);
  return Array.isArray(data?.results) ? data.results : [];
}

async function searchLrcLib(query: string): Promise<LrcLibRecord[]> {
  const url = `https://lrclib.net/api/search?${new URLSearchParams({ q: query }).toString()}`;
  const data = await safeFetchJson<LrcLibRecord[]>(url);
  return Array.isArray(data) ? data : [];
}

async function searchNetEase(query: string): Promise<NetEaseSong[]> {
  const url = `https://music.163.com/api/search/get/web?${new URLSearchParams({
    s: query,
    type: '1',
    limit: '6',
  }).toString()}`;
  const data = await safeFetchJson<{ result?: { songs?: NetEaseSong[] } }>(url, NETEASE_HEADERS);
  return Array.isArray(data?.result?.songs) ? data.result.songs : [];
}

async function fetchNetEaseLyrics(songId: number): Promise<{
  yrc?: string | null;
  lrc?: string | null;
  klyric?: string | null;
}> {
  const url = `https://music.163.com/api/song/lyric?id=${encodeURIComponent(
    String(songId)
  )}&lv=1&kv=1&tv=-1&yv=1`;
  const data = await safeFetchJson<{
    yrc?: { lyric?: string };
    lrc?: { lyric?: string };
    klyric?: { lyric?: string };
  }>(url, NETEASE_HEADERS, 6000);
  return {
    yrc: data?.yrc?.lyric ?? null,
    lrc: data?.lrc?.lyric ?? null,
    klyric: data?.klyric?.lyric ?? null,
  };
}

async function fetchLrcLibById(id: number): Promise<LrcLibRecord | null> {
  const url = `https://lrclib.net/api/get/${encodeURIComponent(String(id))}`;
  return safeFetchJson<LrcLibRecord>(url);
}

async function fetchLrcLibMatch(
  title: string,
  artist: string
): Promise<LrcLibRecord | null> {
  const params = new URLSearchParams({ track_name: title, artist_name: artist });
  const exact = await safeFetchJson<LrcLibRecord>(
    `https://lrclib.net/api/get?${params.toString()}`
  );
  if (exact && (exact.syncedLyrics || exact.plainLyrics)) return exact;

  const list = await searchLrcLib(`${title} ${artist}`);
  const withSync = list.find((r) => Boolean(r.syncedLyrics));
  return withSync ?? list.find((r) => Boolean(r.plainLyrics)) ?? null;
}

async function fetchLyricsOvh(title: string, artist: string): Promise<string | null> {
  if (!artist || !title) return null;
  const url = `https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`;
  const data = await safeFetchJson<{ lyrics?: string }>(url, DEFAULT_HEADERS, 5000);
  return data?.lyrics ?? null;
}

export async function searchSongs(rawQuery: string): Promise<SearchResultItem[]> {
  const query = cleanStr(rawQuery, 120);
  if (!query) return [];

  const [lrclibRes, itunesRes, neteaseRes] = await Promise.all([
    searchLrcLib(query),
    searchItunes(query),
    searchNetEase(query),
  ]);

  const map = new Map<string, SearchResultItem>();

  const upsert = (item: SearchResultItem) => {
    const key = normKey(item.title, item.artist);
    const existing = map.get(key);
    if (!existing) {
      map.set(key, item);
      return;
    }
    map.set(key, {
      ...existing,
      album: existing.album || item.album,
      durationMs: existing.durationMs || item.durationMs,
      artworkUrl: existing.artworkUrl || item.artworkUrl,
      previewUrl: existing.previewUrl || item.previewUrl,
      hasSyncedLyrics: existing.hasSyncedLyrics || item.hasSyncedLyrics,
      hasSyllableHint: existing.hasSyllableHint || item.hasSyllableHint,
      lrclibId: existing.lrclibId ?? item.lrclibId,
      neteaseId: existing.neteaseId ?? item.neteaseId,
      providers: Array.from(new Set([...existing.providers, ...item.providers])),
    });
  };

  for (const r of lrclibRes.slice(0, 10)) {
    const title = cleanStr(r.trackName || r.name);
    const artist = cleanStr(r.artistName);
    if (!title || !artist || r.instrumental) continue;
    const isEnhanced = Boolean(r.syncedLyrics && /<\d{1,2}:\d{2}/.test(r.syncedLyrics));
    upsert({
      id: `lrc-${r.id}`,
      title,
      artist,
      album: cleanStr(r.albumName),
      durationMs: Math.round((r.duration ?? 180) * 1000),
      hasSyncedLyrics: Boolean(r.syncedLyrics),
      hasSyllableHint: isEnhanced,
      providers: ['LRCLIB'],
      lrclibId: r.id,
    });
  }

  for (const n of neteaseRes.slice(0, 6)) {
    const title = cleanStr(n.name);
    const artist = cleanStr((n.artists ?? n.ar ?? []).map((a) => a.name).join(', '));
    if (!title || !artist) continue;
    upsert({
      id: `ne-${n.id}`,
      title,
      artist,
      album: cleanStr(n.album?.name ?? n.al?.name),
      durationMs: Math.round(n.duration ?? n.dt ?? 180_000),
      artworkUrl: isSafeHttpsUrl(n.album?.picUrl ?? n.al?.picUrl),
      hasSyncedLyrics: true,
      hasSyllableHint: true,
      providers: ['NetEase'],
      neteaseId: n.id,
    });
  }

  for (const it of itunesRes.slice(0, 8)) {
    const title = cleanStr(it.trackName);
    const artist = cleanStr(it.artistName);
    if (!title || !artist) continue;
    const art = it.artworkUrl100
      ? isSafeHttpsUrl(it.artworkUrl100.replace('100x100bb', '600x600bb'))
      : undefined;
    upsert({
      id: `it-${it.trackId}`,
      title,
      artist,
      album: cleanStr(it.collectionName),
      durationMs: Math.round(it.trackTimeMillis ?? 180_000),
      artworkUrl: art,
      previewUrl: isSafeHttpsUrl(it.previewUrl),
      hasSyncedLyrics: false,
      providers: ['iTunes'],
    });
  }

  const results = Array.from(map.values());
  // Rank: syllable hint & synced lyrics first, then multi-provider matches
  results.sort((a, b) => {
    const score = (x: SearchResultItem) =>
      (x.hasSyllableHint ? 5 : 0) +
      (x.hasSyncedLyrics ? 4 : 0) +
      (x.previewUrl ? 1 : 0) +
      x.providers.length * 0.6;
    return score(b) - score(a);
  });

  return results.slice(0, 12);
}

export async function fetchBestSongLyrics(input: {
  title: string;
  artist?: string;
  album?: string;
  durationMs?: number;
  lrclibId?: number;
  neteaseId?: number;
  artworkUrl?: string;
  previewUrl?: string;
}): Promise<SongTrack | null> {
  const title = cleanStr(input.title, 160);
  const artist = cleanStr(input.artist ?? '', 160);
  if (!title) return null;

  const query = artist ? `${title} ${artist}` : title;

  // Fetch metadata enrichment from iTunes if missing artwork/preview
  const [itunesList, neteaseList, lrcRecord] = await Promise.all([
    input.artworkUrl && input.previewUrl ? Promise.resolve([]) : searchItunes(query),
    input.neteaseId ? Promise.resolve([{ id: input.neteaseId, name: title }]) : searchNetEase(query),
    input.lrclibId ? fetchLrcLibById(input.lrclibId) : fetchLrcLibMatch(title, artist),
  ]);

  const itunesBest = itunesList[0];
  const resolvedArtist = artist || cleanStr(lrcRecord?.artistName) || cleanStr(itunesBest?.artistName) || 'Unknown Artist';
  const resolvedAlbum =
    cleanStr(input.album) ||
    cleanStr(lrcRecord?.albumName) ||
    cleanStr(itunesBest?.collectionName) ||
    undefined;
  const resolvedDurationMs = Math.max(
    30_000,
    Math.round(
      input.durationMs ||
        (lrcRecord?.duration ? lrcRecord.duration * 1000 : 0) ||
        itunesBest?.trackTimeMillis ||
        180_000
    )
  );
  const artworkUrl =
    isSafeHttpsUrl(input.artworkUrl) ??
    (itunesBest?.artworkUrl100
      ? isSafeHttpsUrl(itunesBest.artworkUrl100.replace('100x100bb', '600x600bb'))
      : undefined);
  const previewUrl =
    isSafeHttpsUrl(input.previewUrl) ?? isSafeHttpsUrl(itunesBest?.previewUrl);

  // Try NetEase syllable/word-level lyrics first (matching song name roughly)
  let neteaseLyrics: { yrc?: string | null; lrc?: string | null; klyric?: string | null } = {};
  const bestNetEaseId = input.neteaseId ?? neteaseList[0]?.id;
  if (bestNetEaseId) {
    neteaseLyrics = await fetchNetEaseLyrics(bestNetEaseId);
  }

  const lrcHasEnhanced = Boolean(
    lrcRecord?.syncedLyrics && /<\d{1,2}:\d{2}/.test(lrcRecord.syncedLyrics)
  );

  // Priority waterfall:
  // 1) NetEase YRC (syllable)
  // 2) LRCLIB Enhanced LRC (syllable/word)
  // 3) LRCLIB standard synced LRC
  // 4) NetEase standard LRC
  // 5) Plain lyrics (LRCLIB or Lyrics.ovh)
  let pickedSource = '';
  let parsed = parseBestLyrics(
    {
      yrc: neteaseLyrics.yrc,
      enhancedLrc: lrcHasEnhanced ? lrcRecord?.syncedLyrics : null,
      lrc: lrcRecord?.syncedLyrics ?? neteaseLyrics.lrc,
      plain: lrcRecord?.plainLyrics,
    },
    resolvedDurationMs
  );

  if (neteaseLyrics.yrc && (parsed.syncTier === 'syllable' || parsed.syncTier === 'word')) {
    pickedSource = 'NetEase YRC';
  } else if (lrcHasEnhanced && (parsed.syncTier === 'syllable' || parsed.syncTier === 'word')) {
    pickedSource = 'LRCLIB ELRC';
  } else if (lrcRecord?.syncedLyrics && parsed.syncTier === 'line') {
    pickedSource = 'LRCLIB';
  } else if (neteaseLyrics.lrc && parsed.syncTier === 'line') {
    pickedSource = 'NetEase LRC';
  } else if (parsed.lines.length >= 2) {
    pickedSource = lrcRecord?.plainLyrics ? 'LRCLIB Plain' : 'NetEase Plain';
  } else {
    // Final fallback: Lyrics.ovh
    const ovhPlain = await fetchLyricsOvh(title, resolvedArtist);
    if (ovhPlain && ovhPlain.trim().length > 10) {
      parsed = parseBestLyrics({ plain: ovhPlain }, resolvedDurationMs);
      pickedSource = 'Lyrics.ovh';
    }
  }

  if (parsed.lines.length === 0) {
    return null;
  }

  const { lines, highlights } = analyzeSongStructure(parsed.lines, parsed.durationMs);
  const mood = classifyLyricMood(lines, title, resolvedArtist);

  return {
    id: `song-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title,
    artist: resolvedArtist,
    album: resolvedAlbum,
    durationMs: parsed.durationMs,
    artworkUrl,
    previewUrl,
    source: pickedSource,
    syncTier: parsed.syncTier,
    isEstimatedTiming: parsed.isEstimatedTiming,
    lines,
    highlights,
    mood,
  };
}
