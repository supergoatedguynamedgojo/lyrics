import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import { fetchBestSongLyrics, lookupArtworkUrl, searchSongs } from './server/lyricsService';
import { buildDirectoryZip } from './server/zipHelper';
import { DEMO_TRACKS } from './src/utils/demoTracks';
import { createMoodProfile } from './src/utils/moods';
import { TRANSLATION_LANGUAGES, transliterateFallback } from './src/utils/rtlAndScript';
import type {
  LiveBridgeCommandAction,
  LiveBridgePayload,
  LiveBridgePresence,
  VisualMode,
} from './src/types/lyrics';

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.set('trust proxy', true);
app.use(express.json({ limit: '256kb' }));

// Shared Gemini client (server-side only)
const geminiKey = process.env.GEMINI_API_KEY;
const ai = geminiKey
  ? new GoogleGenAI({
      apiKey: geminiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    })
  : null;

// In-memory real-time /live bridge state (starts completely empty — no sample song in live mode)
let liveState: LiveBridgePayload = {
  title: '',
  artist: '',
  positionMs: 0,
  durationMs: 0,
  isPlaying: false,
  source: 'Waiting for bridge',
  status: 'idle',
  updatedAt: Date.now(),
  track: null,
  error: null,
};

let latestFetchSeq = 0;
const sseClients = new Set<express.Response>();
const browserSockets = new Set<WebSocket>();
const bridgeSockets = new Set<WebSocket>();

function getPresence(): LiveBridgePresence {
  return {
    bridgeConnected: bridgeSockets.size > 0,
    bridgeCount: bridgeSockets.size,
    viewerCount: browserSockets.size,
  };
}

function safeSendWs(ws: WebSocket, message: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // socket closing
    }
  }
}

function broadcastPresence(): void {
  const payload = { type: 'presence', ...getPresence() };
  for (const ws of browserSockets) safeSendWs(ws, payload);
  for (const ws of bridgeSockets) safeSendWs(ws, payload);
}

function nowMsHighRes(): number {
  return performance.timeOrigin + performance.now();
}

function broadcastLiveState(payload: LiveBridgePayload): void {
  const sseFrame = `event: track\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(sseFrame);
    } catch {
      sseClients.delete(res);
    }
  }
  const wsMsg = { type: 'track', state: payload, presence: getPresence(), serverTs: nowMsHighRes() };
  for (const ws of browserSockets) safeSendWs(ws, wsMsg);
}

function broadcastPositionDelta(positionMs: number, isPlaying: boolean): void {
  const serverTs = nowMsHighRes();
  const updatedAt = Math.round(serverTs);
  const wsMsg = { type: 'position', positionMs, isPlaying, updatedAt, serverTs };
  for (const ws of browserSockets) safeSendWs(ws, wsMsg);
  const sseFrame = `event: position\ndata: ${JSON.stringify({ positionMs, isPlaying, updatedAt, serverTs })}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(sseFrame);
    } catch {
      sseClients.delete(res);
    }
  }
}

function broadcastCommandToBridges(action: LiveBridgeCommandAction, positionMs?: number): number {
  const payload = {
    type: 'command',
    action,
    ...(typeof positionMs === 'number' ? { positionMs } : {}),
    ts: Date.now(),
  };
  let delivered = 0;
  for (const ws of bridgeSockets) {
    if (ws.readyState === WebSocket.OPEN) {
      safeSendWs(ws, payload);
      delivered += 1;
    }
  }
  return delivered;
}

