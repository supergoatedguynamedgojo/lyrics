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

interface DeezerTrack {
  id: number;
  title?: string;
  artist?: { name?: string };
  album?: {
    title?: string;
    cover_xl?: string;
    cover_big?: string;
    cover_medium?: string;
  };
  duration?: number;
  preview?: string;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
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

// Bounded LRU + TTL caches with in-flight promise deduplication
const SEARCH_CACHE_MAX = 150;
const SEARCH_CACHE_TTL_MS = 30 * 60 * 1000;
const TRACK_CACHE_MAX = 250;
const TRACK_HIT_TTL_MS = 6 * 60 * 60 * 1000;
const TRACK_MISS_TTL_MS = 2 * 60 * 1000;
const ARTWORK_CACHE_MAX = 250;
const ARTWORK_HIT_TTL_MS = 12 * 60 * 60 * 1000;
const ARTWORK_MISS_TTL_MS = 5 * 60 * 1000;

const searchCache = new Map<string, CacheEntry<SearchResultItem[]>>();
const trackCache = new Map<string, CacheEntry<SongTrack | null>>();
const artworkCache = new Map<string, CacheEntry<string | null>>();

const inFlightSearches = new Map<string, Promise<SearchResultItem[]>>();
const inFlightTracks = new Map<string, Promise<SongTrack | null>>();
const inFlightArtworks = new Map<string, Promise<string | null>>();

function getCached<T>(map: Map<string, CacheEntry<T>>, key: string): { hit: boolean; value: T | undefined } {
  const entry = map.get(key);
  if (!entry) return { hit: false, value: undefined };
  if (Date.now() > entry.expiresAt) {
    map.delete(key);
    return { hit: false, value: undefined };
  }
  // Refresh LRU order
  map.delete(key);
  map.set(key, entry);
  return { hit: true, value: entry.value };
}

function setCached<T>(map: Map<string, CacheEntry<T>>, key: string, value: T, maxEntries: number, ttlMs: number): void {
  if (map.has(key)) map.delete(key);
  while (map.size >= maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  map.set(key, { value, expiresAt: Date.now() + ttlMs });
}

export function getLyricsCacheStats(): {
  searches: number;
  tracks: number;
  artworks: number;
  inFlightTracks: number;
} {
  return {
    searches: searchCache.size,
    tracks: trackCache.size,
    artworks: artworkCache.size,
    inFlightTracks: inFlightTracks.size,
  };
}

export function clearLyricsCache(): void {
  searchCache.clear();
  trackCache.clear();
  artworkCache.clear();
  inFlightSearches.clear();
  inFlightTracks.clear();
  inFlightArtworks.clear();
}

function cleanStr(val: unknown, maxLen = 160): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

/**
 * Unicode-safe normalization key so Arabic, Urdu, Hindi, Korean, Japanese, and Chinese
 * songs never collide into empty strings.
 */
export function normKey(title: string, artist: string): string {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/\(.*?\)|\[.*?\]/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  return `${norm(title)}|${norm(artist)}`;
}

async function safeFetchJson<T>(
  url: string,
  headers: Record<string, string> = DEFAULT_HEADERS,
  timeoutMs = 4500
): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct && !ct.includes('json') && !ct.includes('javascript') && !ct.includes('text/plain')) {
      return null;
    }
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export function isSafeHttpsUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const u = new URL(trimmed);
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      if (u.protocol === 'http:') u.protocol = 'https:';
      return u.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function upgradeItunesArtwork(raw?: string): string | undefined {
  if (!raw) return undefined;
  return isSafeHttpsUrl(raw.replace(/\d+x\d+bb/, '600x600bb'));
}

async function searchItunes(query: string): Promise<ItunesItem[]> {
  const url = `https://itunes.apple.com/search?${new URLSearchParams({
    term: query,
    media: 'music',
    entity: 'song',
    limit: '6',
  }).toString()}`;
  const data = await safeFetchJson<{ results?: ItunesItem[] }>(url, DEFAULT_HEADERS, 4200);
  return Array.isArray(data?.results) ? data.results : [];
}

async function searchDeezer(query: string): Promise<DeezerTrack[]> {
  const url = `https://api.deezer.com/search?${new URLSearchParams({
    q: query,
    limit: '5',
  }).toString()}`;
  const data = await safeFetchJson<{ data?: DeezerTrack[] }>(url, DEFAULT_HEADERS, 4200);
  return Array.isArray(data?.data) ? data.data : [];
}

async function searchLrcLibV2(query: string): Promise<LrcLibRecord[]> {
  const qs = new URLSearchParams({ q: query }).toString();
  const v2Data = await safeFetchJson<LrcLibRecord[] | { results?: LrcLibRecord[] }>(
    `https://lrclib.net/api/v2/search?${qs}`,
    LRCLIB_HEADERS,
    4500
  );
  const v2List = Array.isArray(v2Data)
    ? v2Data
    : Array.isArray(v2Data?.results)
      ? v2Data.results
      : [];
  return v2List.map((r) => ({ ...r, _isV2Summary: true }));
}

async function searchLrcLibV1(query: string): Promise<LrcLibRecord[]> {
  const qs = new URLSearchParams({ q: query }).toString();
  const v1Data = await safeFetchJson<LrcLibRecord[]>(
    `https://lrclib.net/api/search?${qs}`,
    LRCLIB_HEADERS,
    4500
  );
  return Array.isArray(v1Data) ? v1Data : [];
}

async function searchLrcLibParallel(query: string): Promise<LrcLibRecord[]> {
  const [v2Res, v1Res] = await Promise.allSettled([searchLrcLibV2(query), searchLrcLibV1(query)]);
  const v2List = v2Res.status === 'fulfilled' ? v2Res.value : [];
  const v1List = v1Res.status === 'fulfilled' ? v1Res.value : [];
  // Prefer full v1 records when IDs overlap so we avoid extra /api/get/:id round trips
  const merged = new Map<number, LrcLibRecord>();
  for (const r of v2List) merged.set(r.id, r);
  for (const r of v1List) merged.set(r.id, r);
  return Array.from(merged.values());
}

async function searchNetEase(query: string): Promise<NetEaseSong[]> {
  const url = `https://music.163.com/api/search/get/web?${new URLSearchParams({
    s: query,
    type: '1',
    limit: '6',
  }).toString()}`;
  const data = await safeFetchJson<{ result?: { songs?: NetEaseSong[] } }>(url, NETEASE_HEADERS, 4400);
  return Array.isArray(data?.result?.songs) ? data.result.songs : [];
}

const KUGOU_KRC_KEY = [64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105];

function decodeKugouKrc(b64: string): string | null {
  try {
    const raw = Buffer.from(b64, 'base64');
    if (raw.length <= 4) return null;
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
    }>(searchUrl, DEFAULT_HEADERS, 4200);
    const best = data?.candidates?.[0];
    if (!best?.id || !best?.accesskey) return {};

    // Fetch KRC (syllable) & LRC simultaneously so whichever arrives wins with zero waterfall
    const krcUrl = `https://lyrics.kugou.com/download?${new URLSearchParams({
      ver: '1',
      client: 'pc',
      id: best.id,
      accesskey: best.accesskey,
      fmt: 'krc',
      charset: 'utf8',
    }).toString()}`;
    const lrcUrl = `https://lyrics.kugou.com/download?${new URLSearchParams({
      ver: '1',
      client: 'pc',
      id: best.id,
      accesskey: best.accesskey,
      fmt: 'lrc',
      charset: 'utf8',
    }).toString()}`;

    const [krcRes, lrcRes] = await Promise.allSettled([
      safeFetchJson<{ content?: string }>(krcUrl, DEFAULT_HEADERS, 4200),
      safeFetchJson<{ content?: string }>(lrcUrl, DEFAULT_HEADERS, 4000),
    ]);
    const krcData = krcRes.status === 'fulfilled' ? krcRes.value : null;
    const lrcData = lrcRes.status === 'fulfilled' ? lrcRes.value : null;

    const decodedKrc = krcData?.content ? decodeKugouKrc(krcData.content) : null;
    const decodedLrc = lrcData?.content
      ? Buffer.from(lrcData.content, 'base64').toString('utf8').trim() || null
      : null;

    return { krc: decodedKrc, lrc: decodedLrc };
  } catch {
    return {};
  }
}

