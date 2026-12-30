import { inflateSync } from 'node:zlib';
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
  lyricsfile?: string | null;
  instrumental?: boolean;
  // v2 beta summary availability flags (no lyrics text returned)
  hasWordSync?: boolean;
  hasSyncedLyrics?: boolean;
  hasPlainLyrics?: boolean;
  _isV2Summary?: boolean;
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

const LRCLIB_HEADERS = {
  'User-Agent': 'Lyricframe/1.0 (https://lyricframe.local)',
  'X-User-Agent': 'Lyricframe/1.0 (https://lyricframe.local)',
  'Lrclib-Client': 'Lyricframe/1.0 (https://lyricframe.local)',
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

function parseRetryAfterMs(headerVal: string | null): number {
  if (!headerVal) return 1000;
  const trimmed = headerVal.trim();
  const secs = Number(trimmed);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(4000, Math.max(200, Math.round(secs * 1000)));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(4000, Math.max(200, dateMs - Date.now()));
  }
  return 1000;
}

async function safeFetchJson<T>(
  url: string,
  headers: Record<string, string> = DEFAULT_HEADERS,
  timeoutMs = 5500,
  retriesLeft = 1
): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if ((res.status === 429 || res.status === 503) && retriesLeft > 0) {
      const waitMs = parseRetryAfterMs(res.headers.get('retry-after'));
      await new Promise((r) => setTimeout(r, waitMs));
      return safeFetchJson<T>(url, headers, timeoutMs, retriesLeft - 1);
    }
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct && !ct.includes('json')) return null;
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
  const qs = new URLSearchParams({ q: query }).toString();
  // Prefer beta /api/v2/search summary endpoint (lighter, exposes hasWordSync)
  const v2Data = await safeFetchJson<LrcLibRecord[] | { results?: LrcLibRecord[] }>(
    `https://lrclib.net/api/v2/search?${qs}`,
    LRCLIB_HEADERS
  );
  const v2List = Array.isArray(v2Data)
    ? v2Data
    : Array.isArray(v2Data?.results)
      ? v2Data.results
      : [];
  if (v2List.length > 0) {
    return v2List.map((r) => ({ ...r, _isV2Summary: true }));
  }

  const v1Data = await safeFetchJson<LrcLibRecord[]>(
    `https://lrclib.net/api/search?${qs}`,
    LRCLIB_HEADERS
  );
  return Array.isArray(v1Data) ? v1Data : [];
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

const KUGOU_KRC_KEY = [64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105];

function decodeKugouKrc(b64: string): string | null {
  try {
    const raw = Buffer.from(b64, 'base64');
    if (raw.length <= 4) return null;
    // Strip 4-byte "krc1" header if present
    const body =
      raw[0] === 0x6b && raw[1] === 0x72 && raw[2] === 0x63 && raw[3] === 0x31
        ? raw.subarray(4)
        : raw;
    const xored = Buffer.allocUnsafe(body.length);
    for (let i = 0; i < body.length; i++) {
      xored[i] = body[i] ^ KUGOU_KRC_KEY[i & 15];
    }
    const text = inflateSync(xored).toString('utf8');
    return text.trim().length > 10 ? text : null;
  } catch {
    return null;
  }
}

async function fetchKuGouLyrics(
  title: string,
  artist: string,
  durationMs: number
): Promise<{ krc?: string | null; lrc?: string | null }> {
  try {
    const kw = artist ? `${artist} - ${title}` : title;
    const searchUrl = `https://lyrics.kugou.com/search?${new URLSearchParams({
      ver: '1',
      man: 'yes',
      client: 'pc',
      keyword: kw,
      duration: String(Math.max(1000, Math.round(durationMs))),
      hash: '',
    }).toString()}`;
    const data = await safeFetchJson<{
      candidates?: { id?: string; accesskey?: string; duration?: number }[];
    }>(searchUrl, DEFAULT_HEADERS, 4800, 0);
    const best = data?.candidates?.[0];
    if (!best?.id || !best?.accesskey) return {};

    // Try KRC (syllable-synced) first
    const krcUrl = `https://lyrics.kugou.com/download?${new URLSearchParams({
      ver: '1',
      client: 'pc',
      id: best.id,
      accesskey: best.accesskey,
      fmt: 'krc',
      charset: 'utf8',
    }).toString()}`;
    const krcData = await safeFetchJson<{ content?: string }>(krcUrl, DEFAULT_HEADERS, 4800, 0);
    const decodedKrc = krcData?.content ? decodeKugouKrc(krcData.content) : null;
    if (decodedKrc) return { krc: decodedKrc };

    // Fallback to KuGou plain LRC
    const lrcUrl = `https://lyrics.kugou.com/download?${new URLSearchParams({
      ver: '1',
      client: 'pc',
      id: best.id,
      accesskey: best.accesskey,
      fmt: 'lrc',
      charset: 'utf8',
    }).toString()}`;
    const lrcData = await safeFetchJson<{ content?: string }>(lrcUrl, DEFAULT_HEADERS, 4500, 0);
    if (lrcData?.content) {
      const lrcText = Buffer.from(lrcData.content, 'base64').toString('utf8').trim();
      return { lrc: lrcText || null };
    }
    return {};
  } catch {
    return {};
  }
}

