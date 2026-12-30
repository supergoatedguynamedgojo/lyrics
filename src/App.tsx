/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Settings, Loader2 } from 'lucide-react';
import type {
  AudioSourceMode,
  LiveBridgeCommandAction,
  LiveBridgePayload,
  LiveBridgePresence,
  SongTrack,
  VisualMode,
  VisualSettings,
} from './types/lyrics';
import { enrichTrack } from './utils/demoTracks';
import { parseBestLyrics } from './utils/lyricsParser';
import { resolveTrackFromResponse } from './utils/rawLyricsToTrack';
import { MODE_MAP } from './utils/moods';
import { deriveThemeFromTitle, type CoverTheme } from './utils/coverPalette';
import { buildRomanizedTrack } from './utils/rtlAndScript';
import { BeatEngine } from './audio/beatEngine';
import { WallpaperCanvas } from './components/WallpaperCanvas';
import { PlaybackDock } from './components/PlaybackDock';
import { SongRevealOverlay } from './components/SongRevealOverlay';
import { SettingsDrawer, type SettingsTab } from './components/SettingsDrawer';
import { useLiveBridgeSocket } from './pages/LiveBridgePage';

const DEFAULT_SETTINGS: VisualSettings = {
  mode: 'inferno',
  layout: 'lens',
  fontStyle: 'inter-tight',
  wipeIntensity: 1.0,
  particleDensity: 0.95,
  reactiveStrength: 1.0,
  showNeighbors: true,
  autoPeakLoop: false,
  autoMoodSync: true,
  audioOffsetMs: 0,
  playbackRate: 1.0,
  bpmOverride: null,
  manualWordScale: 1.0,
  showAlbumBackdrop: true,
  albumBlur: 38,
  coverTintStrength: 0.72,
  filmGrain: true,
  hidePlayerInWallpaper: true,
  scriptDisplay: 'original',
  showTranslation: false,
  translationLang: 'en',
  textDirection: 'auto',
};