async function fetchQqMusicLyrics(
  title: string,
  artist: string
): Promise<{ lrc?: string | null; artworkUrl?: string }> {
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
      data?: { song?: { list?: { songmid?: string; albummid?: string; songname?: string }[] } };
    }>(searchUrl, qqHeaders, 4200);
    const first = searchRes?.data?.song?.list?.[0];
    if (!first?.songmid) return {};

    const artworkUrl = first.albummid
      ? isSafeHttpsUrl(`https://y.gtimg.cn/music/photo_new/T002R500x500M000${first.albummid}.jpg`)
      : undefined;

    const lyricUrl = `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?${new URLSearchParams({
      songmid: first.songmid,
      format: 'json',
      nobase64: '0',
    }).toString()}`;
    const lyricRes = await safeFetchJson<{ lyric?: string }>(lyricUrl, qqHeaders, 4200);
    const decoded = lyricRes?.lyric
      ? Buffer.from(lyricRes.lyric, 'base64').toString('utf8').trim() || null
      : null;
    return { lrc: decoded, artworkUrl };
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
  }>(url, NETEASE_HEADERS, 4600);
  return {
    yrc: data?.yrc?.lyric ?? null,
    lrc: data?.lrc?.lyric ?? null,
    klyric: data?.klyric?.lyric ?? null,
  };
}