async function fetchQqMusicLyrics(
  title: string,
  artist: string
): Promise<{ lrc?: string | null }> {
  try {
    const query = artist ? `${title} ${artist}` : title;
    const qqHeaders = {
      ...DEFAULT_HEADERS,
      Referer: 'https://y.qq.com/',
    };
    const searchUrl = `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?${new URLSearchParams({
      w: query,
      format: 'json',
      p: '1',
      n: '3',
    }).toString()}`;
    const searchRes = await safeFetchJson<{
      data?: { song?: { list?: { songmid?: string; songname?: string }[] } };
    }>(searchUrl, qqHeaders, 4500, 0);
    const songmid = searchRes?.data?.song?.list?.[0]?.songmid;
    if (!songmid) return {};

    const lyricUrl = `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?${new URLSearchParams({
      songmid,
      format: 'json',
      nobase64: '0',
    }).toString()}`;
    const lyricRes = await safeFetchJson<{ lyric?: string }>(lyricUrl, qqHeaders, 4500, 0);
    if (!lyricRes?.lyric) return {};
    const decoded = Buffer.from(lyricRes.lyric, 'base64').toString('utf8').trim();
    return { lrc: decoded || null };
  } catch {
    return {};
  }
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
  return safeFetchJson<LrcLibRecord>(url, LRCLIB_HEADERS);
}

async function resolveLrcLibCandidate(candidate: LrcLibRecord | null): Promise<LrcLibRecord | null> {
  if (!candidate) return null;
  if (candidate._isV2Summary && !candidate.syncedLyrics && !candidate.plainLyrics && !candidate.lyricsfile) {
    const full = await fetchLrcLibById(candidate.id);
    if (full) return full;
  }
  return candidate;
}