export default function App() {
  const [liveTrack, setLiveTrack] = useState<SongTrack | null>(null);
  const [livePayload, setLivePayload] = useState<LiveBridgePayload | null>(null);
  const [livePresence, setLivePresence] = useState<LiveBridgePresence>({
    bridgeConnected: false,
    bridgeCount: 0,
    viewerCount: 1,
  });
  const [settings, setSettings] = useState<VisualSettings>(DEFAULT_SETTINGS);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentMs, setCurrentMs] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('bridge');
  const [toastError, setToastError] = useState<string | null>(null);

  const [audioMode, setAudioMode] = useState<AudioSourceMode>('pulse');
  const [audioError, setAudioError] = useState<string | null>(null);
  const [analyzingAi, setAnalyzingAi] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [transformLoading, setTransformLoading] = useState(false);
  const [transformError, setTransformError] = useState<string | null>(null);
  const transformCacheRef = useRef(
    new Map<string, { romanized: string[]; translations: string[] }>()
  );

  const [coverTheme, setCoverTheme] = useState<CoverTheme>(() =>
    deriveThemeFromTitle('Lyricframe', 'Live Standby', DEFAULT_SETTINGS.mode)
  );
  const [revealKey, setRevealKey] = useState(0);
  const [modeFlashKey, setModeFlashKey] = useState(0);

  const track = liveTrack;
  const displayTrack = useMemo(
    () =>
      liveTrack && settings.scriptDisplay === 'romanized'
        ? buildRomanizedTrack(liveTrack)
        : liveTrack,
    [liveTrack, settings.scriptDisplay]
  );

  const appRef = useRef<HTMLDivElement | null>(null);
  const timeRef = useRef<number>(0);
  const lastServerPosRef = useRef<number>(-1);
  const lastServerTrackKeyRef = useRef<string>('');
  const liveCommandRef = useRef<((action: LiveBridgeCommandAction, positionMs?: number) => void) | null>(null);
  const beatEngineRef = useRef<BeatEngine | null>(null);
  if (!beatEngineRef.current) {
    beatEngineRef.current = new BeatEngine();
  }
  const audioElRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    return () => {
      beatEngineRef.current?.dispose();
    };
  }, []);

  // Sync dynamic cover theme accent CSS variables across the entire dark UI
  useEffect(() => {
    const root = document.documentElement.style;
    root.setProperty('--lf-accent', coverTheme.hex);
    root.setProperty('--lf-accent-rgb', coverTheme.rgb.join(', '));
  }, [coverTheme]);

  // Auto-hide toast errors after 5s
  useEffect(() => {
    if (!toastError) return;
    const t = setTimeout(() => setToastError(null), 5000);
    return () => clearTimeout(t);
  }, [toastError]);

  // Fetch & cache romanization / translation when enabled (never resets track reveal or playback!)
  useEffect(() => {
    const needRomanize = settings.scriptDisplay !== 'original';
    const needTranslate = settings.showTranslation;
    if (!liveTrack || liveTrack.lines.length === 0 || (!needRomanize && !needTranslate)) {
      setTransformLoading(false);
      setTransformError(null);
      return;
    }

    const lang = settings.translationLang || 'en';
    const missingRom = needRomanize && liveTrack.lines.some((l) => !l.romanized);
    const missingTr = needTranslate && liveTrack.lines.some((l) => !l.translation);
    if (!missingRom && !missingTr) {
      setTransformLoading(false);
      setTransformError(null);
      return;
    }

    const cacheKey = `${liveTrack.id}|${lang}|${needRomanize ? 1 : 0}|${needTranslate ? 1 : 0}`;
    const applyCached = (data: { romanized: string[]; translations: string[] }) => {
      setLiveTrack((prev) => {
        if (!prev || prev.id !== liveTrack.id) return prev;
        let changed = false;
        const nextLines = prev.lines.map((line, i) => {
          const nextRom =
            needRomanize && data.romanized[i] ? data.romanized[i] : line.romanized;
          const nextTr =
            needTranslate && data.translations[i] ? data.translations[i] : line.translation;
          if (nextRom !== line.romanized || nextTr !== line.translation) {
            changed = true;
            return { ...line, romanized: nextRom, translation: nextTr };
          }
          return line;
        });
        return changed ? { ...prev, lines: nextLines } : prev;
      });
    };

    const cached = transformCacheRef.current.get(cacheKey);
    if (cached) {
      applyCached(cached);
      setTransformLoading(false);
      setTransformError(null);
      return;
    }

    let cancelled = false;
    setTransformLoading(true);
    setTransformError(null);

    void fetch('/api/lyrics/transform', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: liveTrack.title,
        artist: liveTrack.artist,
        lines: liveTrack.lines.map((l) => l.text),
        romanize: needRomanize,
        translate: needTranslate,
        targetLang: lang,
      }),
    })
      .then(async (res) => {
        const data = (await res.json()) as {
          romanized?: string[];
          translations?: string[];
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok) {
          setTransformError(data?.error || 'Could not transform lyrics.');
          return;
        }
        const entry = {
          romanized: Array.isArray(data.romanized) ? data.romanized : [],
          translations: Array.isArray(data.translations) ? data.translations : [],
        };
        if (transformCacheRef.current.size >= 24) {
          const oldest = transformCacheRef.current.keys().next().value;
          if (oldest) transformCacheRef.current.delete(oldest);
        }
        transformCacheRef.current.set(cacheKey, entry);
        applyCached(entry);
      })
      .catch(() => {
        if (!cancelled) setTransformError('Could not reach translation service.');
      })
      .finally(() => {
        if (!cancelled) setTransformLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    liveTrack?.id,
    settings.scriptDisplay,
    settings.showTranslation,
    settings.translationLang,
  ]);

  const applyTrack = useCallback(
    (nextTrack: SongTrack, startMs = 0, playNow = true) => {
      setLiveTrack(nextTrack);
      setRevealKey((k) => k + 1);
      timeRef.current = startMs;
      setCurrentMs(startMs);
      setIsPlaying(playNow);
      setAiError(null);
      if (settings.autoMoodSync) {
        const meta = MODE_MAP[nextTrack.mood.mode] ?? MODE_MAP.inferno;
        setSettings((prev) => {
          if (prev.mode !== meta.id) {
            setModeFlashKey((k) => k + 1);
          }
          return {
            ...prev,
            mode: meta.id,
            fontStyle: meta.defaultFont,
            bpmOverride: null,
          };
        });
      }
      if (audioElRef.current) {
        audioElRef.current.pause();
        if (audioMode === 'preview' && nextTrack.previewUrl) {
          audioElRef.current.src = nextTrack.previewUrl;
          audioElRef.current.currentTime = startMs / 1000;
          if (playNow) void audioElRef.current.play().catch(() => {});
        } else if (audioMode === 'preview') {
          setAudioMode('pulse');
          beatEngineRef.current?.usePulseMode();
        }
      }
    },
    [audioMode, settings.autoMoodSync]
  );

  const handleSeek = useCallback(
    (ms: number) => {
      if (!track) return;
      const clamped = Math.max(0, Math.min(track.durationMs, ms));
      timeRef.current = clamped;
      setCurrentMs(clamped);
      if (audioMode === 'file' || audioMode === 'preview') {
        if (audioElRef.current) {
          try {
            audioElRef.current.currentTime = Math.min(
              audioElRef.current.duration || clamped / 1000,
              clamped / 1000
            );
          } catch {
            // ignore seek bounds
          }
        }
        return;
      }
      liveCommandRef.current?.('seek', clamped);
    },
    [audioMode, track]
  );

  const handleTogglePlay = useCallback(() => {
    setIsPlaying((prev) => {
      const next = !prev;
      if (audioMode === 'file' || audioMode === 'preview') {
        if (audioElRef.current) {
          if (next) void audioElRef.current.play().catch(() => {});
          else audioElRef.current.pause();
        }
      } else {
        liveCommandRef.current?.(next ? 'play' : 'pause');
      }
      return next;
    });
  }, [audioMode]);

  const handleJumpPeak = useCallback(() => {
    const peak = track?.highlights[0];
    if (peak) handleSeek(peak.startMs);
  }, [handleSeek, track]);

  const handleSkipTrack = useCallback((delta: number) => {
    liveCommandRef.current?.(delta < 0 ? 'previous' : 'next');
  }, []);

  const handleSelectMode = useCallback((mode: VisualMode) => {
    const meta = MODE_MAP[mode];
    setSettings((prev) => {
      if (prev.mode !== mode) {
        setModeFlashKey((k) => k + 1);
      }
      return { ...prev, mode, fontStyle: meta.defaultFont };
    });
  }, []);

  const handleImportCustomLyrics = useCallback(
    (title: string, artist: string, raw: string) => {
      const looksLikeYaml = /^\s*lines\s*:/m.test(raw) && /^\s*-\s+/m.test(raw);
      const parsed = parseBestLyrics(
        {
          yrc: /^\[\d+,\d+\]\(\d+,\d+,\d+\)/m.test(raw) ? raw : null,
          lyricsfile: looksLikeYaml ? raw : null,
          enhancedLrc: /<\d{1,2}:\d{2}/.test(raw) ? raw : null,
          lrc: /^\[\d{1,2}:\d{2}/m.test(raw) ? raw : null,
          plain: raw,
        },
        180_000
      );
      if (parsed.lines.length === 0) {
        setToastError('No readable lyrics lines found.');
        return;
      }
      const nextTrack = enrichTrack({
        id: `custom-${Date.now()}`,
        title,
        artist,
        durationMs: parsed.durationMs,
        source:
          looksLikeYaml
            ? 'Lyricsfile YAML'
            : parsed.syncTier === 'syllable' || parsed.syncTier === 'word'
              ? 'Custom ELRC/YRC'
              : parsed.syncTier === 'line'
                ? 'Custom LRC'
                : 'Custom Text',
        syncTier: parsed.syncTier,
        isEstimatedTiming: parsed.isEstimatedTiming,
        lines: parsed.lines,
      });
      applyTrack(nextTrack, 0, true);
    },
    [applyTrack]
  );

  const handleAudioModeChange = useCallback(
    async (mode: AudioSourceMode) => {
      setAudioError(null);
      const engine = beatEngineRef.current;
      if (!engine) return;

      if (mode === 'pulse') {
        engine.usePulseMode();
        if (audioElRef.current) audioElRef.current.pause();
        setAudioMode('pulse');
        return;
      }

      if (mode === 'mic') {
        const res = await engine.connectMicrophone();
        if (!res.ok) {
          setAudioError(res.error || 'Could not enable microphone.');
          return;
        }
        setAudioMode('mic');
        return;
      }

      if (mode === 'preview' && track?.previewUrl && audioElRef.current) {
        const el = audioElRef.current;
        el.crossOrigin = 'anonymous';
        el.src = track.previewUrl;
        el.currentTime = 0;
        engine.connectAudioElement(el);
        try {
          await el.play();
          setAudioMode('preview');
          setIsPlaying(true);
        } catch {
          setAudioError('Audio preview playback was blocked by browser policy.');
        }
      }
    },
    [track?.previewUrl]
  );

  const handleUploadAudio = useCallback(async (file: File) => {
    setAudioError(null);
    const engine = beatEngineRef.current;
    const el = audioElRef.current;
    if (!engine || !el) return;
    const url = URL.createObjectURL(file);
    el.src = url;
    el.currentTime = 0;
    engine.connectAudioElement(el);
    try {
      await el.play();
      setAudioMode('file');
      setIsPlaying(true);
      timeRef.current = 0;
      setCurrentMs(0);
    } catch {
      setAudioError('Could not play the selected audio file.');
    }
  }, []);

  const handleAnalyzeWithAi = useCallback(async () => {
    if (!track) return;
    setAnalyzingAi(true);
    setAiError(null);
    try {
      const res = await fetch('/api/analyze-song', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: track.title,
          artist: track.artist,
          lines: track.lines.map((l) => l.text),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAiError(data?.error || 'Mood analysis failed.');
        return;
      }
      const nextMood = data.mood ?? track.mood;
      const aiHighlights = Array.isArray(data.highlights)
        ? data.highlights.map(
            (h: {
              id: string;
              label: string;
              reason: string;
              startLineIndex: number;
              endLineIndex: number;
              score: number;
            }) => {
              const sLine = track.lines[h.startLineIndex] ?? track.lines[0];
              const eLine = track.lines[h.endLineIndex] ?? sLine;
              return {
                ...h,
                startMs: sLine.startMs,
                endMs: eLine.endMs,
              };
            }
          )
        : track.highlights;

      const updatedLines = track.lines.map((line) => {
        const hit = aiHighlights.find(
          (hl: { startLineIndex: number; endLineIndex: number; label: string }) =>
            line.index >= hl.startLineIndex && line.index <= hl.endLineIndex
        );
        return {
          ...line,
          isPeak: Boolean(hit),
          sectionLabel: hit?.label,
        };
      });

      setLiveTrack((prev) =>
        prev
          ? {
              ...prev,
              mood: nextMood,
              highlights: aiHighlights,
              lines: updatedLines,
              aiAnalyzed: true,
            }
          : prev
      );
      const meta = MODE_MAP[nextMood.mode as VisualMode] ?? MODE_MAP.inferno;
      setModeFlashKey((k) => k + 1);
      setSettings((prev) => ({
        ...prev,
        mode: meta.id,
        fontStyle: meta.defaultFont,
        bpmOverride: null,
      }));
    } catch {
      setAiError('Could not connect to AI mood analysis.');
    } finally {
      setAnalyzingAi(false);
    }
  }, [track]);

  const handleLiveStateReceived = useCallback((payload: LiveBridgePayload) => {
    setLivePayload(payload);
    const incoming = resolveTrackFromResponse(payload);
    if (!incoming) {
      setLiveTrack(null);
      setIsPlaying(false);
      lastServerTrackKeyRef.current = '';
      lastServerPosRef.current = -1;
      timeRef.current = payload.positionMs ?? 0;
      setCurrentMs(payload.positionMs ?? 0);
      return;
    }

    const pos = Math.max(0, payload.positionMs ?? 0);
    const playNow = Boolean(payload.isPlaying);
    const trackKey = `${incoming.title.toLowerCase()}|${incoming.artist.toLowerCase()}`;

    setLiveTrack((prev) => {
      if (
        prev &&
        prev.title === incoming.title &&
        prev.artist === incoming.artist &&
        prev.source === incoming.source
      ) {
        const prevServerPos = lastServerPosRef.current;
        const serverMoved = prevServerPos < 0 || Math.abs(pos - prevServerPos) > 100;
        const isFrozenZeroWhilePlaying =
          playNow && pos < 250 && timeRef.current > 2200 && !serverMoved;
        if (!isFrozenZeroWhilePlaying && serverMoved) {
          lastServerPosRef.current = pos;
          const drift = Math.abs(timeRef.current - pos);
          if (drift > 320) {
            timeRef.current = pos;
            setCurrentMs(pos);
          } else if (drift > 12) {
            timeRef.current = timeRef.current + (pos - timeRef.current) * 0.18;
          }
        }
        setIsPlaying(playNow);
        return prev;
      }

      lastServerTrackKeyRef.current = trackKey;
      lastServerPosRef.current = pos;
      timeRef.current = pos;
      setCurrentMs(pos);
      setIsPlaying(playNow);
      setRevealKey((k) => k + 1);
      const meta = MODE_MAP[incoming.mood.mode] ?? MODE_MAP.inferno;
      setSettings((s) => {
        if (!s.autoMoodSync) return s;
        if (s.mode !== meta.id) setModeFlashKey((k) => k + 1);
        return { ...s, mode: meta.id, fontStyle: meta.defaultFont, bpmOverride: null };
      });
      return incoming;
    });
  }, []);

  const handleLivePositionSync = useCallback((positionMs: number, playNow: boolean) => {
    const pos = Math.max(0, positionMs);
    const prevServerPos = lastServerPosRef.current;
    // Ignore repeated frozen timestamps (e.g. players reporting 0 while actively playing)
    const serverMoved = prevServerPos < 0 || Math.abs(pos - prevServerPos) > 100;
    const isFrozenZeroWhilePlaying = playNow && pos < 250 && timeRef.current > 2200 && !serverMoved;

    if (!isFrozenZeroWhilePlaying && serverMoved) {
      lastServerPosRef.current = pos;
      const drift = Math.abs(timeRef.current - pos);
      if (drift > 320) {
        timeRef.current = pos;
        setCurrentMs(pos);
      } else if (drift > 12) {
        timeRef.current = timeRef.current + (pos - timeRef.current) * 0.18;
      }
    }
    setIsPlaying(playNow);
  }, []);

  const handleRegisterCommandSender = useCallback(
    (fn: ((action: LiveBridgeCommandAction, positionMs?: number) => void) | null) => {
      liveCommandRef.current = fn;
    },
    []
  );

  const { connState } = useLiveBridgeSocket({
    onStateReceived: handleLiveStateReceived,
    onPositionSync: handleLivePositionSync,
    onPresenceChange: setLivePresence,
    onRegisterCommandSender: handleRegisterCommandSender,
  });

  // Global keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;

      if (e.key === 'Escape') {
        setSettingsOpen(false);
        return;
      }

      if (inInput) return;

      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.key.toLowerCase() === 'h') {
        setSettings((prev) => ({
          ...prev,
          hidePlayerInWallpaper: !prev.hidePlayerInWallpaper,
        }));
      } else if (e.key.toLowerCase() === 'p') {
        handleJumpPeak();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleJumpPeak, handleTogglePlay]);

  const bpmDisplay = settings.bpmOverride ?? track?.mood.bpm ?? 98;
  const isFetching = livePayload?.status === 'fetching' && Boolean(livePayload.title);
  const fetchError = livePayload?.status === 'error' ? livePayload.error : null;

  return (
    <div
      ref={appRef}
      className="relative w-screen h-screen overflow-hidden bg-[#03050C] text-[#F8FAFC]"
      data-route="live"
      data-mode={settings.mode}
      data-layout={settings.layout}
      data-playing={String(Boolean(track) && isPlaying)}
    >
      {/* Hidden audio element for preview / uploaded file FFT */}
      <audio
        ref={audioElRef}
        crossOrigin="anonymous"
        className="hidden"
        onTimeUpdate={(e) => {
          if (audioMode === 'file' || audioMode === 'preview') {
            timeRef.current = e.currentTarget.currentTime * 1000;
          }
        }}
      />

      {/* Full-bleed Live Wallpaper Canvas (starts in Lens + Wallpaper Mode) */}
      <div className="fixed inset-0 z-0">
        <WallpaperCanvas
          track={displayTrack}
          settings={settings}
          isPlaying={isPlaying}
          timeRef={timeRef}
          beatEngine={beatEngineRef.current!}
          onBeatTick={setCurrentMs}
          onCoverThemeChange={setCoverTheme}
          hidePlayer={settings.hidePlayerInWallpaper}
        />
      </div>

      {/* GSAP 3D cover reveal card & mode transition pulse */}
      <SongRevealOverlay
        track={track}
        coverTheme={coverTheme}
        revealKey={revealKey}
        modeFlashKey={modeFlashKey}
      />

      {/* Quiet minimal standby text when no live track has arrived yet */}
      {!track && !settingsOpen && (
        <div className="fixed inset-0 z-10 flex flex-col items-center justify-center px-6 text-center pointer-events-none">
          <div className="max-w-md space-y-2.5">
            {isFetching ? (
              <>
                <Loader2
                  size={20}
                  className="mx-auto animate-spin"
                  style={{ color: 'var(--lf-accent)' }}
                />
                <h2 className="text-xl md:text-2xl font-semibold tracking-tight text-white">
                  {livePayload?.title}
                </h2>
                <p className="text-xs text-slate-300/75">
                  {livePayload?.artist ? `${livePayload.artist} · ` : ''}Fetching synced lyrics...
                </p>
              </>
            ) : (
              <>
                <h2 className="text-xl md:text-2xl font-semibold tracking-tight text-white/88">
                  Waiting for live track
                </h2>
                <p className="text-xs text-slate-300/65 leading-relaxed">
                  {fetchError
                    ? fetchError
                    : livePresence.bridgeConnected
                      ? 'Bridge connected. Start playing a song.'
                      : 'Open settings to connect the Live Bridge.'}
                </p>
              </>
            )}
          </div>
        </div>
      )}

      {/* Only the Settings icon shown at the top */}
      <button
        type="button"
        onClick={() => setSettingsOpen((o) => !o)}
        aria-label={settingsOpen ? 'Close settings' : 'Open settings'}
        aria-expanded={settingsOpen}
        title="Settings"
        className={`fixed top-4 right-4 z-[60] p-2 rounded-lg backdrop-blur-md border transition-all ${
          settingsOpen
            ? 'bg-white text-zinc-950 border-white opacity-100'
            : 'bg-black/60 hover:bg-black/85 text-zinc-200 border-white/10 opacity-60 hover:opacity-100 focus-visible:opacity-100'
        }`}
      >
        <Settings size={16} />
      </button>

      {/* Optional Playback Dock (hidden by default in wallpaper mode, toggle in Settings or press H) */}
      {!settings.hidePlayerInWallpaper && (
        <PlaybackDock
          track={track}
          currentMs={currentMs}
          isPlaying={isPlaying}
          activeMode={settings.mode}
          activeLayout={settings.layout}
          bpm={bpmDisplay}
          isLiveMode
          bridgeConnected={livePresence.bridgeConnected}
          onTogglePlay={handleTogglePlay}
          onSeek={handleSeek}
          onPrevTrack={() => handleSkipTrack(-1)}
          onNextTrack={() => handleSkipTrack(1)}
          onJumpPeak={handleJumpPeak}
          onSelectMode={handleSelectMode}
          onSelectLayout={(layout) => setSettings((prev) => ({ ...prev, layout }))}
          onOpenLyrics={() => {
            setSettingsTab('lyrics');
            setSettingsOpen(true);
          }}
        />
      )}

      {toastError && (
        <div
          role="alert"
          className="fixed top-16 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl bg-rose-950/90 backdrop-blur-xl border border-rose-400/30 text-xs text-rose-100 shadow-xl"
        >
          {toastError}
        </div>
      )}

      {/* Unified Settings Drawer: Bridge + Effects + Lyrics + Socket Status */}
      <SettingsDrawer
        open={settingsOpen}
        activeTab={settingsTab}
        onTabChange={setSettingsTab}
        onClose={() => setSettingsOpen(false)}
        connState={connState}
        presence={livePresence}
        currentTrack={liveTrack}
        livePayload={livePayload}
        settings={settings}
        onChangeSettings={(patch) =>
          setSettings((prev) => {
            if (patch.mode && patch.mode !== prev.mode) {
              setModeFlashKey((k) => k + 1);
            }
            if (patch.translationLang && patch.translationLang !== prev.translationLang) {
              setLiveTrack((t) =>
                t
                  ? { ...t, lines: t.lines.map((l) => ({ ...l, translation: undefined })) }
                  : t
              );
            }
            return { ...prev, ...patch };
          })
        }
        audioMode={audioMode}
        onAudioModeChange={handleAudioModeChange}
        onUploadAudio={handleUploadAudio}
        hasPreviewUrl={Boolean(track?.previewUrl)}
        audioError={audioError}
        analyzingAi={analyzingAi}
        aiError={aiError}
        onAnalyzeWithAi={() => void handleAnalyzeWithAi()}
        transformLoading={transformLoading}
        transformError={transformError}
        detectedBpm={track?.mood.bpm ?? 98}
        currentMs={currentMs}
        onSeek={handleSeek}
        onSelectTrack={(t) => applyTrack(t, 0, true)}
        onImportCustomLyrics={handleImportCustomLyrics}
      />
    </div>
  );
}