function verifyTokenValue(candidate: string): boolean {
  const expected = process.env.LIVE_BRIDGE_TOKEN?.trim();
  if (!expected) return true; // Optional token when running locally in preview
  const token = candidate.trim();
  if (!token) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function verifyBridgeToken(req: express.Request): boolean {
  const authHeader = req.headers.authorization ?? '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  return verifyTokenValue(bearer);
}

function handleIncomingLiveTrack(input: {
  title: string;
  artist: string;
  album?: string;
  positionMs: number;
  durationMs?: number;
  isPlaying: boolean;
  source: string;
}): { accepted: boolean; immediateState: LiveBridgePayload; queuedFetch: boolean } {
  const title = input.title.trim().slice(0, 160);
  const artist = input.artist.trim().slice(0, 160);
  const positionMs = Math.max(0, Math.min(3_600_000, Number.isFinite(input.positionMs) ? input.positionMs : 0));
  const durationMs =
    typeof input.durationMs === 'number' && Number.isFinite(input.durationMs) && input.durationMs > 0
      ? Math.min(3_600_000, input.durationMs)
      : undefined;
  const isPlaying = Boolean(input.isPlaying);
  const source = input.source.trim().slice(0, 60) || 'Live Bridge';
  const album = input.album?.trim().slice(0, 140) || undefined;

  const sameSong =
    Boolean(liveState.title) &&
    liveState.title.toLowerCase() === title.toLowerCase() &&
    liveState.artist.toLowerCase() === artist.toLowerCase();

  if (sameSong) {
    liveState = {
      ...liveState,
      positionMs,
      durationMs: durationMs ?? liveState.durationMs,
      isPlaying,
      source,
      updatedAt: Date.now(),
    };
    if (liveState.track) {
      broadcastPositionDelta(positionMs, isPlaying);
    } else {
      broadcastLiveState(liveState);
    }
    return { accepted: true, immediateState: liveState, queuedFetch: false };
  }

  // New song: update state IMMEDIATELY & respond fast without blocking on upstream lyric APIs
  const seq = ++latestFetchSeq;
  const startedAt = Date.now();
  liveState = {
    title,
    artist,
    album,
    positionMs,
    durationMs: durationMs ?? 180_000,
    isPlaying,
    source,
    status: 'fetching',
    updatedAt: startedAt,
    track: null,
    error: null,
  };
  broadcastLiveState(liveState);

  // Check starter match instantaneously, otherwise run lyric waterfall asynchronously
  const demoMatch = DEMO_TRACKS.find(
    (d) =>
      d.title.toLowerCase() === title.toLowerCase() &&
      (!artist || d.artist.toLowerCase() === artist.toLowerCase())
  );

  if (demoMatch) {
    liveState = {
      ...liveState,
      artist: demoMatch.artist,
      album: demoMatch.album ?? album,
      durationMs: demoMatch.durationMs,
      status: 'ready',
      track: demoMatch,
      updatedAt: Date.now(),
      error: null,
    };
    broadcastLiveState(liveState);
    return { accepted: true, immediateState: liveState, queuedFetch: false };
  }

  void fetchBestSongLyrics({
    title,
    artist,
    album,
    durationMs,
  })
    .then((fetched) => {
      if (seq !== latestFetchSeq) return; // stale song fetch superseded
      const elapsed = liveState.isPlaying ? Math.max(0, Date.now() - liveState.updatedAt) : 0;
      const syncedPos = Math.min(
        fetched?.durationMs ?? liveState.durationMs ?? 180_000,
        (liveState.positionMs ?? 0) + elapsed
      );
      if (fetched) {
        liveState = {
          title,
          artist: fetched.artist || artist,
          album: fetched.album ?? album,
          positionMs: syncedPos,
          durationMs: fetched.durationMs,
          isPlaying: liveState.isPlaying,
          source: liveState.source,
          status: 'ready',
          updatedAt: Date.now(),
          track: fetched,
          error: null,
        };
      } else {
        liveState = {
          ...liveState,
          status: 'error',
          track: null,
          updatedAt: Date.now(),
          error: `No synced lyrics found for "${title}"${artist ? ` by ${artist}` : ''}.`,
        };
      }
      broadcastLiveState(liveState);
    })
    .catch(() => {
      if (seq !== latestFetchSeq) return;
      liveState = {
        ...liveState,
        status: 'error',
        track: null,
        updatedAt: Date.now(),
        error: `Could not reach lyrics providers for "${title}".`,
      };
      broadcastLiveState(liveState);
    });

  return { accepted: true, immediateState: liveState, queuedFetch: true };
}

// -----------------------------------------------------------------------------
// API Routes
// -----------------------------------------------------------------------------

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, aiAvailable: Boolean(ai), liveClients: sseClients.size, ...getPresence() });
});

const ALLOWED_ARTWORK_HOSTS = [
  'mzstatic.com',
  'apple.com',
  '126.net',
  '163.com',
  'scdn.co',
  'spotifycdn.com',
  'googleusercontent.com',
  'ytimg.com',
  'ggpht.com',
  'dzcdn.net',
  'deezer.com',
  'qpic.cn',
  'gtimg.cn',
  'qq.com',
  'kgimg.com',
  'kugou.com',
  'last.fm',
  'fastly.net',
  'fbcdn.net',
  'bcbits.com',
  'sndcdn.com',
  'coverartarchive.org',
  'archive.org',
  'wikimedia.org',
];

function isAllowedArtworkHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return ALLOWED_ARTWORK_HOSTS.some((domain) => lower === domain || lower.endsWith(`.${domain}`));
}

const ARTWORK_BIN_CACHE_MAX = 120;
const ARTWORK_BIN_TTL_MS = 12 * 60 * 60 * 1000;
const artworkBinCache = new Map<string, { buf: Buffer; contentType: string; expiresAt: number }>();
const inFlightArtworkBin = new Map<string, Promise<{ buf: Buffer; contentType: string } | { status: number; error: string }>>();

app.get('/api/artwork-lookup', async (req, res) => {
  const title = typeof req.query.title === 'string' ? req.query.title.trim().slice(0, 140) : '';
  const artist = typeof req.query.artist === 'string' ? req.query.artist.trim().slice(0, 140) : '';
  if (!title) {
    res.status(400).json({ error: 'Title is required.' });
    return;
  }
  try {
    const artworkUrl = await lookupArtworkUrl(title, artist);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.json({ artworkUrl });
  } catch {
    res.json({ artworkUrl: null });
  }
});

app.get('/api/artwork-proxy', async (req, res) => {
  const raw = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  if (!raw || raw.length > 700) {
    res.status(400).json({ error: 'Invalid artwork URL.' });
    return;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    res.status(400).json({ error: 'Malformed artwork URL.' });
    return;
  }
  if (parsed.protocol === 'http:') {
    parsed.protocol = 'https:';
  }
  if (parsed.protocol !== 'https:' || !isAllowedArtworkHost(parsed.hostname)) {
    res.status(403).json({ error: 'Artwork host not permitted.' });
    return;
  }

  const normalizedUrl = parsed.toString();
  const cached = artworkBinCache.get(normalizedUrl);
  if (cached && Date.now() < cached.expiresAt) {
    artworkBinCache.delete(normalizedUrl);
    artworkBinCache.set(normalizedUrl, cached);
    res.setHeader('Content-Type', cached.contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-Artwork-Cache', 'HIT');
    res.send(cached.buf);
    return;
  }
  if (cached) artworkBinCache.delete(normalizedUrl);

  let task = inFlightArtworkBin.get(normalizedUrl);
  if (!task) {
    task = (async () => {
      try {
        const upstream = await fetch(normalizedUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; Lyricframe/1.0)',
            Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          },
          signal: AbortSignal.timeout(6500),
          redirect: 'follow',
        });
        if (upstream.url) {
          try {
            const finalUrl = new URL(upstream.url);
            if (finalUrl.protocol !== 'https:' || !isAllowedArtworkHost(finalUrl.hostname)) {
              return { status: 403, error: 'Redirect artwork host not permitted.' };
            }
          } catch {
            return { status: 502, error: 'Invalid redirect URL.' };
          }
        }
        if (!upstream.ok) {
          return { status: upstream.status, error: 'Upstream artwork unavailable.' };
        }
        const rawCt = (upstream.headers.get('content-type') || '').toLowerCase();
        const ct = rawCt.startsWith('image/')
          ? rawCt.split(';')[0]
          : normalizedUrl.endsWith('.png')
            ? 'image/png'
            : normalizedUrl.endsWith('.webp')
              ? 'image/webp'
              : 'image/jpeg';
        const arrayBuf = await upstream.arrayBuffer();
        if (arrayBuf.byteLength === 0) {
          return { status: 502, error: 'Empty artwork response.' };
        }
        if (arrayBuf.byteLength > 5 * 1024 * 1024) {
          return { status: 413, error: 'Artwork exceeds size limit.' };
        }
        const buf = Buffer.from(arrayBuf);
        while (artworkBinCache.size >= ARTWORK_BIN_CACHE_MAX) {
          const oldest = artworkBinCache.keys().next().value;
          if (!oldest) break;
          artworkBinCache.delete(oldest);
        }
        artworkBinCache.set(normalizedUrl, {
          buf,
          contentType: ct,
          expiresAt: Date.now() + ARTWORK_BIN_TTL_MS,
        });
        return { buf, contentType: ct };
      } catch {
        return { status: 502, error: 'Failed to proxy artwork.' };
      }
    })();
    inFlightArtworkBin.set(normalizedUrl, task);
  }

  try {
    const result = await task;
    if ('error' in result) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-Artwork-Cache', 'MISS');
    res.send(result.buf);
  } finally {
    inFlightArtworkBin.delete(normalizedUrl);
  }
});