async function fetchLrcLibMatch(
  title: string,
  artist: string
): Promise<LrcLibRecord | null> {
  const params = new URLSearchParams({ track_name: title, artist_name: artist });
  const exact = await safeFetchJson<LrcLibRecord>(
    `https://lrclib.net/api/get?${params.toString()}`,
    LRCLIB_HEADERS
  );
  const exactHasWord = Boolean(
    exact?.hasWordSync ||
      (exact?.lyricsfile && /\bwords\s*:/.test(exact.lyricsfile)) ||
      (exact?.syncedLyrics && /<\d{1,2}:\d{2}/.test(exact.syncedLyrics))
  );
  if (exactHasWord) return exact;

  const list = await searchLrcLib(`${title} ${artist}`);
  const wordHit = list.find((r) =>
    Boolean(
      r.hasWordSync ||
        (r.lyricsfile && /\bwords\s*:/.test(r.lyricsfile)) ||
        (r.syncedLyrics && /<\d{1,2}:\d{2}/.test(r.syncedLyrics))
    )
  );
  if (wordHit) {
    const resolved = await resolveLrcLibCandidate(wordHit);
    if (resolved) return resolved;
  }
  if (exact && (exact.lyricsfile || exact.syncedLyrics)) return exact;

  const withSync = list.find((r) => Boolean(r.hasSyncedLyrics || r.syncedLyrics || r.lyricsfile));
  if (withSync) {
    const resolved = await resolveLrcLibCandidate(withSync);
    if (resolved) return resolved;
  }
  if (exact && exact.plainLyrics) return exact;
  const plainHit = list.find((r) => Boolean(r.hasPlainLyrics || r.plainLyrics)) ?? null;
  return resolveLrcLibCandidate(plainHit);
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
    const isEnhanced = Boolean(
      r.hasWordSync ||
        (r.lyricsfile && /\bwords\s*:/.test(r.lyricsfile)) ||
        (r.syncedLyrics && /<\d{1,2}:\d{2}/.test(r.syncedLyrics))
    );
    const hasSynced = Boolean(r.hasSyncedLyrics || r.syncedLyrics || r.hasWordSync || r.lyricsfile);
    upsert({
      id: `lrc-${r.id}`,
      title,
      artist,
      album: cleanStr(r.albumName),
      durationMs: Math.round((r.duration ?? 180) * 1000),
      hasSyncedLyrics: hasSynced,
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

  // Query NetEase, KuGou (KRC syllable sync), QQ Music, LRCLIB (v2/v1), and iTunes metadata in parallel!
  const bestNetEaseId = input.neteaseId ?? neteaseList[0]?.id;
  const [neteaseLyrics, kugouLyrics, qqLyrics] = await Promise.all([
    bestNetEaseId ? fetchNetEaseLyrics(bestNetEaseId) : Promise.resolve<{ yrc?: string | null; lrc?: string | null; klyric?: string | null }>({}),
    fetchKuGouLyrics(title, resolvedArtist, resolvedDurationMs),
    fetchQqMusicLyrics(title, resolvedArtist),
  ]);

  const lrcHasEnhanced = Boolean(
    lrcRecord?.syncedLyrics && /<\d{1,2}:\d{2}/.test(lrcRecord.syncedLyrics)
  );
  const neLrcHasEnhanced = Boolean(
    neteaseLyrics.lrc && /<\d{1,2}:\d{2}/.test(neteaseLyrics.lrc)
  );
  const qqLrcHasEnhanced = Boolean(
    qqLyrics.lrc && /<\d{1,2}:\d{2}/.test(qqLyrics.lrc)
  );

  // Strict priority waterfall across EVERY provider:
  // 1) True syllable sync (NetEase YRC / KuGou KRC / NetEase KLyric / Lyricsfile w/ syllables / ELRC w/ syllables)
  // 2) Word sync (Lyricsfile words / word-only YRC/KRC/KLyric / ELRC words)
  // 3) Line sync (LRCLIB / NetEase / QQ Music / KuGou)
  // 4) Plain lyrics (LRCLIB / NetEase / Lyrics.ovh)
  const enhancedCandidate = lrcHasEnhanced
    ? lrcRecord?.syncedLyrics
    : neLrcHasEnhanced
      ? neteaseLyrics.lrc
      : qqLrcHasEnhanced
        ? qqLyrics.lrc
        : null;

  let pickedSource = '';
  let parsed = parseBestLyrics(
    {
      yrc: neteaseLyrics.yrc,
      krc: kugouLyrics.krc,
      lyricsfile: lrcRecord?.lyricsfile,
      klyric: neteaseLyrics.klyric,
      enhancedLrc: enhancedCandidate,
      lrc: lrcRecord?.syncedLyrics ?? neteaseLyrics.lrc,
      qqLrc: qqLyrics.lrc,
      kugouLrc: kugouLyrics.lrc,
      plain: lrcRecord?.plainLyrics,
    },
    resolvedDurationMs
  );

  if (parsed.syncTier === 'syllable' || parsed.syncTier === 'word') {
    if (neteaseLyrics.yrc && parseBestLyrics({ yrc: neteaseLyrics.yrc }, resolvedDurationMs).syncTier === parsed.syncTier) {
      pickedSource = 'NetEase YRC';
    } else if (kugouLyrics.krc && parseBestLyrics({ krc: kugouLyrics.krc }, resolvedDurationMs).syncTier === parsed.syncTier) {
      pickedSource = 'KuGou KRC';
    } else if (
      lrcRecord?.lyricsfile &&
      parseBestLyrics({ lyricsfile: lrcRecord.lyricsfile }, resolvedDurationMs).syncTier === parsed.syncTier
    ) {
      pickedSource = 'LRCLIB Lyricsfile';
    } else if (neteaseLyrics.klyric && parseBestLyrics({ klyric: neteaseLyrics.klyric }, resolvedDurationMs).syncTier === parsed.syncTier) {
      pickedSource = 'NetEase KLyric';
    } else if (lrcHasEnhanced) {
      pickedSource = 'LRCLIB ELRC';
    } else if (neLrcHasEnhanced) {
      pickedSource = 'NetEase ELRC';
    } else {
      pickedSource = 'QQ Music ELRC';
    }
  } else if (parsed.syncTier === 'line') {
    if (lrcRecord?.syncedLyrics) {
      pickedSource = 'LRCLIB';
    } else if (neteaseLyrics.lrc) {
      pickedSource = 'NetEase LRC';
    } else if (qqLyrics.lrc) {
      pickedSource = 'QQ Music';
    } else if (kugouLyrics.lrc) {
      pickedSource = 'KuGou LRC';
    } else {
      pickedSource = 'LRCLIB Lyricsfile';
    }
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
