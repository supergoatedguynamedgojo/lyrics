import { Play, Pause, SkipBack, SkipForward, Square, Columns2, Sparkles, Focus, Music } from 'lucide-react';
import type { LyricLayout, SongTrack, VisualMode } from '../types/lyrics';
import { formatTimeMs } from '../utils/lyricsParser';

interface PlaybackDockProps {
  track: SongTrack;
  currentMs: number;
  isPlaying: boolean;
  activeMode: VisualMode;
  activeLayout: LyricLayout;
  bpm: number;
  onTogglePlay: () => void;
  onSeek: (ms: number) => void;
  onPrevTrack: () => void;
  onNextTrack: () => void;
  onJumpPeak: () => void;
  onSelectMode: (mode: VisualMode) => void;
  onSelectLayout: (layout: LyricLayout) => void;
  onOpenLyrics: () => void;
}

const LAYOUT_OPTIONS: { id: LyricLayout; label: string; desc: string; icon: React.ReactNode }[] = [
  { id: 'square', label: 'Poster', desc: 'Multi-line word square', icon: <Square size={12} /> },
  { id: 'aura', label: 'Aura', desc: 'Cover & scrolling lyrics', icon: <Columns2 size={12} /> },
  { id: 'stars', label: 'Stars', desc: 'Words as constellations', icon: <Sparkles size={12} /> },
  { id: 'lens', label: 'Lens', desc: 'Focus blur & highlight box', icon: <Focus size={12} /> },
];

