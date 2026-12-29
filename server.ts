import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { GoogleGenAI } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import { fetchBestSongLyrics, searchSongs } from './server/lyricsService';
import { buildDirectoryZip } from './server/zipHelper';
import { DEMO_TRACKS } from './src/utils/demoTracks';
import { createMoodProfile } from './src/utils/moods';
import type { LiveBridgePayload, VisualMode } from './src/types/lyrics';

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

// In-memory real-time /live bridge state + SSE subscribers
let liveState: LiveBridgePayload = {
  title: DEMO_TRACKS[0].title,
  artist: DEMO_TRACKS[0].artist,
  album: DEMO_TRACKS[0].album,
  positionMs: 0,
  durationMs: DEMO_TRACKS[0].durationMs,
  isPlaying: true,
  source: 'Showcase Ready',
  updatedAt: Date.now(),
  track: DEMO_TRACKS[0],
  error: null,
};

const sseClients = new Set<express.Response>();

function broadcastLiveState(payload: LiveBridgePayload): void {
  const frame = `event: track\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(frame);
    } catch {
      sseClients.delete(res);
    }
  }
}

function verifyBridgeToken(req: express.Request): boolean {
  const expected = process.env.LIVE_BRIDGE_TOKEN?.trim();
  if (!expected) return true; // Optional token when running locally in preview
  const authHeader = req.headers.authorization ?? '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// -----------------------------------------------------------------------------
// API Routes
// -----------------------------------------------------------------------------

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, aiAvailable: Boolean(ai), liveClients: sseClients.size });
});

const ALLOWED_ARTWORK_HOSTS = [
  'mzstatic.com',
  '126.net',
  '163.com',
  'scdn.co',
  'googleusercontent.com',
  'ytimg.com',
  'dzcdn.net',
];

function isAllowedArtworkHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return ALLOWED_ARTWORK_HOSTS.some((domain) => lower === domain || lower.endsWith(`.${domain}`));
}

app.get('/api/artwork-proxy', async (req, res) => {
  const raw = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  if (!raw || raw.length > 600) {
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
  if (parsed.protocol !== 'https:' || !isAllowedArtworkHost(parsed.hostname)) {
    res.status(403).json({ error: 'Artwork host not permitted.' });
    return;
  }

  try {
    const upstream = await fetch(parsed.toString(), {
      headers: { 'User-Agent': 'Lyricframe/1.0' },
      signal: AbortSignal.timeout(5500),
      redirect: 'error',
    });
    if (!upstream.ok) {
      res.status(upstream.status).json({ error: 'Upstream artwork unavailable.' });
      return;
    }
    const ct = upstream.headers.get('content-type') || '';
    if (!ct.startsWith('image/')) {
      res.status(415).json({ error: 'Upstream resource is not an image.' });
      return;
    }
    const arrayBuf = await upstream.arrayBuffer();
    if (arrayBuf.byteLength > 4 * 1024 * 1024) {
      res.status(413).json({ error: 'Artwork exceeds size limit.' });
      return;
    }
    res.setHeader('Content-Type', ct);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(Buffer.from(arrayBuf));
  } catch {
    res.status(502).json({ error: 'Failed to proxy artwork.' });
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

app.post('/api/live/update', async (req, res) => {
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

    const positionMs =
      typeof body.positionMs === 'number' && Number.isFinite(body.positionMs)
        ? Math.max(0, body.positionMs)
        : 0;
    const isPlaying = typeof body.isPlaying === 'boolean' ? body.isPlaying : true;
    const source =
      typeof body.source === 'string' ? body.source.trim().slice(0, 60) : 'Rust Bridge';
    const album = typeof body.album === 'string' ? body.album.trim().slice(0, 140) : undefined;

    const sameSong =
      liveState.title.toLowerCase() === title.toLowerCase() &&
      liveState.artist.toLowerCase() === artist.toLowerCase() &&
      Boolean(liveState.track);

    if (sameSong) {
      liveState = {
        ...liveState,
        positionMs,
        isPlaying,
        source,
        updatedAt: Date.now(),
      };
      broadcastLiveState(liveState);
      res.json({ ok: true, state: liveState });
      return;
    }

    // New song arrived -> fetch best lyrics across multi-API waterfall
    let track = null;
    let errorMsg: string | null = null;

    // Check if it matches one of the starter showcase tracks directly
    const demoMatch = DEMO_TRACKS.find(
      (d) =>
        d.title.toLowerCase() === title.toLowerCase() &&
        (!artist || d.artist.toLowerCase() === artist.toLowerCase())
    );
    if (demoMatch) {
      track = demoMatch;
    } else {
      track = await fetchBestSongLyrics({
        title,
        artist,
        album,
        durationMs:
          typeof body.durationMs === 'number' && Number.isFinite(body.durationMs)
            ? body.durationMs
            : undefined,
      });
      if (!track) {
        errorMsg = `No synced lyrics found for "${title}"${artist ? ` by ${artist}` : ''}.`;
      }
    }

    liveState = {
      title,
      artist: track?.artist ?? artist,
      album: track?.album ?? album,
      positionMs,
      durationMs: track?.durationMs ?? (typeof body.durationMs === 'number' ? body.durationMs : 180_000),
      isPlaying,
      source,
      updatedAt: Date.now(),
      track,
      error: errorMsg,
    };

    broadcastLiveState(liveState);
    res.json({ ok: true, state: liveState });
  } catch (err) {
    console.error('Live update error:', err);
    res.status(500).json({ error: 'Failed to process live track update.' });
  }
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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Lyricframe running on http://localhost:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
