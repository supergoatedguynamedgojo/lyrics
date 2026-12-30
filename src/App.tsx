/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { Minimize2, Loader2, Eye, EyeOff } from 'lucide-react';
import type {
  AudioSourceMode,
  LiveBridgeCommandAction,
  LiveBridgePayload,
  LiveBridgePresence,
  SearchResultItem,
  SongTrack,
  VisualMode,
  VisualSettings,
} from './types/lyrics';
import { DEMO_TRACKS, enrichTrack } from './utils/demoTracks';
import { parseBestLyrics } from './utils/lyricsParser';
import { resolveTrackFromResponse } from './utils/rawLyricsToTrack';
import { MODE_MAP } from './utils/moods';
import { deriveThemeFromTitle, type CoverTheme } from './utils/coverPalette';
import { BeatEngine } from './audio/beatEngine';
import { WallpaperCanvas } from './components/WallpaperCanvas';
import { TopBar } from './components/TopBar';
import { SearchBar } from './components/SearchBar';
import { EffectsDrawer } from './components/EffectsDrawer';
import { LyricsDrawer } from './components/LyricsDrawer';
import { PlaybackDock } from './components/PlaybackDock';
import { SongRevealOverlay } from './components/SongRevealOverlay';
import { LiveBridgePage } from './pages/LiveBridgePage';

const DEFAULT_SETTINGS: VisualSettings = {
  mode: 'inferno',
  layout: 'square',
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
  albumBlur: 44,
  coverTintStrength: 0.45,
  filmGrain: true,
  hidePlayerInWallpaper: true,
};

function getRouteFromPath(): 'studio' | 'live' {
  if (typeof window === 'undefined') return 'studio';
  return window.location.pathname.startsWith('/live') ? 'live' : 'studio';
}