export function PlaybackDock({
  track,
  currentMs,
  isPlaying,
  activeLayout,
  bpm,
  onTogglePlay,
  onSeek,
  onPrevTrack,
  onNextTrack,
  onJumpPeak,
  onSelectLayout,
  onOpenLyrics,
}: PlaybackDockProps) {
  const safeDur = Math.max(1000, track.durationMs);
  const progressPct = Math.min(100, Math.max(0, (currentMs / safeDur) * 100));

  const syncText =
    track.syncTier === 'syllable'
      ? 'Syllable Sync'
      : track.syncTier === 'word'
        ? 'Word Sync'
        : track.syncTier === 'line'
          ? 'Time Sync'
          : 'Timed Estimate';

  const handleScrub = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const pct = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
    onSeek(pct * safeDur);
  };

  return (
    <footer className="lf-boot fixed bottom-0 left-0 right-0 z-30 px-4 md:px-6 pb-3 pt-2 bg-gradient-to-t from-[#02040A]/90 via-[#040916]/50 to-transparent">
      <div className="max-w-7xl mx-auto rounded-2xl bg-[#040916]/76 backdrop-blur-2xl border border-white/10 px-4 py-2.5 shadow-[0_20px_60px_rgba(0,0,0,0.65)]">
        {/* Peak-aware timeline scrubber */}
        <div className="flex items-center gap-3 mb-2">
          <span className="text-[11px] font-mono tabular-nums text-slate-400 w-9 shrink-0">
            {formatTimeMs(currentMs)}
          </span>
          <div
            role="slider"
            tabIndex={0}
            aria-label="Song playback position"
            aria-valuemin={0}
            aria-valuemax={Math.round(safeDur / 1000)}
            aria-valuenow={Math.round(currentMs / 1000)}
            onClick={handleScrub}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') onSeek(Math.min(safeDur, currentMs + 4000));
              if (e.key === 'ArrowLeft') onSeek(Math.max(0, currentMs - 4000));
            }}
            className="relative flex-1 h-4 flex items-center cursor-pointer group"
          >
            <div className="relative w-full h-[3px] rounded-full bg-white/14 overflow-visible">
              {/* Highlighted best-song-part markers */}
              {track.highlights.map((hl) => {
                const left = (hl.startMs / safeDur) * 100;
                const width = Math.max(2, ((hl.endMs - hl.startMs) / safeDur) * 100);
                return (
                  <div
                    key={hl.id}
                    title={`${hl.label} · ${formatTimeMs(hl.startMs)}`}
                    style={{
                      left: `${left}%`,
                      width: `${width}%`,
                      backgroundColor: 'var(--lf-accent)',
                      opacity: 0.65,
                    }}
                    className="absolute top-0 bottom-0 rounded-full"
                  />
                );
              })}

              {/* Elapsed fill */}
              <div
                style={{ width: `${progressPct}%` }}
                className="absolute top-0 bottom-0 left-0 bg-white rounded-full"
              />
              {/* Playhead */}
              <div
                style={{ left: `${progressPct}%` }}
                className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-white shadow transition-transform group-hover:scale-125"
              />
            </div>
          </div>
          <span className="text-[11px] font-mono tabular-nums text-slate-400 w-9 text-right shrink-0">
            {formatTimeMs(safeDur)}
          </span>
        </div>

        {/* Main Dock Row */}
        <div className="flex items-center justify-between gap-4">
          {/* Left: Track identity + clean unboxed metadata */}
          <button
            type="button"
            onClick={onOpenLyrics}
            className="flex items-center gap-3 min-w-0 max-w-[260px] md:max-w-[320px] text-left group"
          >
            <div className="w-9 h-9 rounded-lg overflow-hidden shrink-0 bg-white/8 border border-white/12 flex items-center justify-center">
              {track.artworkUrl ? (
                <img
                  src={track.artworkUrl}
                  alt={track.title}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              ) : (
                <Music size={15} className="text-slate-300" aria-hidden="true" />
              )}
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold text-white truncate transition-colors">
                {track.title}
              </div>
              <div className="text-[11px] text-slate-400 truncate flex items-center gap-1.5">
                <span className="truncate">{track.artist}</span>
                <span aria-hidden="true">·</span>
                <span className="shrink-0" style={{ color: 'var(--lf-accent)' }}>{syncText}</span>
                <span aria-hidden="true" className="hidden lg:inline">·</span>
                <span className="hidden lg:inline font-mono tabular-nums shrink-0">{bpm} BPM</span>
              </div>
            </div>
          </button>

          {/* Center: Transport */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onPrevTrack}
              aria-label="Previous showcase track"
              className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors"
            >
              <SkipBack size={15} />
            </button>
            <button
              type="button"
              onClick={onTogglePlay}
              aria-label={isPlaying ? 'Pause lyrics' : 'Play lyrics'}
              className="w-9 h-9 rounded-full bg-white text-[#040814] hover:scale-105 active:scale-95 flex items-center justify-center transition-transform"
            >
              {isPlaying ? <Pause size={16} /> : <Play size={16} className="ml-0.5" />}
            </button>
            <button
              type="button"
              onClick={onNextTrack}
              aria-label="Next showcase track"
              className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors"
            >
              <SkipForward size={15} />
            </button>
            {track.highlights.length > 0 && (
              <button
                type="button"
                onClick={onJumpPeak}
                title={`Jump to ${track.highlights[0].label}`}
                className="hidden sm:flex items-center gap-1.5 ml-1 px-2.5 py-1.5 rounded-lg text-xs font-medium hover:bg-white/10 transition-colors whitespace-nowrap shrink-0"
                style={{ color: 'var(--lf-accent)' }}
              >
                <Sparkles size={12} aria-hidden="true" />
                <span>Peak</span>
              </button>
            )}
          </div>

          {/* Right: 4 Signature Layout Modes (matching Poster, Aura, Stars, Lens) */}
          <div
            role="group"
            aria-label="Lyric display layout"
            className="hidden md:flex items-center gap-0.5 p-1 rounded-xl bg-white/[0.06] border border-white/[0.06]"
          >
            {LAYOUT_OPTIONS.map((opt) => {
              const active = activeLayout === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onSelectLayout(opt.id)}
                  title={opt.desc}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all duration-200 whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-white text-[#040814] shadow-sm'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <span style={{ color: active ? '#040814' : 'var(--lf-accent)' }}>
                    {opt.icon}
                  </span>
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </footer>
  );
}