async function fetchLrcLibById(id: number): Promise<LrcLibRecord | null> {
  const url = `https://lrclib.net/api/get/${encodeURIComponent(String(id))}`;
  return safeFetchJson<LrcLibRecord>(url, LRCLIB_HEADERS, 4200);
}

async function resolveLrcLibCandidate(candidate: LrcLibRecord | null): Promise<LrcLibRecord | null> {
  if (!candidate) return null;
  if (candidate._isV2Summary && !candidate.syncedLyrics && !candidate.plainLyrics && !candidate.lyricsfile) {
    const full = await fetchLrcLibById(candidate.id);
    if (full) return full;
  }
  return candidate;
}

/**
 * Fires LRCLIB exact /api/get, /api/v2/search, AND /api/search simultaneously in a single wave.
 */
async function fetchLrcLibMatchParallel(
  title: string,
  artist: string,
  lrclibId?: number
): Promise<LrcLibRecord | null> {
  if (lrclibId) {
    return fetchLrcLibById(lrclibId);
  }
  const query = artist ? `${title} ${artist}` : title;
  const exactPromise = artist
    ? safeFetchJson<LrcLibRecord>(
        `https://lrclib.net/api/get?${new URLSearchParams({ track_name: title, artist_name: artist }).toString()}`,
        LRCLIB_HEADERS,
        4200
      )
    : Promise.resolve(null);

  const [exactRes, listRes] = await Promise.allSettled([
    exactPromise,
    searchLrcLibParallel(query),
  ]);

  const exact = exactRes.status === 'fulfilled' ? exactRes.value : null;
  const list = listRes.status === 'fulfilled' ? listRes.value : [];

  const isWordRecord = (r: LrcLibRecord | null | undefined) =>
    Boolean(
      r &&
        (r.hasWordSync ||
          (r.lyricsfile && /\bwords\s*:/.test(r.lyricsfile)) ||
          (r.syncedLyrics && /<\d{1,2}:\d{2}/.test(r.syncedLyrics)))
    );

  if (isWordRecord(exact) && (exact?.lyricsfile || exact?.syncedLyrics)) return exact;
  const wordHit = list.find((r) => isWordRecord(r));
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
  const data = await safeFetchJson<{ lyrics?: string }>(url, DEFAULT_HEADERS, 4200);
  return data?.lyrics ?? null;
}

/**
 * Resolves the best high-res HTTPS artwork URL for a song by firing iTunes, Deezer,
 * and NetEase simultaneously with LRU caching.
 */
export async function lookupArtworkUrl(title: string, artist = ''): Promise<string | null> {
  const cleanTitle = cleanStr(title, 140);
  const cleanArtist = cleanStr(artist, 140);
  if (!cleanTitle) return null;

  const key = `art|${normKey(cleanTitle, cleanArtist)}`;
  const cached = getCached(artworkCache, key);
  if (cached.hit) return cached.value ?? null;

  const existing = inFlightArtworks.get(key);
  if (existing) return existing;

  const work = (async (): Promise<string | null> => {
    const query = cleanArtist ? `${cleanTitle} ${cleanArtist}` : cleanTitle;
    const [itRes, dzRes, neRes] = await Promise.allSettled([
      searchItunes(query),
      searchDeezer(query),
      searchNetEase(query),
    ]);

    let url: string | undefined;
    if (itRes.status === 'fulfilled' && itRes.value[0]?.artworkUrl100) {
      url = upgradeItunesArtwork(itRes.value[0].artworkUrl100);
    }
    if (!url && dzRes.status === 'fulfilled') {
      const a = dzRes.value[0]?.album;
      url = isSafeHttpsUrl(a?.cover_xl ?? a?.cover_big ?? a?.cover_medium);
    }
    if (!url && neRes.status === 'fulfilled') {
      const s = neRes.value[0];
      url = isSafeHttpsUrl(s?.album?.picUrl ?? s?.al?.picUrl);
    }

    const result = url ?? null;
    setCached(
      artworkCache,
      key,
      result,
      ARTWORK_CACHE_MAX,
      result ? ARTWORK_HIT_TTL_MS : ARTWORK_MISS_TTL_MS
    );
    return result;
  })();

  inFlightArtworks.set(key, work);
  try {
    return await work;
  } finally {
    inFlightArtworks.delete(key);
  }
}

