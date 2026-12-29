import { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { Copy, Check, Download, Send, Radio, X, Loader2 } from 'lucide-react';
import type { LiveBridgePayload, SongTrack, VisualMode } from '../types/lyrics';
import { VISUAL_MODES } from '../utils/moods';

interface LiveBridgePageProps {
  onTrackReceived: (track: SongTrack, positionMs: number, isPlaying: boolean, sourceLabel: string) => void;
  currentTrack: SongTrack;
  activeMode: VisualMode;
  onSelectMode: (mode: VisualMode) => void;
  panelOpen: boolean;
  onTogglePanel: (open: boolean) => void;
  wallpaperMode: boolean;
}

export function LiveBridgePage({
  onTrackReceived,
  currentTrack,
  activeMode,
  onSelectMode,
  panelOpen,
  onTogglePanel,
  wallpaperMode,
}: LiveBridgePageProps) {
  const [connState, setConnState] = useState<'connecting' | 'connected' | 'reconnecting'>('connecting');
  const [lastPayload, setLastPayload] = useState<LiveBridgePayload | null>(null);
  const [pushTitle, setPushTitle] = useState('');
  const [pushArtist, setPushArtist] = useState('');
  const [pushing, setPushing] = useState(false);
  const [pushMsg, setPushMsg] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const panelRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!panelOpen || !panelRef.current) return;
    const ctx = gsap.context(() => {
      gsap.fromTo(
        panelRef.current,
        { x: -24, opacity: 0 },
        { x: 0, opacity: 1, duration: 0.42, ease: 'expo.out' }
      );
    });
    return () => ctx.revert();
  }, [panelOpen]);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const crossCompileCmd = `rustup target add x86_64-pc-windows-gnu && cargo build --release --target x86_64-pc-windows-gnu`;
  const runCommand = `lyricframe-bridge.exe --url ${origin}`;
  const cliPushCmd = `lyricframe-bridge.exe --url ${origin} --track "Starlight Meridian" --artist "Kaelen North"`;

  useEffect(() => {
    const es = new EventSource('/api/live/stream');
    es.onopen = () => setConnState('connected');
    es.onerror = () => setConnState('reconnecting');
    es.addEventListener('track', (evt) => {
      try {
        const data = JSON.parse((evt as MessageEvent).data) as LiveBridgePayload;
        setLastPayload(data);
        if (data.track) {
          onTrackReceived(
            data.track,
            data.positionMs ?? 0,
            data.isPlaying ?? true,
            data.source || 'Live Bridge'
          );
        }
      } catch {
        // ignore malformed event
      }
    });
    return () => es.close();
  }, [onTrackReceived]);

  const handleManualPush = async (e: React.FormEvent) => {
    e.preventDefault();
    const t = pushTitle.trim();
    if (!t) {
      setPushMsg('Enter a song title to push.');
      return;
    }
    setPushing(true);
    setPushMsg(null);
    try {
      const res = await fetch('/api/live/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: t,
          artist: pushArtist.trim(),
          positionMs: 0,
          isPlaying: true,
          source: 'Manual /live Push',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPushMsg(data?.error || 'Push failed.');
        return;
      }
      if (data?.state?.error) {
        setPushMsg(data.state.error);
      } else {
        setPushMsg(`Now displaying "${data?.state?.title ?? t}".`);
        setPushTitle('');
        setPushArtist('');
      }
    } catch {
      setPushMsg('Could not reach /api/live/update.');
    } finally {
      setPushing(false);
    }
  };

  const handleCopyCommand = async () => {
    try {
      await navigator.clipboard.writeText(runCommand);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  if (wallpaperMode) return null;

  return (
    <>
      {/* Subtle Live Receiver Pill-Free Status & Setup Toggle */}
      <div className="lf-boot fixed top-16 left-5 md:left-7 z-30 flex items-center gap-4">
        <div className="flex items-center gap-2 text-xs text-slate-200 bg-[#040916]/65 backdrop-blur-md px-3 py-1.5 rounded-lg border border-white/10">
          <Radio
            size={13}
            className={
              connState === 'connected' ? 'text-emerald-400' : 'text-sky-300'
            }
            aria-hidden="true"
          />
          <span>
            {connState === 'connected'
              ? 'Bridge connected'
              : connState === 'reconnecting'
                ? 'Reconnecting stream'
                : 'Connecting stream'}
          </span>
          <span aria-hidden="true" className="text-slate-500">·</span>
          <span className="text-slate-300/80 truncate max-w-[180px]">
            {lastPayload?.source || 'Ready'}
          </span>
        </div>

        <button
          type="button"
          onClick={() => onTogglePanel(!panelOpen)}
          className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#040916]/60 hover:bg-white/15 text-white backdrop-blur-md border border-white/14 transition-colors whitespace-nowrap"
        >
          {panelOpen ? 'Hide Setup' : 'Bridge Setup'}
        </button>
      </div>

      {/* Collapsible Setup & Quick-Push Drawer */}
      {panelOpen && (
        <aside
          ref={panelRef}
          aria-label="Live bridge setup and sender"
          className="fixed top-28 left-5 md:left-7 bottom-24 w-[min(410px,calc(100vw-2.5rem))] z-40 rounded-2xl bg-[#040916]/90 backdrop-blur-2xl border border-white/12 shadow-[0_24px_80px_rgba(0,0,0,0.72)] flex flex-col overflow-hidden"
        >
          <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
            <div>
              <h2 className="text-sm font-semibold text-white">Rust Standalone CLI Bridge</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Cross-compiles to Windows .exe · reads SMTC, Spotify, Apple Music &amp; playerctl
              </p>
            </div>
            <button
              type="button"
              onClick={() => onTogglePanel(false)}
              aria-label="Close bridge setup"
              className="p-2 rounded-lg text-neutral-400 hover:text-white hover:bg-white/10 transition-colors"
            >
              <X size={16} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto lf-scroll px-5 py-4 space-y-5">
            {/* Test / Push Now Playing */}
            <section className="space-y-2.5">
              <h3 className="text-xs font-medium text-neutral-200">Send a Track Right Now</h3>
              <form onSubmit={handleManualPush} className="space-y-2">
                <input
                  type="text"
                  value={pushTitle}
                  onChange={(e) => setPushTitle(e.target.value)}
                  placeholder="Song title (e.g. Blinding Lights)"
                  aria-label="Now playing song title"
                  className="w-full rounded-lg bg-white/6 border border-white/12 px-3 py-2 text-sm text-white placeholder:text-neutral-500"
                />
                <input
                  type="text"
                  value={pushArtist}
                  onChange={(e) => setPushArtist(e.target.value)}
                  placeholder="Artist (optional)"
                  aria-label="Now playing artist"
                  className="w-full rounded-lg bg-white/6 border border-white/12 px-3 py-2 text-sm text-white placeholder:text-neutral-500"
                />
                <button
                  type="submit"
                  disabled={pushing}
                  className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-white hover:bg-slate-100 text-[#040916] text-xs font-semibold transition-colors disabled:opacity-50"
                >
                  {pushing ? <Loader2 size={14} className="animate-spin" /> : <Send size={13} />}
                  <span>{pushing ? 'Fetching lyrics...' : 'Push to /live Display'}</span>
                </button>
              </form>
              {pushMsg && (
                <p className="text-xs leading-relaxed text-slate-200">{pushMsg}</p>
              )}
              {lastPayload?.error && (
                <p className="text-xs text-rose-300 leading-relaxed">{lastPayload.error}</p>
              )}
            </section>

            {/* Standalone Rust CLI Bundle Download */}
            <section className="space-y-3 border-t border-white/8 pt-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-medium text-slate-200">Standalone Rust CLI</h3>
                <a
                  href="/api/live/rust-bridge"
                  download="lyricframe-bridge-rust.zip"
                  style={{ color: 'var(--lf-accent)' }}
                  className="flex items-center gap-1.5 text-xs font-medium hover:opacity-85 transition-opacity whitespace-nowrap"
                >
                  <Download size={13} />
                  <span>Download .zip</span>
                </a>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Zero-dependency Rust binary using pure-Rust TLS. Includes Windows cross-compilation scripts (build-windows.sh, build-windows.ps1), Cargo config, and GitHub Actions workflow.
              </p>

              <div className="space-y-1.5">
                <div className="text-[11px] text-slate-300">Cross-compile for Windows (.exe):</div>
                <pre className="rounded-xl bg-black/50 border border-white/10 p-2.5 overflow-x-auto font-mono text-[10.5px] text-slate-300">
                  {crossCompileCmd}
                </pre>
              </div>

              <div className="rounded-xl bg-black/55 border border-white/10 p-3 font-mono text-[11px] text-neutral-200 flex items-center justify-between gap-2">
                <code className="truncate">{runCommand}</code>
                <button
                  type="button"
                  onClick={() => void handleCopyCommand()}
                  aria-label="Copy command"
                  className="p-1.5 rounded-lg text-neutral-400 hover:text-white hover:bg-white/10 shrink-0"
                >
                  {copiedCmd ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
                </button>
              </div>

              <div className="text-[11px] text-neutral-400 space-y-1.5 leading-relaxed">
                <div>Or push a single song directly from Windows PowerShell / CMD:</div>
                <pre className="rounded-xl bg-black/45 border border-white/8 p-2.5 overflow-x-auto font-mono text-[10.5px] text-neutral-300">
                  {cliPushCmd}
                </pre>
                <div>
                  Endpoint: <span className="font-mono text-neutral-200">POST {origin}/api/live/update</span>
                </div>
              </div>
            </section>

            {/* Quick Mode Picker */}
            <section className="space-y-2 border-t border-white/8 pt-4">
              <h3 className="text-xs font-medium text-neutral-200">Live Atmosphere</h3>
              <div className="flex flex-wrap gap-1.5">
                {VISUAL_MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => onSelectMode(m.id)}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                      activeMode === m.id
                        ? 'bg-white text-neutral-950'
                        : 'bg-white/6 text-neutral-300 hover:bg-white/12'
                    }`}
                  >
                    {m.shortLabel}
                  </button>
                ))}
              </div>
            </section>

            {/* Current Track Summary */}
            <section className="border-t border-white/8 pt-3 text-xs text-neutral-400">
              <div className="text-neutral-200 font-medium">{currentTrack.title}</div>
              <div className="mt-0.5">
                {currentTrack.artist} · {currentTrack.source} · {currentTrack.syncTier} sync
              </div>
            </section>
          </div>
        </aside>
      )}
    </>
  );
}