app.get('/api/lyrics/search', async (req, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length < 1 || q.length > 140) {
      res.status(400).json({ error: 'Please enter a valid song name (1–140 characters).' });
      return;
    }
    const results = await searchSongs(q);
    res.json({ results });
  } catch (err) {
    console.error('Lyrics search error:', err);
    res.status(502).json({ error: 'Could not reach lyrics providers right now.' });
  }
});

app.post('/api/lyrics/fetch', async (req, res) => {
  try {
    const body = req.body ?? {};
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 160) : '';
    if (!title) {
      res.status(400).json({ error: 'Song title is required.' });
      return;
    }
    const track = await fetchBestSongLyrics({
      title,
      artist: typeof body.artist === 'string' ? body.artist.trim().slice(0, 160) : undefined,
      album: typeof body.album === 'string' ? body.album.trim().slice(0, 160) : undefined,
      durationMs:
        typeof body.durationMs === 'number' && Number.isFinite(body.durationMs)
          ? Math.max(10_000, Math.min(1_200_000, body.durationMs))
          : undefined,
      lrclibId:
        typeof body.lrclibId === 'number' && Number.isInteger(body.lrclibId) && body.lrclibId > 0
          ? body.lrclibId
          : undefined,
      neteaseId:
        typeof body.neteaseId === 'number' && Number.isInteger(body.neteaseId) && body.neteaseId > 0
          ? body.neteaseId
          : undefined,
      artworkUrl: typeof body.artworkUrl === 'string' ? body.artworkUrl.slice(0, 500) : undefined,
      previewUrl: typeof body.previewUrl === 'string' ? body.previewUrl.slice(0, 500) : undefined,
    });

    if (!track) {
      res.status(404).json({
        error: `No lyrics found for "${title}". Try adding the artist name or paste custom lyrics.`,
      });
      return;
    }

    res.json({ track });
  } catch (err) {
    console.error('Lyrics fetch error:', err);
    res.status(502).json({ error: 'Failed to retrieve lyrics from upstream sources.' });
  }
});