export async function searchSongs(rawQuery: string): Promise<SearchResultItem[]> {
  const query = cleanStr(rawQuery, 120);
  if (!query) return [];

  const cacheKey = query.toLowerCase().replace(/\s+/g, ' ').trim();
  const cached = getCached(searchCache, cacheKey);
  if (cached.hit && cached.value) return cached.value;

  const existing = inFlightSearches.get(cacheKey);
  if (existing) return existing;

  const work = (async (): Promise<SearchResultItem[]> => {
    const [lrclibSettled, itunesSettled, neteaseSettled, deezerSettled] = await Promise.allSettled([
      searchLrcLibParallel(query),
      searchItunes(query),
      searchNetEase(query),
      searchDeezer(query),
    ]);

    const lrclibRes = lrclibSettled.status === 'fulfilled' ? lrclibSettled.value : [];
    const itunesRes = itunesSettled.status === 'fulfilled' ? itunesSettled.value : [];
    const neteaseRes = neteaseSettled.status === 'fulfilled' ? neteaseSettled.value : [];
    const deezerRes = deezerSettled.status === 'fulfilled' ? deezerSettled.value : [];

    const map = new Map<string, SearchResultItem>();

    const upsert = (item: SearchResultItem) => {
      const key = normKey(item.title, item.artist);
      const existingItem = map.get(key);
      if (!existingItem) {
        map.set(key, item);
        return;
      }
      map.set(key, {
        ...existingItem,
        album: existingItem.album || item.album,
        durationMs: existingItem.durationMs || item.durationMs,
        artworkUrl: existingItem.artworkUrl || item.artworkUrl,
        previewUrl: existingItem.previewUrl || item.previewUrl,
        hasSyncedLyrics: existingItem.hasSyncedLyrics || item.hasSyncedLyrics,
        hasSyllableHint: existingItem.hasSyllableHint || item.hasSyllableHint,
        lrclibId: existingItem.lrclibId ?? item.lrclibId,
        neteaseId: existingItem.neteaseId ?? item.neteaseId,
        providers: Array.from(new Set([...existingItem.providers, ...item.providers])),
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

    for (const it of itunesRes.slice(0, 6)) {
      const title = cleanStr(it.trackName);
      const artist = cleanStr(it.artistName);
      if (!title || !artist) continue;
      upsert({
        id: `it-${it.trackId}`,
        title,
        artist,
        album: cleanStr(it.collectionName),
        durationMs: Math.round(it.trackTimeMillis ?? 180_000),
        artworkUrl: upgradeItunesArtwork(it.artworkUrl100),
        previewUrl: isSafeHttpsUrl(it.previewUrl),
        hasSyncedLyrics: false,
        providers: ['iTunes'],
      });
    }

    for (const dz of deezerRes.slice(0, 5)) {
      const title = cleanStr(dz.title);
      const artist = cleanStr(dz.artist?.name);
      if (!title || !artist) continue;
      upsert({
        id: `dz-${dz.id}`,
        title,
        artist,
        album: cleanStr(dz.album?.title),
        durationMs: Math.round((dz.duration ?? 180) * 1000),
        artworkUrl: isSafeHttpsUrl(dz.album?.cover_xl ?? dz.album?.cover_big ?? dz.album?.cover_medium),
        previewUrl: isSafeHttpsUrl(dz.preview),
        hasSyncedLyrics: false,
        providers: ['Deezer'],
      });
    }

    const results = Array.from(map.values());
    results.sort((a, b) => {
      const score = (x: SearchResultItem) =>
        (x.hasSyllableHint ? 5 : 0) +
        (x.hasSyncedLyrics ? 4 : 0) +
        (x.artworkUrl ? 0.5 : 0) +
        (x.previewUrl ? 1 : 0) +
        x.providers.length * 0.6;
      return score(b) - score(a);
    });

    const trimmed = results.slice(0, 12);
    // Warm artwork cache from search results immediately
    for (const item of trimmed) {
      if (item.artworkUrl) {
        setCached(artworkCache, `art|${normKey(item.title, item.artist)}`, item.artworkUrl, ARTWORK_CACHE_MAX, ARTWORK_HIT_TTL_MS);
      }
    }
    if (trimmed.length > 0) {
      setCached(searchCache, cacheKey, trimmed, SEARCH_CACHE_MAX, SEARCH_CACHE_TTL_MS);
    }
    return trimmed;
  })();

  inFlightSearches.set(cacheKey, work);
  try {
    return await work;
  } finally {
    inFlightSearches.delete(cacheKey);
  }
}

/**
 * Fetches EVERY lyrics & artwork endpoint simultaneously on tick 0 with LRU+TTL caching
 * and in-flight request deduplication so repeat & concurrent lookups finish instantaneously.
 */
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

  const cacheKey = `${normKey(title, artist)}|l:${input.lrclibId ?? ''}|n:${input.neteaseId ?? ''}`;
  const cached = getCached(trackCache, cacheKey);
  if (cached.hit) {
    const val = cached.value ?? null;
    if (val && (input.artworkUrl || input.previewUrl)) {
      return {
        ...val,
        artworkUrl: isSafeHttpsUrl(input.artworkUrl) ?? val.artworkUrl,
        previewUrl: isSafeHttpsUrl(input.previewUrl) ?? val.previewUrl,
      };
    }
    return val;
  }

  const inFlight = inFlightTracks.get(cacheKey);
  if (inFlight) return inFlight;

  const work = (async (): Promise<SongTrack | null> => {
    const query = artist ? `${title} ${artist}` : title;
    const estDurationMs = Math.max(30_000, Math.round(input.durationMs || 200_000));

    // Launch ALL metadata, artwork, AND lyrics provider pipelines simultaneously at t=0
    const itunesTask = (async () => {
      if (input.artworkUrl && input.previewUrl) return [] as ItunesItem[];
      const primary = await searchItunes(query);
      if (primary.length > 0 || !artist) return primary;
      return searchItunes(title);
    })();

    const deezerTask = input.artworkUrl ? Promise.resolve([] as DeezerTrack[]) : searchDeezer(query);

    const neteaseTask = (async () => {
      if (input.neteaseId) {
        const lyrics = await fetchNetEaseLyrics(input.neteaseId);
        return { song: null as NetEaseSong | null, lyrics };
      }
      const list = await searchNetEase(query);
      const song = list[0] ?? null;
      if (!song) return { song: null, lyrics: {} as { yrc?: string | null; lrc?: string | null; klyric?: string | null } };
      const lyrics = await fetchNetEaseLyrics(song.id);
      return { song, lyrics };
    })();

    const lrcLibTask = fetchLrcLibMatchParallel(title, artist, input.lrclibId);
    const kuGouTask = fetchKuGouLyrics(title, artist, estDurationMs);
    const qqTask = fetchQqMusicLyrics(title, artist);
    const ovhTask = artist ? fetchLyricsOvh(title, artist) : Promise.resolve(null);

    const [itSet, dzSet, neSet, lrcSet, kgSet, qqSet, ovhSet] = await Promise.allSettled([
      itunesTask,
      deezerTask,
      neteaseTask,
      lrcLibTask,
      kuGouTask,
      qqTask,
      ovhTask,
    ]);

    const itunesBest = itSet.status === 'fulfilled' ? itSet.value[0] : undefined;
    const deezerBest = dzSet.status === 'fulfilled' ? dzSet.value[0] : undefined;
    const neteaseBestSong = neSet.status === 'fulfilled' ? neSet.value.song : null;
    const neteaseLyrics = neSet.status === 'fulfilled' ? neSet.value.lyrics : {};
    const lrcRecord = lrcSet.status === 'fulfilled' ? lrcSet.value : null;
    const kugouLyrics = kgSet.status === 'fulfilled' ? kgSet.value : {};
    const qqLyrics = qqSet.status === 'fulfilled' ? qqSet.value : {};
    const ovhPlain = ovhSet.status === 'fulfilled' ? ovhSet.value : null;

    const resolvedArtist =
      artist ||
      cleanStr(lrcRecord?.artistName) ||
      cleanStr(itunesBest?.artistName) ||
      cleanStr(deezerBest?.artist?.name) ||
      'Unknown Artist';

    const resolvedAlbum =
      cleanStr(input.album) ||
      cleanStr(lrcRecord?.albumName) ||
      cleanStr(itunesBest?.collectionName) ||
      cleanStr(deezerBest?.album?.title) ||
      cleanStr(neteaseBestSong?.album?.name ?? neteaseBestSong?.al?.name) ||
      undefined;

    const resolvedDurationMs = Math.max(
      30_000,
      Math.round(
        input.durationMs ||
          (lrcRecord?.duration ? lrcRecord.duration * 1000 : 0) ||
          itunesBest?.trackTimeMillis ||
          (deezerBest?.duration ? deezerBest.duration * 1000 : 0) ||
          neteaseBestSong?.duration ||
          neteaseBestSong?.dt ||
          180_000
      )
    );

    const artworkUrl =
      isSafeHttpsUrl(input.artworkUrl) ??
      upgradeItunesArtwork(itunesBest?.artworkUrl100) ??
      isSafeHttpsUrl(
        deezerBest?.album?.cover_xl ??
          deezerBest?.album?.cover_big ??
          deezerBest?.album?.cover_medium
      ) ??
      isSafeHttpsUrl(neteaseBestSong?.album?.picUrl ?? neteaseBestSong?.al?.picUrl) ??
      qqLyrics.artworkUrl;

    const previewUrl =
      isSafeHttpsUrl(input.previewUrl) ??
      isSafeHttpsUrl(itunesBest?.previewUrl) ??
      isSafeHttpsUrl(deezerBest?.preview);

    if (artworkUrl) {
      setCached(artworkCache, `art|${normKey(title, resolvedArtist)}`, artworkUrl, ARTWORK_CACHE_MAX, ARTWORK_HIT_TTL_MS);
    }

    const lrcHasEnhanced = Boolean(
      lrcRecord?.syncedLyrics && /<\d{1,2}:\d{2}/.test(lrcRecord.syncedLyrics)
    );
    const neLrcHasEnhanced = Boolean(
      neteaseLyrics.lrc && /<\d{1,2}:\d{2}/.test(neteaseLyrics.lrc)
    );
    const qqLrcHasEnhanced = Boolean(
      qqLyrics.lrc && /<\d{1,2}:\d{2}/.test(qqLyrics.lrc)
    );

    const enhancedCandidate = lrcHasEnhanced
      ? lrcRecord?.syncedLyrics
      : neLrcHasEnhanced
        ? neteaseLyrics.lrc
        : qqLrcHasEnhanced
          ? qqLyrics.lrc
          : null;

    let pickedSource = '';
    const parsed = parseBestLyrics(
      {
        yrc: neteaseLyrics.yrc,
        krc: kugouLyrics.krc,
        lyricsfile: lrcRecord?.lyricsfile,
        klyric: neteaseLyrics.klyric,
        enhancedLrc: enhancedCandidate,
        lrc: lrcRecord?.syncedLyrics ?? neteaseLyrics.lrc,
        qqLrc: qqLyrics.lrc,
        kugouLrc: kugouLyrics.lrc,
        plain: lrcRecord?.plainLyrics ?? ovhPlain,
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
    } else if (parsed.lines.length >= 1) {
      pickedSource = lrcRecord?.plainLyrics ? 'LRCLIB Plain' : ovhPlain ? 'Lyrics.ovh' : 'NetEase Plain';
    }

    if (parsed.lines.length === 0) {
      setCached(trackCache, cacheKey, null, TRACK_CACHE_MAX, TRACK_MISS_TTL_MS);
      return null;
    }

    const { lines, highlights } = analyzeSongStructure(parsed.lines, parsed.durationMs);
    const mood = classifyLyricMood(lines, title, resolvedArtist);

    const track: SongTrack = {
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

    setCached(trackCache, cacheKey, track, TRACK_CACHE_MAX, TRACK_HIT_TTL_MS);
    return track;
  })();

  inFlightTracks.set(cacheKey, work);
  try {
    return await work;
  } finally {
    inFlightTracks.delete(cacheKey);
  }
}
