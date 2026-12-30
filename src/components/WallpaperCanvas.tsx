import { useEffect, useRef } from 'react';
import type { SongTrack, VisualSettings } from '../types/lyrics';
import {
  deriveThemeFromTitle,
  extractCoverThemeFromImage,
  type CoverTheme,
} from '../utils/coverPalette';
import { BeatEngine } from '../audio/beatEngine';
import { LyricWallpaperEngine } from '../canvas/LyricWallpaperEngine';

interface WallpaperCanvasProps {
  track: SongTrack | null;
  settings: VisualSettings;
  isPlaying: boolean;
  timeRef: React.MutableRefObject<number>;
  beatEngine: BeatEngine;
  onBeatTick?: (ms: number) => void;
  onCoverThemeChange?: (theme: CoverTheme) => void;
  hidePlayer?: boolean;
  className?: string;
}

export function WallpaperCanvas({
  track,
  settings,
  isPlaying,
  timeRef,
  beatEngine,
  onBeatTick,
  onCoverThemeChange,
  hidePlayer = false,
  className = '',
}: WallpaperCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<LyricWallpaperEngine | null>(null);

  const trackRef = useRef<SongTrack | null>(track);
  const settingsRef = useRef(settings);
  const playingRef = useRef(isPlaying);
  const onTickRef = useRef(onBeatTick);
  const onThemeRef = useRef(onCoverThemeChange);
  const hidePlayerRef = useRef(hidePlayer);
  const coverImageRef = useRef<HTMLImageElement | null>(null);
  const coverThemeRef = useRef<CoverTheme | null>(null);

  useEffect(() => {
    trackRef.current = track;
  }, [track]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    playingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    onTickRef.current = onBeatTick;
  }, [onBeatTick]);

  useEffect(() => {
    onThemeRef.current = onCoverThemeChange;
  }, [onCoverThemeChange]);

  useEffect(() => {
    hidePlayerRef.current = hidePlayer;
  }, [hidePlayer]);

  // Mount canvas engine once
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const engine = new LyricWallpaperEngine(canvas);
    engineRef.current = engine;

    const ro = new ResizeObserver(() => engine.resize());
    ro.observe(canvas);

    let rafId = 0;
    let lastTs = performance.now();
    let lastUiReport = 0;
    let lastReportedMs = -1;

    const loop = (now: number) => {
      const dtSec = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;

      const curTrack = trackRef.current;
      const curSettings = settingsRef.current;

      if (curTrack && playingRef.current) {
        const nextMs = timeRef.current + dtSec * 1000 * curSettings.playbackRate;
        const primaryPeak = curTrack.highlights[0];
        if (curSettings.autoPeakLoop && primaryPeak) {
          if (nextMs < primaryPeak.startMs - 400 || nextMs > primaryPeak.endMs + 400) {
            timeRef.current = primaryPeak.startMs;
          } else {
            timeRef.current = nextMs;
          }
        } else if (nextMs >= curTrack.durationMs) {
          timeRef.current = 0;
        } else {
          timeRef.current = nextMs;
        }
      }

      engine.renderFrame(
        curTrack,
        timeRef.current,
        Boolean(curTrack) && playingRef.current,
        curSettings,
        beatEngine,
        now / 1000,
        dtSec,
        hidePlayerRef.current
      );

      // Only notify React when time moved meaningfully (keeps idle/wallpaper mode free of React re-renders)
      const uiInterval = hidePlayerRef.current ? 240 : 100;
      if (now - lastUiReport > uiInterval && Math.abs(timeRef.current - lastReportedMs) >= 12) {
        lastUiReport = now;
        lastReportedMs = timeRef.current;
        onTickRef.current?.(timeRef.current);
      }

      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      engineRef.current = null;
    };
  }, [beatEngine, timeRef]);

  // Extract dominant theme color & blurred live backdrop whenever song/artwork/mode changes
  useEffect(() => {
    let cancelled = false;
    const engine = engineRef.current;
    if (!engine) return;

    const fallback = deriveThemeFromTitle(
      track?.title ?? 'Lyricframe',
      track?.artist ?? 'Live Standby',
      settings.mode
    );
    coverImageRef.current = null;
    coverThemeRef.current = fallback;
    engine.setCoverVisuals(null, fallback, settingsRef.current.albumBlur);
    onThemeRef.current?.(fallback);

    if (track?.artworkUrl) {
      void extractCoverThemeFromImage(track.artworkUrl).then((res) => {
        if (cancelled || !res || !engineRef.current) return;
        coverImageRef.current = res.image;
        coverThemeRef.current = res.theme;
        engineRef.current.setCoverVisuals(res.image, res.theme, settingsRef.current.albumBlur);
        onThemeRef.current?.(res.theme);
      });
    }

    return () => {
      cancelled = true;
    };
  }, [track?.id, track?.artworkUrl, track?.title, track?.artist, settings.mode]);

  // Rebuild blurred backdrop locally when only the blur slider changes
  useEffect(() => {
    const engine = engineRef.current;
    const theme = coverThemeRef.current;
    if (!engine || !theme) return;
    engine.setCoverVisuals(coverImageRef.current, theme, settings.albumBlur);
  }, [settings.albumBlur]);

  return (
    <canvas
      ref={canvasRef}
      data-testid="wallpaper-canvas"
      onClick={() => engineRef.current?.triggerBurst()}
      className={`block w-full h-full cursor-pointer select-none ${className}`}
      aria-label="Live animated lyric wallpaper canvas"
    />
  );
}