// Server-side Gemini AI mood & best-song-part analyzer
app.post('/api/analyze-song', async (req, res) => {
  if (!ai) {
    res.status(503).json({
      error: 'AI analysis is unavailable because GEMINI_API_KEY is not configured in Settings > Secrets.',
    });
    return;
  }

  try {
    const body = req.body ?? {};
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : '';
    const artist = typeof body.artist === 'string' ? body.artist.trim().slice(0, 120) : '';
    const linesInput: unknown[] = Array.isArray(body.lines) ? body.lines.slice(0, 120) : [];

    if (!title || linesInput.length === 0) {
      res.status(400).json({ error: 'Track title and lyrics lines are required.' });
      return;
    }

    const indexedLyrics = linesInput
      .map((entry, idx) => {
        const text =
          typeof entry === 'string'
            ? entry
            : entry && typeof entry === 'object' && 'text' in entry
              ? String((entry as { text: unknown }).text)
              : '';
        return `${idx}: ${text.slice(0, 180)}`;
      })
      .join('\n');

    const prompt = `Analyze the following song lyrics for a live visual wallpaper display.
Song: "${title}" by "${artist || 'Unknown'}"

Indexed lyrics:
${indexedLyrics}

Pick the single best visual wallpaper mode from: "inferno" (fiery/passionate/intense), "tide" (water/melancholic/deep/dreamy), "constellation" (cosmic/hopeful/nostalgic night), "aurora" (ethereal/serene/luminous), "storm" (high-energy/driving/electric), "noir" (intimate/minimal/moody/velvet).
Identify the 1 to 3 strongest continuous song sections (Peak Chorus, Emotional Bridge, Final Climax, Opening Hook) using exact 0-based line indices from the list above.`;

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input: prompt,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            mode: {
              type: 'string',
              enum: ['inferno', 'tide', 'constellation', 'aurora', 'storm', 'noir'],
            },
            moodName: { type: 'string' },
            description: { type: 'string' },
            energy: { type: 'number' },
            bpm: { type: 'integer' },
            highlights: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string' },
                  reason: { type: 'string' },
                  startLineIndex: { type: 'integer' },
                  endLineIndex: { type: 'integer' },
                  score: { type: 'integer' },
                },
                required: ['label', 'reason', 'startLineIndex', 'endLineIndex', 'score'],
              },
            },
          },
          required: ['mode', 'moodName', 'description', 'energy', 'bpm', 'highlights'],
        },
      },
    });

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      res.status(502).json({ error: 'Empty response from analysis model.' });
      return;
    }

    const parsed = JSON.parse(rawText) as {
      mode: VisualMode;
      moodName: string;
      description: string;
      energy: number;
      bpm: number;
      highlights: {
        label: string;
        reason: string;
        startLineIndex: number;
        endLineIndex: number;
        score: number;
      }[];
    };

    const allowedModes: VisualMode[] = ['inferno', 'tide', 'constellation', 'aurora', 'storm', 'noir'];
    const safeMode: VisualMode = allowedModes.includes(parsed.mode) ? parsed.mode : 'constellation';
    const mood = createMoodProfile(safeMode, {
      moodName: String(parsed.moodName || '').slice(0, 40) || undefined,
      description: String(parsed.description || '').slice(0, 140) || undefined,
      energy: Math.min(1, Math.max(0.15, Number(parsed.energy) || 0.7)),
      bpm: Math.round(Math.min(170, Math.max(64, Number(parsed.bpm) || 104))),
    });

    const maxIdx = linesInput.length - 1;
    const highlights = (Array.isArray(parsed.highlights) ? parsed.highlights : [])
      .slice(0, 3)
      .map((h, idx) => {
        const s = Math.max(0, Math.min(maxIdx, Number(h.startLineIndex) || 0));
        const e = Math.max(s, Math.min(maxIdx, Number(h.endLineIndex) || s));
        return {
          id: `ai-hl-${idx}-${s}-${e}`,
          label: String(h.label || 'Highlight').slice(0, 32),
          reason: String(h.reason || 'Peak moment').slice(0, 96),
          startLineIndex: s,
          endLineIndex: e,
          score: Math.min(100, Math.max(50, Number(h.score) || 88)),
        };
      });

    res.json({ mood, highlights });
  } catch (err) {
    console.error('Gemini analyze error:', err);
    res.status(502).json({
      error: 'AI mood analysis failed. Check GEMINI_API_KEY in Settings > Secrets or retry shortly.',
    });
  }
});

// Server-side lyrics romanization (Latin transliteration) & translation
const transformCache = new Map<string, { romanized: string[]; translations: string[]; provider: string }>();

