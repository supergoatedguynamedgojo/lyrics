import { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { X } from 'lucide-react';
import type { SongTrack, TextDirection } from '../types/lyrics';
import { formatTimeMs } from '../utils/lyricsParser';
import { DEMO_TRACKS } from '../utils/demoTracks';
import { detectTextDirection } from '../utils/rtlAndScript';

interface LyricsDrawerProps {
  open: boolean;
  onClose: () => void;
  track: SongTrack;
  currentMs: number;
  textDirection?: TextDirection;
  onSeek: (ms: number) => void;
  onSelectTrack: (track: SongTrack) => void;
  onImportCustomLyrics: (title: string, artist: string, raw: string) => void;
}

export function LyricsContent({
  track,
  currentMs,
  textDirection = 'auto',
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
      setFormErr('Paste LRC, Enhanced LRC, YRC, YAML, or plain lyrics.');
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
    <div className="space-y-5">
      {track && (
        <div className="text-xs text-zinc-500 truncate">
          <span className="text-zinc-200 font-medium">{track.title}</span>
          {' · '}
          {track.syncTier === 'syllable'
            ? 'Syllable'
            : track.syncTier === 'word'
              ? 'Word'
              : track.syncTier === 'line'
                ? 'Line'
                : 'Estimated'}
          {' · '}
          {track.source}
        </div>
      )}

      {/* Flat Underline Sub-tabs */}
      <div className="flex items-center gap-5 border-b border-white/[0.08]">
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
            className={`pb-2 -mb-px text-xs font-medium border-b transition-colors whitespace-nowrap ${
              tab === item.id
                ? 'border-white text-white'
                : 'border-transparent text-zinc-500 hover:text-zinc-300'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'timeline' && (
        track ? (
          <div className="space-y-6">
            {track.highlights.length > 0 && (
              <div className="space-y-1.5">
                <h3 className="text-[11px] font-medium uppercase tracking-[0.06em] text-zinc-500 mb-2">
                  Highlights
                </h3>
                <div className="divide-y divide-white/[0.06]">
                  {track.highlights.map((hl) => (
                    <button
                      key={hl.id}
                      type="button"
                      onClick={() => onSeek(hl.startMs)}
                      className="w-full text-left py-2.5 hover:bg-white/[0.03] transition-colors rounded-sm px-1 -mx-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-zinc-100 truncate">
                          {hl.label}
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-zinc-500 shrink-0">
                          {formatTimeMs(hl.startMs)}
                        </span>
                      </div>
                      <p className="text-[11px] text-zinc-500 mt-0.5 line-clamp-1">{hl.reason}</p>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <h3 className="text-[11px] font-medium uppercase tracking-[0.06em] text-zinc-500 mb-2">
                Lines
              </h3>
              <div className="space-y-0.5">
                {track.lines.map((line) => {
                  const isActive = currentMs >= line.startMs && currentMs <= line.endMs;
                  const dir = detectTextDirection(line.text, textDirection);
                  return (
                    <button
                      key={line.index}
                      type="button"
                      onClick={() => onSeek(line.startMs)}
                      className={`w-full flex items-baseline gap-3 px-2 py-1.5 rounded-md text-left transition-colors ${
                        isActive
                          ? 'bg-white/[0.08] text-white'
                          : line.isPeak
                            ? 'text-zinc-200 hover:bg-white/[0.04]'
                            : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.03]'
                      }`}
                    >
                      <span className="text-[11px] font-mono tabular-nums text-zinc-600 shrink-0 w-9">
                        {formatTimeMs(line.startMs)}
                      </span>
                      <span className="flex-1 min-w-0">
                        <span
                          dir={dir}
                          className={`block text-[13px] leading-snug ${dir === 'rtl' ? 'text-right' : 'text-left'}`}
                        >
                          {line.text}
                        </span>
                        {line.romanized && line.romanized.trim() !== line.text.trim() && (
                          <span className="block text-[11px] text-zinc-500 leading-snug mt-0.5">
                            {line.romanized}
                          </span>
                        )}
                        {line.translation && (
                          <span
                            dir={detectTextDirection(line.translation, textDirection)}
                            className="block text-[11px] text-zinc-400/90 leading-snug mt-0.5"
                          >
                            {line.translation}
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          <p className="text-xs text-zinc-500 py-8 text-center">
            No live track loaded.
          </p>
        )
      )}

      {tab === 'showcase' && (
        <div className="divide-y divide-white/[0.07]">
          {DEMO_TRACKS.map((d) => {
            const active = track?.id === d.id;
            return (
              <button
                key={d.id}
                type="button"
                onClick={() => onSelectTrack(d)}
                className={`w-full text-left py-3 px-2 -mx-2 rounded-md transition-colors flex items-center justify-between gap-3 ${
                  active ? 'bg-white/[0.07] text-white' : 'text-zinc-300 hover:bg-white/[0.04]'
                }`}
              >
                <div className="min-w-0">
                  <div className="text-[13px] font-medium truncate">{d.title}</div>
                  <div className="text-[11px] text-zinc-500 mt-0.5 truncate">
                    {d.artist} · {d.mood.moodName}
                  </div>
                </div>
                <span className="text-[11px] font-mono tabular-nums text-zinc-600 shrink-0">
                  {d.mood.bpm} bpm
                </span>
              </button>
            );
          })}
        </div>
      )}

      {tab === 'paste' && (
        <form onSubmit={handlePasteSubmit} className="space-y-3">
          <p className="text-[11px] text-zinc-500 leading-relaxed">
            Accepts YRC, Lyricsfile YAML, Enhanced LRC, LRC, or plain text (LTR &amp; RTL).
          </p>
          <input
            type="text"
            value={customTitle}
            onChange={(e) => setCustomTitle(e.target.value)}
            placeholder="Title"
            aria-label="Custom song title"
            className="w-full rounded-md bg-white/[0.04] border border-white/[0.1] focus:border-white/30 focus:outline-none px-3 py-2 text-xs text-white placeholder:text-zinc-600"
          />
          <input
            type="text"
            value={customArtist}
            onChange={(e) => setCustomArtist(e.target.value)}
            placeholder="Artist"
            aria-label="Custom artist name"
            className="w-full rounded-md bg-white/[0.04] border border-white/[0.1] focus:border-white/30 focus:outline-none px-3 py-2 text-xs text-white placeholder:text-zinc-600"
          />
          <textarea
            value={customRaw}
            onChange={(e) => setCustomRaw(e.target.value)}
            dir="auto"
            placeholder="[00:01.00]Lyrics..."
            aria-label="Paste lyrics"
            rows={8}
            className="w-full rounded-md bg-white/[0.04] border border-white/[0.1] focus:border-white/30 focus:outline-none px-3 py-2 text-xs font-mono text-white placeholder:text-zinc-600 resize-none lf-scroll"
          />
          {formErr && <p className="text-[11px] text-rose-400">{formErr}</p>}
          <button
            type="submit"
            className="w-full py-2 rounded-md bg-white hover:bg-zinc-200 text-zinc-950 text-xs font-medium transition-colors"
          >
            Load lyrics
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
        { x: -24, opacity: 0 },
        { x: 0, opacity: 1, duration: 0.28, ease: 'power3.out' }
      );
    }, panelRef);
    return () => ctx.revert();
  }, [open]);

  if (!open) return null;

  return (
    <aside
      ref={panelRef}
      aria-label="Synced lyrics and best moments"
      className="fixed top-14 left-4 bottom-20 w-[min(352px,calc(100vw-2rem))] z-40 rounded-xl bg-black/82 backdrop-blur-2xl border border-white/[0.09] shadow-[0_24px_64px_rgba(0,0,0,0.68)] flex flex-col overflow-hidden"
    >
      <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/[0.08]">
        <div className="min-w-0">
          <h2 className="text-[13px] font-medium text-white truncate">Lyrics</h2>
          <p className="text-[11px] text-zinc-500 truncate mt-0.5">{track.source}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close lyrics panel"
          className="p-1.5 -mr-1.5 rounded-md text-zinc-500 hover:text-white hover:bg-white/[0.06] transition-colors"
        >
          <X size={15} />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto lf-scroll px-5 py-5">
        <LyricsContent {...props} />
      </div>
    </aside>
  );
}
