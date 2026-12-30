import { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { Copy, Check, Download, Send, Radio, X, Loader2 } from 'lucide-react';
import type {
  LiveBridgeCommandAction,
  LiveBridgePayload,
  LiveBridgePresence,
  SongTrack,
  VisualMode,
} from '../types/lyrics';
import { VISUAL_MODES } from '../utils/moods';

interface LiveBridgePageProps {
  onStateReceived: (payload: LiveBridgePayload) => void;
  onPositionSync: (positionMs: number, isPlaying: boolean) => void;
  onPresenceChange: (presence: LiveBridgePresence) => void;
  onRegisterCommandSender: (
    fn: ((action: LiveBridgeCommandAction, positionMs?: number) => void) | null
  ) => void;
  currentTrack: SongTrack | null;
  livePayload: LiveBridgePayload | null;
  activeMode: VisualMode;
  onSelectMode: (mode: VisualMode) => void;
  panelOpen: boolean;
  onTogglePanel: (open: boolean) => void;
  wallpaperMode: boolean;
}

export function LiveBridgePage({
  onStateReceived,
  onPositionSync,
  onPresenceChange,
  onRegisterCommandSender,
  currentTrack,
  livePayload,
  activeMode,
  onSelectMode,
  panelOpen,
  onTogglePanel,
  wallpaperMode,
}: LiveBridgePageProps) {
  const [connState, setConnState] = useState<'connecting' | 'connected' | 'reconnecting'>('connecting');
  const [presence, setPresence] = useState<LiveBridgePresence>({
    bridgeConnected: false,
    bridgeCount: 0,
    viewerCount: 1,
  });
  const [pushTitle, setPushTitle] = useState('');
  const [pushArtist, setPushArtist] = useState('');
  const [pushing, setPushing] = useState(false);
  const [pushMsg, setPushMsg] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const panelRef = useRef<HTMLElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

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
  const runCommand = `.\\lyricframe-bridge.exe`;
  const remoteCommand = `.\\lyricframe-bridge.exe --remote ${origin}`;

  // 2-way realtime WebSocket connection (/ws/live?role=browser) with NTP-style sub-ms clock sync
  useEffect(() => {
    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingInterval: ReturnType<typeof setInterval> | null = null;
    const burstTimers: ReturnType<typeof setTimeout>[] = [];
    let attempt = 0;

    // Sliding window of RTT/offset samples; always trust lowest RTT to reject OS jitter
    const samples: { rtt: number; offset: number; at: number }[] = [];
    let clockOffsetMs = 0;
    let hasClockSync = false;

    const nowHighRes = () => performance.timeOrigin + performance.now();

    const compensatePosition = (
      posMs: number,
      isPlaying: boolean,
      serverTs?: number
    ): number => {
      if (!isPlaying || typeof serverTs !== 'number' || !hasClockSync) {
        return posMs;
      }
      const serverNow = nowHighRes() + clockOffsetMs;
      const transitMs = Math.max(0, Math.min(250, serverNow - serverTs));
      return posMs + transitMs;
    };

    const sendPing = () => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ping', clientTs: nowHighRes() }));
      }
    };

    const sendCommand = (action: LiveBridgeCommandAction, positionMs?: number) => {
      const ws = wsRef.current;
      const msg = {
        type: 'command',
        action,
        ...(typeof positionMs === 'number' ? { positionMs: Math.round(positionMs) } : {}),
      };
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(msg));
        return;
      }
      // Graceful HTTP fallback if WS is mid-reconnect
      void fetch('/api/live/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, positionMs }),
      }).catch(() => {});
    };

    onRegisterCommandSender(sendCommand);

    const connectWs = () => {
      if (closed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws/live?role=browser`;

      try {
        const ws = new WebSocket(url);
        wsRef.current = ws;

        ws.onopen = () => {
          attempt = 0;
          setConnState('connected');
          ws.send(JSON.stringify({ type: 'request_sync' }));

          // Burst 4 rapid clock probes to lock onto minimum-RTT offset immediately
          sendPing();
          for (const delay of [50, 120, 240]) {
            burstTimers.push(setTimeout(sendPing, delay));
          }
          if (pingInterval) clearInterval(pingInterval);
          pingInterval = setInterval(sendPing, 4000);
        };

        ws.onmessage = (evt) => {
          try {
            const recvAt = nowHighRes();
            const data = JSON.parse(String(evt.data)) as {
              type?: string;
              state?: LiveBridgePayload;
              presence?: LiveBridgePresence;
              positionMs?: number;
              isPlaying?: boolean;
              serverTs?: number;
              clientTs?: number;
              bridgeConnected?: boolean;
              bridgeCount?: number;
              viewerCount?: number;
            };

            if (data.type === 'pong') {
              if (typeof data.clientTs === 'number' && typeof data.serverTs === 'number') {
                const rtt = Math.max(0, recvAt - data.clientTs);
                const offset = data.serverTs - (data.clientTs + rtt * 0.5);
                samples.push({ rtt, offset, at: recvAt });
                const cutoff = recvAt - 20_000;
                while (samples.length > 12 || (samples.length > 1 && samples[0].at < cutoff)) {
                  samples.shift();
                }
                let best = samples[0];
                for (let i = 1; i < samples.length; i++) {
                  if (samples[i].rtt < best.rtt) best = samples[i];
                }
                clockOffsetMs = best.offset;
                hasClockSync = true;
              }
              return;
            }

            if (data.type === 'presence') {
              const p: LiveBridgePresence = {
                bridgeConnected: Boolean(data.bridgeConnected),
                bridgeCount: Number(data.bridgeCount) || 0,
                viewerCount: Number(data.viewerCount) || 1,
              };
              setPresence(p);
              onPresenceChange(p);
              return;
            }

            if (data.presence) {
              setPresence(data.presence);
              onPresenceChange(data.presence);
            }

            if ((data.type === 'state' || data.type === 'track') && data.state) {
              const ts = data.state.serverTs ?? data.serverTs;
              const rawPos = data.state.positionMs ?? 0;
              const adjustedPos = compensatePosition(rawPos, Boolean(data.state.isPlaying), ts);
              onStateReceived({ ...data.state, positionMs: adjustedPos });
              return;
            }

            if (data.type === 'position' && typeof data.positionMs === 'number') {
              const adjustedPos = compensatePosition(
                data.positionMs,
                Boolean(data.isPlaying),
                data.serverTs
              );
              onPositionSync(adjustedPos, Boolean(data.isPlaying));
            }
          } catch {
            // ignore malformed frame
          }
        };

        ws.onerror = () => {
          setConnState('reconnecting');
        };

        ws.onclose = () => {
          wsRef.current = null;
          if (pingInterval) {
            clearInterval(pingInterval);
            pingInterval = null;
          }
          if (closed) return;
          setConnState('reconnecting');
          const delay = Math.min(5000, 300 * Math.pow(1.6, attempt));
          attempt += 1;
          reconnectTimer = setTimeout(connectWs, delay);
        };
      } catch {
        setConnState('reconnecting');
        reconnectTimer = setTimeout(connectWs, 1200);
      }
    };

    connectWs();

    return () => {
      closed = true;
      onRegisterCommandSender(null);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingInterval) clearInterval(pingInterval);
      for (const t of burstTimers) clearTimeout(t);
      try {
        wsRef.current?.close();
      } catch {
        // ignore close error
      }
      wsRef.current = null;
    };
  }, [onPositionSync, onPresenceChange, onRegisterCommandSender, onStateReceived]);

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
      setPushMsg(`Queued "${t}". Fetching best synced lyrics...`);
      setPushTitle('');
      setPushArtist('');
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

  const isFetching = livePayload?.status === 'fetching' && Boolean(livePayload.title);
  const fetchError = livePayload?.status === 'error' ? livePayload.error : null;

  return (
    <>
      {/* Subtle 2-way WebSocket Status & Setup Toggle */}
      <div className="lf-boot fixed top-16 left-5 md:left-7 z-30 flex items-center gap-3">
        <div className="flex items-center gap-2 text-xs text-slate-200 bg-[#040916]/65 backdrop-blur-md px-3 py-1.5 rounded-lg border border-white/10">
          <Radio
            size={13}
            className={
              presence.bridgeConnected
                ? 'text-emerald-400'
                : connState === 'connected'
                  ? 'text-sky-300'
                  : 'text-amber-300'
            }
            aria-hidden="true"
          />
          <span>
            {presence.bridgeConnected
              ? `Bridge live (${presence.bridgeCount})`
              : connState === 'connected'
                ? 'Socket ready'
                : 'Reconnecting'}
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

      {/* Minimal Standby View when NO live track has been sent (no sample song!) */}
      {!currentTrack && !panelOpen && (
        <div className="fixed inset-0 z-10 flex flex-col items-center justify-center px-6 text-center pointer-events-none">
          <div className="pointer-events-auto max-w-md space-y-3">
            {isFetching ? (
              <>
                <Loader2
                  size={22}
                  className="mx-auto animate-spin"
                  style={{ color: 'var(--lf-accent)' }}
                />
                <h2 className="text-xl md:text-2xl font-semibold tracking-tight text-white">
                  {livePayload?.title}
                </h2>
                <p className="text-xs text-slate-300/80">
                  {livePayload?.artist ? `${livePayload.artist} · ` : ''}Fetching synced lyrics...
                </p>
              </>
            ) : (
              <>
                <h2 className="text-2xl md:text-3xl font-semibold tracking-tight text-white/92">
                  Waiting for live track
                </h2>
                <p className="text-xs md:text-sm text-slate-300/75 leading-relaxed">
                  {fetchError
                    ? fetchError
                    : presence.bridgeConnected
                      ? 'Your bridge is connected. Start playing a song to light up the lens.'
                      : 'Connect the Rust 2-way bridge or send a track to start.'}
                </p>
                <div className="pt-2 flex items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => onTogglePanel(true)}
                    className="px-4 py-2 rounded-xl bg-white text-[#040916] text-xs font-semibold hover:bg-slate-100 transition-colors"
                  >
                    Open Bridge Setup
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Collapsible Setup & Quick-Push Drawer */}
      {panelOpen && (
        <aside
          ref={panelRef}
          aria-label="Live bridge setup and sender"
          className="fixed top-28 left-5 md:left-7 bottom-24 w-[min(420px,calc(100vw-2.5rem))] z-40 rounded-2xl bg-[#040916]/90 backdrop-blur-2xl border border-white/12 shadow-[0_24px_80px_rgba(0,0,0,0.72)] flex flex-col overflow-hidden"
        >
          <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
            <div>
              <h2 className="text-sm font-semibold text-white">Rust 2-Way WebSocket Bridge</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Live socket sync + remote Play / Pause / Skip / Seek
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
                  <span>{pushing ? 'Sending...' : 'Send to /live Socket'}</span>
                </button>
              </form>
              {pushMsg && <p className="text-xs leading-relaxed text-slate-200">{pushMsg}</p>}
              {fetchError && <p className="text-xs text-rose-300 leading-relaxed">{fetchError}</p>}
            </section>

            {/* Standalone Rust All-in-One Server + site.zip Download */}
            <section className="space-y-3 border-t border-white/8 pt-4">
              <div className="space-y-2">
                <h3 className="text-xs font-medium text-slate-200">All-in-One Local Rust App</h3>
                <div className="flex flex-wrap gap-2">
                  <a
                    href="/api/live/rust-bridge"
                    download="lyricframe-bridge-rust.zip"
                    style={{ color: 'var(--lf-accent)' }}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/6 hover:bg-white/12 border border-white/10 text-xs font-medium transition-colors whitespace-nowrap"
                  >
                    <Download size={13} />
                    <span>Rust bridge .zip</span>
                  </a>
                  <a
                    href="/api/live/site-bundle"
                    download="site.zip"
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/6 hover:bg-white/12 border border-white/10 text-xs font-medium text-slate-200 transition-colors whitespace-nowrap"
                  >
                    <Download size={13} />
                    <span>site.zip (web build)</span>
                  </a>
                </div>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Put the unzipped <code className="text-slate-200">site\</code> folder beside <code className="text-slate-200">lyricframe-bridge.exe</code>, run it in PowerShell, and open <code className="text-slate-200">http://127.0.0.1:3000/live</code>. Rust serves the site, hosts the 2-way WebSocket, proxies lyrics/artwork, and watches your media player.
              </p>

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
                <div>Or connect to this hosted preview instead:</div>
                <pre className="rounded-xl bg-black/45 border border-white/8 p-2.5 overflow-x-auto font-mono text-[10.5px] text-neutral-300">
                  {remoteCommand}
                </pre>
                <div>Cross-compile for Windows (.exe):</div>
                <pre className="rounded-xl bg-black/45 border border-white/8 p-2.5 overflow-x-auto font-mono text-[10.5px] text-neutral-300">
                  {crossCompileCmd}
                </pre>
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
              {currentTrack ? (
                <>
                  <div className="text-neutral-200 font-medium">{currentTrack.title}</div>
                  <div className="mt-0.5">
                    {currentTrack.artist} · {currentTrack.source} · {currentTrack.syncTier} sync
                  </div>
                </>
              ) : (
                <div>No active track received yet.</div>
              )}
            </section>
          </div>
        </aside>
      )}
    </>
  );
}
