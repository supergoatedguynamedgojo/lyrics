import { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { X, Sparkles } from 'lucide-react';
import type { SongTrack } from '../types/lyrics';
import { formatTimeMs } from '../utils/lyricsParser';
import { DEMO_TRACKS } from '../utils/demoTracks';

interface LyricsDrawerProps {
  open: boolean;
  onClose: () => void;
  track: SongTrack;
  currentMs: number;
  onSeek: (ms: number) => void;
  onSelectTrack: (track: SongTrack) => void;
  onImportCustomLyrics: (title: string, artist: string, raw: string) => void;
}

export function LyricsContent({
  track,
  currentMs,
  onSeek,
  onSelectTrack,
  onImportCustomLyrics,
}: Omit<LyricsDrawerProps, 'open' | 'onClose' | 'track'> & { track: SongTrack | null }) {
  const [tab, setTab] = useState<'timeline' | 'showcase' | 'paste'>(track ? 'timeline' : 'paste');
  const [customTitle, setCustomTitle] = useState('');
  const [customArtist, setCustomArtist] = useState('');
  const [customRaw, setCustomRaw] = useState('');
  const [formErr, setFormErr] = useState<string | null>(null);

  useEffect(() => {
    if (track && tab === 'timeline') return;
    if (!track && tab === 'timeline') setTab('paste');
  }, [tab, track]);

  const handlePasteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customRaw.trim()) {
      setFormErr('Paste LRC, Enhanced LRC, YRC, Lyricsfile YAML, or plain lyrics.');
      return;
    }
    setFormErr(null);
    onImportCustomLyrics(
      customTitle.trim() || 'Custom Track',
      customArtist.trim() || 'Local Import',
      customRaw
    );
    setTab('timeline');
  };

  return (
    <div className="space-y-4">
      {track && (
        <div className="text-xs text-slate-400">
          <span className="text-slate-200 font-medium">{track.title}</span>
          {' · '}
          {track.syncTier === 'syllable'
            ? 'Syllable Sync'
            : track.syncTier === 'word'
              ? 'Word Sync'
              : track.syncTier === 'line'
                ? 'Line Sync'
                : 'Estimated Pacing'}
          {' · '}
          {track.source}
        </div>
      )}

      {/* Tabs */}
      <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-white/6">
        {(
          [
            { id: 'timeline', label: 'Timeline' },
            { id: 'showcase', label: 'Showcase' },
            { id: 'paste', label: 'Paste' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              tab === item.id ? 'bg-white/18 text-white' : 'text-neutral-400 hover:text-white'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'timeline' && (
        track ? (
          <div className="space-y-5">
            {track.highlights.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-xs font-medium text-neutral-300">Best Song Parts</h3>
                <div className="space-y-1.5">
                  {track.highlights.map((hl) => (
                    <button
                      key={hl.id}
                      type="button"
                      onClick={() => onSeek(hl.startMs)}
                      className="w-full text-left px-3 py-2.5 rounded-xl bg-white/[0.04] hover:bg-white/10 border border-white/8 transition-colors"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-amber-200 flex items-center gap-1.5 truncate">
                          <Sparkles size={12} aria-hidden="true" />
                          {hl.label}
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-neutral-400 shrink-0">
                          {formatTimeMs(hl.startMs)}
                        </span>
                      </div>
                      <p className="text-[11px] text-neutral-400 mt-1 line-clamp-1">{hl.reason}</p>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-1">
              <h3 className="text-xs font-medium text-neutral-300 mb-2">All Lines</h3>
              {track.lines.map((line) => {
                const isActive = currentMs >= line.startMs && currentMs <= line.endMs;
                return (
                  <button
                    key={line.index}
                    type="button"
                    onClick={() => onSeek(line.startMs)}
                    className={`w-full flex items-baseline gap-3 px-2.5 py-1.5 rounded-lg text-left transition-colors ${
                      isActive
                        ? 'bg-white/12 text-white'
                        : line.isPeak
                          ? 'text-amber-100/85 hover:bg-white/8'
                          : 'text-neutral-400 hover:text-neutral-200 hover:bg-white/6'
                    }`}
                  >
                    <span className="text-[11px] font-mono tabular-nums text-neutral-500 shrink-0 w-9">
                      {formatTimeMs(line.startMs)}
                    </span>
                    <span className="text-sm leading-snug">{line.text}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-400 py-6 text-center leading-relaxed">
            No live track received yet. Play a song via your bridge, pick a showcase track, or paste lyrics.
          </p>
        )
      )}

      {tab === 'showcase' && (
        <div className="space-y-2 pt-1">
          <p className="text-xs text-neutral-400 mb-3 leading-relaxed">
            Load a syllable-synced sample locally to preview Lens, Poster, Aura, or Stars wipes anytime.
          </p>
          {DEMO_TRACKS.map((d) => {
            const active = track?.id === d.id;
            return (
              <button
                key={d.id}
                type="button"
                onClick={() => onSelectTrack(d)}
                className={`w-full text-left p-3.5 rounded-xl border transition-colors ${
                  active
                    ? 'bg-white/14 border-white/25 text-white'
                    : 'bg-white/[0.03] border-white/8 text-neutral-300 hover:bg-white/8'
                }`}
              >
                <div className="text-sm font-semibold">{d.title}</div>
                <div className="text-xs text-neutral-400 mt-0.5">
                  {d.artist} · {d.mood.moodName} · {d.mood.bpm} BPM
                </div>
              </button>
            );
          })}
        </div>
      )}

      {tab === 'paste' && (
        <form onSubmit={handlePasteSubmit} className="space-y-3 pt-1">
          <p className="text-xs text-neutral-400 leading-relaxed">
            Supports NetEase YRC, LRCLIB Lyricsfile YAML, Enhanced LRC (&lt;mm:ss.xx&gt;), standard LRC, or plain text.
          </p>
          <input
            type="text"
            value={customTitle}
            onChange={(e) => setCustomTitle(e.target.value)}
            placeholder="Song title"
            aria-label="Custom song title"
            className="w-full rounded-lg bg-white/6 border border-white/12 px-3 py-2 text-sm text-white placeholder:text-neutral-500"
          />
          <input
            type="text"
            value={customArtist}
            onChange={(e) => setCustomArtist(e.target.value)}
            placeholder="Artist name"
            aria-label="Custom artist name"
            className="w-full rounded-lg bg-white/6 border border-white/12 px-3 py-2 text-sm text-white placeholder:text-neutral-500"
          />
          <textarea
            value={customRaw}
            onChange={(e) => setCustomRaw(e.target.value)}
            placeholder="[00:01.00]<00:01.00>Light <00:01.50>the <00:01.90>sky..."
            aria-label="Paste lyrics"
            rows={8}
            className="w-full rounded-lg bg-white/6 border border-white/12 px-3 py-2 text-xs font-mono text-white placeholder:text-neutral-500 resize-none lf-scroll"
          />
          {formErr && <p className="text-xs text-rose-300">{formErr}</p>}
          <button
            type="submit"
            className="w-full py-2.5 rounded-xl bg-amber-300 hover:bg-amber-200 text-neutral-950 text-xs font-semibold transition-colors"
          >
            Load onto Live Wallpaper
          </button>
        </form>
      )}
    </div>
  );
}

export function LyricsDrawer(props: LyricsDrawerProps) {
  const { open, onClose, track } = props;
  const panelRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open || !panelRef.current) return;
    const ctx = gsap.context(() => {
      gsap.fromTo(
        panelRef.current,
        { x: -42, opacity: 0, scale: 0.98 },
        { x: 0, opacity: 1, scale: 1, duration: 0.42, ease: 'expo.out' }
      );
    }, panelRef);
    return () => ctx.revert();
  }, [open]);

  if (!open) return null;

  return (
    <aside
      ref={panelRef}
      aria-label="Synced lyrics and best moments"
      className="fixed top-16 left-4 bottom-24 w-[min(368px,calc(100vw-2rem))] z-40 rounded-2xl bg-[#040916]/88 backdrop-blur-2xl border border-white/12 shadow-[0_24px_80px_rgba(0,0,0,0.72)] flex flex-col overflow-hidden"
    >
      <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-[#F4F2ED] truncate">Lyrics &amp; Highlights</h2>
          <p className="text-xs text-neutral-400 truncate mt-0.5">{track.source}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close lyrics panel"
          className="p-2 rounded-lg text-neutral-400 hover:text-white hover:bg-white/10 transition-colors"
        >
          <X size={16} />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto lf-scroll px-5 py-4">
        <LyricsContent {...props} />
      </div>
    </aside>
  );
}