export default function App() {
  const [route, setRoute] = useState<'studio' | 'live'>(getRouteFromPath);
  const [studioTrack, setStudioTrack] = useState<SongTrack>(DEMO_TRACKS[0]);
  const [liveTrack, setLiveTrack] = useState<SongTrack | null>(null);
  const [livePayload, setLivePayload] = useState<LiveBridgePayload | null>(null);
  const [livePresence, setLivePresence] = useState<LiveBridgePresence>({
    bridgeConnected: false,
    bridgeCount: 0,
    viewerCount: 1,
  });
  const [settings, setSettings] = useState<VisualSettings>(() => ({
    ...DEFAULT_SETTINGS,
    layout: getRouteFromPath() === 'live' ? 'lens' : DEFAULT_SETTINGS.layout,
  }));
  const [isPlaying, setIsPlaying] = useState(() => getRouteFromPath() !== 'live');
  const [currentMs, setCurrentMs] = useState(0);
  const [effectsOpen, setEffectsOpen] = useState(false);
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const [livePanelOpen, setLivePanelOpen] = useState(false);
  const [wallpaperMode, setWallpaperMode] = useState(false);
  const [loadingTrack, setLoadingTrack] = useState(false);
  const [toastError, setToastError] = useState<string | null>(null);

  const [audioMode, setAudioMode] = useState<AudioSourceMode>('pulse');
  const [audioError, setAudioError] = useState<string | null>(null);
  const [analyzingAi, setAnalyzingAi] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const [coverTheme, setCoverTheme] = useState<CoverTheme>(() =>
    deriveThemeFromTitle(
      getRouteFromPath() === 'live' ? 'Lyricframe' : DEMO_TRACKS[0].title,
      getRouteFromPath() === 'live' ? 'Live Standby' : DEMO_TRACKS[0].artist,
      DEFAULT_SETTINGS.mode
    )
  );
  const [revealKey, setRevealKey] = useState(0);
  const [modeFlashKey, setModeFlashKey] = useState(0);

  const track: SongTrack | null = route === 'live' ? liveTrack : studioTrack;

  const appRef = useRef<HTMLDivElement | null>(null);
  const timeRef = useRef<number>(getRouteFromPath() === 'live' ? 0 : 1500);
  const lastServerPosRef = useRef<number>(-1);
  const lastServerTrackKeyRef = useRef<string>('');
  const liveCommandRef = useRef<((action: LiveBridgeCommandAction, positionMs?: number) => void) | null>(null);
  const beatEngineRef = useRef<BeatEngine | null>(null);
  if (!beatEngineRef.current) {
    beatEngineRef.current = new BeatEngine();
  }
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onPop = () => {
      const next = getRouteFromPath();
      setRoute(next);
      if (next === 'live') {
        setSettings((prev) => (prev.layout === 'lens' ? prev : { ...prev, layout: 'lens' }));
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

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

  // GSAP staggered entrance for studio chrome on first paint
  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || !appRef.current) return;
    const ctx = gsap.context(() => {
      gsap.fromTo(
        '.lf-boot',
        { y: -12, opacity: 0 },
        {
          y: 0,
          opacity: 1,
          duration: 0.72,
          ease: 'expo.out',
          stagger: 0.07,
          clearProps: 'transform,opacity',
        }
      );
    }, appRef);
    return () => ctx.revert();
  }, []);

  // Auto-hide toast errors after 5s
  useEffect(() => {
    if (!toastError) return;
    const t = setTimeout(() => setToastError(null), 5000);
    return () => clearTimeout(t);
  }, [toastError]);

  const navigate = useCallback((next: 'studio' | 'live') => {
    const path = next === 'live' ? '/live' : '/';
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    setRoute(next);
    if (next === 'live') {
      setSettings((prev) => (prev.layout === 'lens' ? prev : { ...prev, layout: 'lens' }));
    }
    setEffectsOpen(false);
    setLyricsOpen(false);
  }, []);

  const applyTrack = useCallback(
    (nextTrack: SongTrack, startMs = 0, playNow = true) => {
      setStudioTrack(nextTrack);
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
      // Pause any previous audio element if switching songs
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

  const handleSeek = useCallback((ms: number) => {
    if (!track) return;
    const clamped = Math.max(0, Math.min(track.durationMs, ms));
    timeRef.current = clamped;
    setCurrentMs(clamped);
    if (route === 'live') {
      liveCommandRef.current?.('seek', clamped);
      return;
    }
    if (audioElRef.current && (audioMode === 'preview' || audioMode === 'file')) {
      try {
        audioElRef.current.currentTime = Math.min(
          audioElRef.current.duration || clamped / 1000,
          clamped / 1000
        );
      } catch {
        // ignore seek bounds
      }
    }
  }, [audioMode, route, track]);

  const handleTogglePlay = useCallback(() => {
    if (route === 'live') {
      setIsPlaying((prev) => {
        const next = !prev;
        liveCommandRef.current?.(next ? 'play' : 'pause');
        return next;
      });
      return;
    }
    setIsPlaying((prev) => {
      const next = !prev;
      if (audioElRef.current && (audioMode === 'preview' || audioMode === 'file')) {
        if (next) void audioElRef.current.play().catch(() => {});
        else audioElRef.current.pause();
      }
      return next;
    });
  }, [audioMode, route]);

  const handleJumpPeak = useCallback(() => {
    const peak = track?.highlights[0];
    if (peak) handleSeek(peak.startMs);
  }, [handleSeek, track]);

  const handleCycleDemo = useCallback(
    (delta: number) => {
      if (route === 'live') {
        liveCommandRef.current?.(delta < 0 ? 'previous' : 'next');
        return;
      }
      const idx = DEMO_TRACKS.findIndex((d) => d.id === studioTrack.id);
      const nextIdx =
        idx === -1 ? 0 : (idx + delta + DEMO_TRACKS.length) % DEMO_TRACKS.length;
      applyTrack(DEMO_TRACKS[nextIdx], 0, true);
    },
    [applyTrack, route, studioTrack.id]
  );

  const handleSelectMode = useCallback((mode: VisualMode) => {
    const meta = MODE_MAP[mode];
    setSettings((prev) => {
      if (prev.mode !== mode) {
        setModeFlashKey((k) => k + 1);
      }
      return { ...prev, mode, fontStyle: meta.defaultFont };
    });
  }, []);

  const handleSearchSelect = useCallback(
    async (item: SearchResultItem) => {
      setLoadingTrack(true);
      setToastError(null);
      try {
        const res = await fetch('/api/lyrics/fetch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: item.title,
            artist: item.artist,
            album: item.album,
            durationMs: item.durationMs,
            lrclibId: item.lrclibId,
            neteaseId: item.neteaseId,
            artworkUrl: item.artworkUrl,
            previewUrl: item.previewUrl,
          }),
        });
        const data = await res.json();
        const resolved = res.ok ? resolveTrackFromResponse(data) : null;
        if (!res.ok || !resolved) {
          setToastError(data?.error || 'Could not load lyrics for that song.');
          return;
        }
        applyTrack(resolved, 0, true);
      } catch {
        setToastError('Network error while loading lyrics.');
      } finally {
        setLoadingTrack(false);
      }
    },
    [applyTrack]
  );

  const handleImportCustomLyrics = useCallback(
    (title: string, artist: string, raw: string) => {
      const parsed = parseBestLyrics(
        {
          yrc: /^\[\d+,\d+\]\(\d+,\d+,\d+\)/m.test(raw) ? raw : null,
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
          parsed.syncTier === 'syllable'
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

      if (route === 'live') {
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
      } else {
        setStudioTrack((prev) => ({
          ...prev,
          mood: nextMood,
          highlights: aiHighlights,
          lines: updatedLines,
          aiAnalyzed: true,
        }));
      }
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
  }, [route, track]);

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
          if (drift > 220) {
            timeRef.current = pos;
            setCurrentMs(pos);
          } else if (drift > 12) {
            const nudged = timeRef.current + (pos - timeRef.current) * 0.45;
            timeRef.current = nudged;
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
      if (drift > 220) {
        timeRef.current = pos;
        setCurrentMs(pos);
      } else if (drift > 12) {
        const nudged = timeRef.current + (pos - timeRef.current) * 0.45;
        timeRef.current = nudged;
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

  // Global keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setWallpaperMode(false);
        searchInputRef.current?.focus();
        return;
      }

      if (e.key === 'Escape') {
        if (wallpaperMode) {
          setWallpaperMode(false);
          if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
        } else {
          setEffectsOpen(false);
          setLyricsOpen(false);
          setLivePanelOpen(false);
        }
        return;
      }

      if (inInput) return;

      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.key.toLowerCase() === 'f') {
        setWallpaperMode((prev) => !prev);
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
  }, [handleJumpPeak, handleTogglePlay, wallpaperMode]);

  const enterWallpaper = () => {
    setWallpaperMode(true);
    setEffectsOpen(false);
    setLyricsOpen(false);
    setLivePanelOpen(false);
    if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
      void document.documentElement.requestFullscreen().catch(() => {});
    }
  };

  const exitWallpaper = () => {
    setWallpaperMode(false);
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
  };

  const bpmDisplay = settings.bpmOverride ?? track?.mood.bpm ?? 98;

  return (
    <div
      ref={appRef}
      className="relative w-screen h-screen overflow-hidden bg-[#03050C] text-[#F8FAFC]"
      data-route={route}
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

      {/* Full-bleed Live Wallpaper Canvas */}
      <div className="fixed inset-0 z-0">
        <WallpaperCanvas
          track={track}
          settings={settings}
          isPlaying={isPlaying}
          timeRef={timeRef}
          beatEngine={beatEngineRef.current!}
          onBeatTick={setCurrentMs}
          onCoverThemeChange={setCoverTheme}
          hidePlayer={wallpaperMode && settings.hidePlayerInWallpaper}
        />
      </div>

      {/* GSAP 3D cover reveal card & mode transition pulse */}
      <SongRevealOverlay
        track={track}
        coverTheme={coverTheme}
        revealKey={revealKey}
        modeFlashKey={modeFlashKey}
      />

      {/* Wallpaper Mode discreet hover controls (Hide/Show Player + Exit) */}
      {wallpaperMode && (
        <>
          <div className="fixed top-4 right-4 z-50 flex items-center gap-2 opacity-25 hover:opacity-100 focus-within:opacity-100 transition-opacity">
            <button
              type="button"
              onClick={() =>
                setSettings((prev) => ({
                  ...prev,
                  hidePlayerInWallpaper: !prev.hidePlayerInWallpaper,
                }))
              }
              aria-label={
                settings.hidePlayerInWallpaper
                  ? 'Show player in wallpaper mode'
                  : 'Hide player in wallpaper mode'
              }
              title="Toggle player (H)"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#040916]/65 backdrop-blur-md border border-white/15 text-xs text-white hover:bg-[#040916]/90 transition-colors"
            >
              {settings.hidePlayerInWallpaper ? <Eye size={13} /> : <EyeOff size={13} />}
              <span>{settings.hidePlayerInWallpaper ? 'Show Player' : 'Hide Player'}</span>
            </button>
            <button
              type="button"
              onClick={exitWallpaper}
              aria-label="Exit wallpaper mode"
              title="Exit wallpaper mode (Esc)"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#040916]/65 backdrop-blur-md border border-white/15 text-xs text-white hover:bg-[#040916]/90 transition-colors"
            >
              <Minimize2 size={13} />
              <span>Exit</span>
            </button>
          </div>

          {!settings.hidePlayerInWallpaper && (
            <PlaybackDock
              track={track}
              currentMs={currentMs}
              isPlaying={isPlaying}
              activeMode={settings.mode}
              activeLayout={settings.layout}
              bpm={bpmDisplay}
              isLiveMode={route === 'live'}
              bridgeConnected={livePresence.bridgeConnected}
              onTogglePlay={handleTogglePlay}
              onSeek={handleSeek}
              onPrevTrack={() => handleCycleDemo(-1)}
              onNextTrack={() => handleCycleDemo(1)}
              onJumpPeak={handleJumpPeak}
              onSelectMode={handleSelectMode}
              onSelectLayout={(layout) => setSettings((prev) => ({ ...prev, layout }))}
              onOpenLyrics={() => {
                if (!track) return;
                setWallpaperMode(false);
                setLyricsOpen(true);
                setEffectsOpen(false);
              }}
            />
          )}
        </>
      )}

      {/* Standard Studio & Live Chrome */}
      {!wallpaperMode && (
        <>
          <TopBar
            route={route}
            onNavigate={navigate}
            effectsOpen={effectsOpen}
            lyricsOpen={lyricsOpen}
            onToggleEffects={() => {
              setEffectsOpen((o) => !o);
              setLyricsOpen(false);
            }}
            onToggleLyrics={() => {
              setLyricsOpen((o) => !o);
              setEffectsOpen(false);
            }}
            onEnterWallpaper={enterWallpaper}
          />

          {route === 'studio' && (
            <div className="lf-boot fixed top-16 left-5 right-5 z-20 flex flex-wrap items-center justify-between gap-3 pointer-events-none">
              <div className="pointer-events-auto w-full max-w-md">
                <SearchBar
                  onSelectSong={handleSearchSelect}
                  loadingTrack={loadingTrack}
                  inputRef={searchInputRef}
                />
              </div>
              <div className="hidden md:flex items-center gap-2 text-xs text-slate-200/95 px-3 py-1.5 rounded-lg bg-[#040916]/55 backdrop-blur-md border border-white/10">
                <span
                  className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: 'var(--lf-accent)' }}
                  aria-hidden="true"
                />
                <span>{MODE_MAP[settings.mode].moodName}</span>
                <span aria-hidden="true" className="text-slate-400">·</span>
                <span>{MODE_MAP[settings.mode].wipeStyle}</span>
                {track?.aiAnalyzed && (
                  <>
                    <span aria-hidden="true" className="text-slate-400">·</span>
                    <span style={{ color: coverTheme.softHex }}>AI tuned</span>
                  </>
                )}
              </div>
            </div>
          )}

          {route === 'live' && (
            <LiveBridgePage
              onStateReceived={handleLiveStateReceived}
              onPositionSync={handleLivePositionSync}
              onPresenceChange={setLivePresence}
              onRegisterCommandSender={handleRegisterCommandSender}
              currentTrack={liveTrack}
              livePayload={livePayload}
              activeMode={settings.mode}
              onSelectMode={handleSelectMode}
              panelOpen={livePanelOpen}
              onTogglePanel={setLivePanelOpen}
              wallpaperMode={wallpaperMode}
            />
          )}

          {loadingTrack && (
            <div className="fixed top-20 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 px-4 py-2 rounded-xl bg-[#040916]/85 backdrop-blur-xl border border-white/15 text-xs text-white shadow-2xl">
              <Loader2 size={14} className="animate-spin" style={{ color: 'var(--lf-accent)' }} />
              <span>Fetching best syllable &amp; synced lyrics...</span>
            </div>
          )}

          {toastError && (
            <div
              role="alert"
              className="fixed top-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl bg-rose-950/90 backdrop-blur-xl border border-rose-400/30 text-xs text-rose-100 shadow-xl"
            >
              {toastError}
            </div>
          )}

          <EffectsDrawer
            open={effectsOpen}
            onClose={() => setEffectsOpen(false)}
            settings={settings}
            onChange={(patch) =>
              setSettings((prev) => {
                if (patch.mode && patch.mode !== prev.mode) {
                  setModeFlashKey((k) => k + 1);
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
            detectedBpm={track?.mood.bpm ?? 98}
          />

          {track && (
            <LyricsDrawer
              open={lyricsOpen}
              onClose={() => setLyricsOpen(false)}
              track={track}
              currentMs={currentMs}
              onSeek={handleSeek}
              onSelectTrack={(t) => applyTrack(t, 0, true)}
              onImportCustomLyrics={handleImportCustomLyrics}
            />
          )}

          <PlaybackDock
            track={track}
            currentMs={currentMs}
            isPlaying={isPlaying}
            activeMode={settings.mode}
            activeLayout={settings.layout}
            bpm={bpmDisplay}
            isLiveMode={route === 'live'}
            bridgeConnected={livePresence.bridgeConnected}
            onTogglePlay={handleTogglePlay}
            onSeek={handleSeek}
            onPrevTrack={() => handleCycleDemo(-1)}
            onNextTrack={() => handleCycleDemo(1)}
            onJumpPeak={handleJumpPeak}
            onSelectMode={handleSelectMode}
            onSelectLayout={(layout) => setSettings((prev) => ({ ...prev, layout }))}
            onOpenLyrics={() => {
              if (!track) return;
              setLyricsOpen(true);
              setEffectsOpen(false);
            }}
          />
        </>
      )}
    </div>
  );
}