async function fallbackTranslateLines(lines: string[], targetLang: string): Promise<string[]> {
  // Batch with newline delimiter via public translate endpoint (chunks of ~18 lines to stay well under URL limits)
  const out = new Array<string>(lines.length).fill('');
  const chunkSize = 18;
  for (let start = 0; start < lines.length; start += chunkSize) {
    const slice = lines.slice(start, start + chunkSize);
    const joined = slice.join('\n');
    try {
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(joined)}`;
      const resp = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 Lyricframe/1.0' },
        signal: AbortSignal.timeout(7000),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as unknown;
      if (Array.isArray(data) && Array.isArray(data[0])) {
        const full = (data[0] as unknown[])
          .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
          .join('');
        const split = full.split('\n');
        for (let i = 0; i < slice.length; i++) {
          out[start + i] = (split[i] ?? '').trim() || slice[i];
        }
        continue;
      }
    } catch {
      // Fallback: leave original text for this chunk if upstream unreachable
    }
    for (let i = 0; i < slice.length; i++) {
      out[start + i] = slice[i];
    }
  }
  return out;
}

app.post('/api/lyrics/transform', async (req, res) => {
  try {
    const body = req.body ?? {};
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : '';
    const artist = typeof body.artist === 'string' ? body.artist.trim().slice(0, 120) : '';
    const rawLines: unknown[] = Array.isArray(body.lines) ? body.lines.slice(0, 160) : [];
    const wantRomanize = Boolean(body.romanize);
    const wantTranslate = Boolean(body.translate);
    const rawLang = typeof body.targetLang === 'string' ? body.targetLang.trim().toLowerCase() : 'en';
    const langMeta = TRANSLATION_LANGUAGES.find((l) => l.code === rawLang) ?? TRANSLATION_LANGUAGES[0];

    const lines = rawLines.map((item) =>
      typeof item === 'string' ? item.slice(0, 260) : ''
    );
    if (lines.length === 0 || (!wantRomanize && !wantTranslate)) {
      res.status(400).json({ error: 'Provide lyric lines and at least one transform option.' });
      return;
    }

    const cacheKey = crypto
      .createHash('sha1')
      .update(`${langMeta.code}|${wantRomanize ? 1 : 0}|${wantTranslate ? 1 : 0}|${lines.join('\n')}`)
      .digest('hex');

    const cached = transformCache.get(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    let romanized: string[] = lines.map((l) => l);
    let translations: string[] = lines.map(() => '');
    let provider = 'fallback';

    if (ai) {
      try {
        const numbered = lines.map((text, idx) => `${idx}: ${text}`).join('\n');
        const tasks: string[] = [];
        if (wantRomanize) {
          tasks.push(
            '- "romanized": natural phonetic Latin transliteration (Roman Urdu, Roman Arabic, Romaji, Pinyin, Romanized Korean/Hindi/etc.) for EVERY line in exact index order. Keep lines that are already plain Latin script unchanged.'
          );
        }
        if (wantTranslate) {
          tasks.push(
            `- "translations": natural, poetic translation into ${langMeta.label} (${langMeta.code}) for EVERY line in exact index order.`
          );
        }

        const prompt = `Transform these song lyrics line-by-line while strictly preserving line count (${lines.length}) and order.
Song: "${title || 'Untitled'}" by "${artist || 'Unknown'}"

Tasks:
${tasks.join('\n')}

Indexed lyrics:
${numbered}

Return JSON with arrays of exact length ${lines.length}.`;

        const interaction = await ai.interactions.create({
          model: 'gemini-helium',
          input: prompt,
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                romanized: { type: 'array', items: { type: 'string' } },
                translations: { type: 'array', items: { type: 'string' } },
              },
              required: ['romanized', 'translations'],
            },
          },
        });

        const rawText = interaction.output_text?.trim();
        if (rawText) {
          const parsed = JSON.parse(rawText) as {
            romanized?: unknown[];
            translations?: unknown[];
          };
          if (wantRomanize && Array.isArray(parsed.romanized) && parsed.romanized.length > 0) {
            romanized = lines.map((orig, i) => {
              const v = parsed.romanized?.[i];
              return typeof v === 'string' && v.trim() ? v.trim() : transliterateFallback(orig);
            });
          }
          if (wantTranslate && Array.isArray(parsed.translations) && parsed.translations.length > 0) {
            translations = lines.map((orig, i) => {
              const v = parsed.translations?.[i];
              return typeof v === 'string' && v.trim() ? v.trim() : orig;
            });
          }
          provider = 'gemini';
        }
      } catch (err) {
        console.warn('Gemini transform fallback triggered:', err instanceof Error ? err.message : err);
      }
    }

    if (provider !== 'gemini') {
      if (wantRomanize) {
        romanized = lines.map((l) => transliterateFallback(l));
      }
      if (wantTranslate) {
        translations = await fallbackTranslateLines(lines, langMeta.code);
      }
      provider = wantTranslate ? 'translate-fallback' : 'phonetic-fallback';
    }

    const result = { romanized, translations, provider };
    if (transformCache.size >= 40) {
      const oldest = transformCache.keys().next().value;
      if (oldest) transformCache.delete(oldest);
    }
    transformCache.set(cacheKey, result);
    res.json(result);
  } catch (err) {
    console.error('Lyrics transform error:', err);
    res.status(502).json({ error: 'Could not romanize or translate lyrics.' });
  }
});

// Real-time /live endpoints
app.get('/api/live/current', (_req, res) => {
  res.json(liveState);
});

app.get('/api/live/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  res.write(`event: track\ndata: ${JSON.stringify(liveState)}\n\n`);
  sseClients.add(res);

  const keepAlive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepAlive);
      sseClients.delete(res);
    }
  }, 20_000);

  req.on('close', () => {
    clearInterval(keepAlive);
    sseClients.delete(res);
  });
});

app.post('/api/live/update', (req, res) => {
  if (!verifyBridgeToken(req)) {
    res.status(401).json({ error: 'Invalid or missing bridge token.' });
    return;
  }

  try {
    const body = req.body ?? {};
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 160) : '';
    const artist = typeof body.artist === 'string' ? body.artist.trim().slice(0, 160) : '';
    if (!title) {
      res.status(400).json({ error: 'Field "title" is required.' });
      return;
    }

    const result = handleIncomingLiveTrack({
      title,
      artist,
      album: typeof body.album === 'string' ? body.album : undefined,
      positionMs: typeof body.positionMs === 'number' ? body.positionMs : 0,
      durationMs: typeof body.durationMs === 'number' ? body.durationMs : undefined,
      isPlaying: typeof body.isPlaying === 'boolean' ? body.isPlaying : true,
      source: typeof body.source === 'string' ? body.source : 'Rust Bridge',
    });

    res.status(result.queuedFetch ? 202 : 200).json({
      ok: true,
      queued: result.queuedFetch,
      state: result.immediateState,
      presence: getPresence(),
    });
  } catch (err) {
    console.error('Live update error:', err);
    res.status(500).json({ error: 'Failed to process live track update.' });
  }
});

app.post('/api/live/command', (req, res) => {
  const body = req.body ?? {};
  const action = body.action;
  const allowedActions: LiveBridgeCommandAction[] = [
    'play',
    'pause',
    'toggle',
    'next',
    'previous',
    'seek',
  ];
  if (!allowedActions.includes(action)) {
    res.status(400).json({ error: 'Unsupported playback command.' });
    return;
  }
  const positionMs =
    typeof body.positionMs === 'number' && Number.isFinite(body.positionMs)
      ? Math.max(0, Math.min(3_600_000, body.positionMs))
      : undefined;
  const delivered = broadcastCommandToBridges(action, positionMs);
  res.json({ ok: true, delivered });
});

const sendRustBridgeZip: express.RequestHandler = (_req, res) => {
  const rustDir = path.resolve(process.cwd(), 'rust-bridge');
  if (!fs.existsSync(rustDir)) {
    res.status(404).json({ error: 'Rust bridge project not found.' });
    return;
  }
  const zipBuf = buildDirectoryZip(rustDir, 'lyricframe-bridge');
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="lyricframe-bridge-rust.zip"');
  res.send(zipBuf);
};

app.get('/api/live/rust-bridge', sendRustBridgeZip);
app.get('/api/live/script', sendRustBridgeZip);

app.get('/api/live/site-bundle', (_req, res) => {
  const distDir = path.resolve(process.cwd(), 'dist');
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    res.status(404).json({
      error: 'Built website bundle (dist/) not found. Run npm run build first.',
    });
    return;
  }
  const zipBuf = buildDirectoryZip(distDir, 'site');
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="site.zip"');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(zipBuf);
});

// -----------------------------------------------------------------------------
// Static / Vite Integration
// -----------------------------------------------------------------------------

async function start(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API route not found.' });
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 64 * 1024,
    perMessageDeflate: false,
  });

  server.on('upgrade', (req, socket, head) => {
    let pathname = '';
    let searchParams = new URLSearchParams();
    try {
      const parsed = new URL(req.url ?? '/', `http://${req.headers.host || 'localhost'}`);
      pathname = parsed.pathname;
      searchParams = parsed.searchParams;
    } catch {
      socket.destroy();
      return;
    }

    if (pathname !== '/ws/live') {
      return;
    }

    const role = searchParams.get('role') === 'bridge' ? 'bridge' : 'browser';
    if (role === 'bridge') {
      const authHeader = req.headers.authorization ?? '';
      const bearer = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7)
        : searchParams.get('token') ?? '';
      if (!verifyTokenValue(bearer)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    if ('setNoDelay' in socket && typeof socket.setNoDelay === 'function') {
      socket.setNoDelay(true);
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, role);
    });
  });

  const aliveMap = new WeakMap<WebSocket, boolean>();
  const ALLOWED_CMDS: LiveBridgeCommandAction[] = [
    'play',
    'pause',
    'toggle',
    'next',
    'previous',
    'seek',
  ];

  wss.on('connection', (ws: WebSocket, _req: http.IncomingMessage, role: 'browser' | 'bridge') => {
    aliveMap.set(ws, true);
    ws.on('pong', () => aliveMap.set(ws, true));

    if (role === 'bridge') {
      bridgeSockets.add(ws);
    } else {
      browserSockets.add(ws);
    }

    safeSendWs(ws, { type: 'state', state: liveState, presence: getPresence(), serverTs: nowMsHighRes() });
    broadcastPresence();

    ws.on('message', (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        safeSendWs(ws, { type: 'error', error: 'Invalid JSON frame.' });
        return;
      }

      const type = typeof msg.type === 'string' ? msg.type : '';
      if (type === 'ping') {
        const serverTs = nowMsHighRes();
        safeSendWs(ws, {
          type: 'pong',
          clientTs: typeof msg.clientTs === 'number' ? msg.clientTs : null,
          serverTs,
          ts: Math.round(serverTs),
        });
        return;
      }

      if (type === 'request_sync') {
        if (role === 'browser') {
          for (const b of bridgeSockets) safeSendWs(b, { type: 'request_sync', ts: Date.now() });
        }
        safeSendWs(ws, { type: 'state', state: liveState, presence: getPresence(), serverTs: nowMsHighRes() });
        return;
      }

      if (role === 'bridge' && type === 'track_update') {
        const title = typeof msg.title === 'string' ? msg.title.trim().slice(0, 160) : '';
        if (!title) {
          safeSendWs(ws, { type: 'ack', ok: false, error: 'Missing title' });
          return;
        }
        const artist = typeof msg.artist === 'string' ? msg.artist.trim().slice(0, 160) : '';
        const res = handleIncomingLiveTrack({
          title,
          artist,
          album: typeof msg.album === 'string' ? msg.album : undefined,
          positionMs: typeof msg.positionMs === 'number' ? msg.positionMs : 0,
          durationMs: typeof msg.durationMs === 'number' ? msg.durationMs : undefined,
          isPlaying: typeof msg.isPlaying === 'boolean' ? msg.isPlaying : true,
          source: typeof msg.source === 'string' ? msg.source : 'Rust WS Bridge',
        });
        safeSendWs(ws, {
          type: 'ack',
          ok: true,
          queued: res.queuedFetch,
          title,
          artist,
        });
        return;
      }

      if (role === 'bridge' && type === 'position_sync') {
        const positionMs =
          typeof msg.positionMs === 'number' && Number.isFinite(msg.positionMs)
            ? Math.max(0, Math.min(3_600_000, msg.positionMs))
            : liveState.positionMs ?? 0;
        const isPlaying =
          typeof msg.isPlaying === 'boolean' ? msg.isPlaying : Boolean(liveState.isPlaying);
        liveState = { ...liveState, positionMs, isPlaying, updatedAt: Date.now() };
        broadcastPositionDelta(positionMs, isPlaying);
        return;
      }

      if (role === 'browser' && type === 'command') {
        const action = msg.action as LiveBridgeCommandAction;
        if (!ALLOWED_CMDS.includes(action)) {
          safeSendWs(ws, { type: 'error', error: 'Unsupported command.' });
          return;
        }
        const positionMs =
          typeof msg.positionMs === 'number' && Number.isFinite(msg.positionMs)
            ? Math.max(0, Math.min(3_600_000, msg.positionMs))
            : undefined;
        if (action === 'play' || action === 'pause') {
          liveState = { ...liveState, isPlaying: action === 'play', updatedAt: Date.now() };
          broadcastPositionDelta(liveState.positionMs ?? 0, Boolean(liveState.isPlaying));
        } else if (action === 'toggle') {
          const nextPlay = !liveState.isPlaying;
          liveState = { ...liveState, isPlaying: nextPlay, updatedAt: Date.now() };
          broadcastPositionDelta(liveState.positionMs ?? 0, nextPlay);
        } else if (action === 'seek' && typeof positionMs === 'number') {
          liveState = { ...liveState, positionMs, updatedAt: Date.now() };
          broadcastPositionDelta(positionMs, Boolean(liveState.isPlaying));
        }
        const delivered = broadcastCommandToBridges(action, positionMs);
        safeSendWs(ws, { type: 'command_ack', ok: true, action, delivered });
        return;
      }
    });

    ws.on('close', () => {
      browserSockets.delete(ws);
      bridgeSockets.delete(ws);
      broadcastPresence();
    });

    ws.on('error', () => {
      browserSockets.delete(ws);
      bridgeSockets.delete(ws);
      broadcastPresence();
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of [...browserSockets, ...bridgeSockets]) {
      if (aliveMap.get(ws) === false) {
        browserSockets.delete(ws);
        bridgeSockets.delete(ws);
        ws.terminate();
        continue;
      }
      aliveMap.set(ws, false);
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    }
  }, 25_000);

  server.on('close', () => clearInterval(heartbeat));

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Lyricframe running on http://localhost:${PORT} (2-way WS at /ws/live)`);
  });
}

start().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
