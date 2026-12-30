import { useEffect, useRef, useState } from 'react';
import { Copy, Check, Download, Send, Radio, Loader2 } from 'lucide-react';
import type {
  LiveBridgeCommandAction,
  LiveBridgePayload,
  LiveBridgePresence,
  SongTrack,
  VisualMode,
} from '../types/lyrics';
import { VISUAL_MODES } from '../utils/moods';

export type LiveConnState = 'connecting' | 'connected' | 'reconnecting';

/**
 * Always-on 2-way WebSocket connection (/ws/live?role=browser) with NTP-style
 * minimum-RTT sub-ms clock sync. Stays active in wallpaper mode even when the
 * Settings drawer is closed.
 */
export function useLiveBridgeSocket({
  onStateReceived,
  onPositionSync,
  onPresenceChange,
  onRegisterCommandSender,
}: {
  onStateReceived: (payload: LiveBridgePayload) => void;
  onPositionSync: (positionMs: number, isPlaying: boolean) => void;
  onPresenceChange: (presence: LiveBridgePresence) => void;
  onRegisterCommandSender: (
    fn: ((action: LiveBridgeCommandAction, positionMs?: number) => void) | null
  ) => void;
}): { connState: LiveConnState; presence: LiveBridgePresence } {
  const [connState, setConnState] = useState<LiveConnState>('connecting');
  const [presence, setPresence] = useState<LiveBridgePresence>({
    bridgeConnected: false,
    bridgeCount: 0,
    viewerCount: 1,
  });
  const wsRef = useRef<WebSocket | null>(null);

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

  return { connState, presence };
}

interface LiveBridgePanelProps {
  connState: LiveConnState;
  presence: LiveBridgePresence;
  currentTrack: SongTrack | null;
  livePayload: LiveBridgePayload | null;
  activeMode: VisualMode;
  onSelectMode: (mode: VisualMode) => void;
}

export function LiveBridgePanel({
  connState,
  presence,
  currentTrack,
  livePayload,
  activeMode,
  onSelectMode,
}: LiveBridgePanelProps) {
  const [pushTitle, setPushTitle] = useState('');
  const [pushArtist, setPushArtist] = useState('');
  const [pushing, setPushing] = useState(false);
  const [pushMsg, setPushMsg] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const crossCompileCmd = `rustup target add x86_64-pc-windows-gnu && cargo build --release --target x86_64-pc-windows-gnu`;
  const runCommand = `.\\lyricframe-bridge.exe`;
  const remoteCommand = `.\\lyricframe-bridge.exe --remote ${origin}`;
  const fetchError = livePayload?.status === 'error' ? livePayload.error : null;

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

  return (
    <div className="space-y-5">
      {/* Socket Ready / Bridge Live Status */}
      <section className="rounded-xl bg-white/[0.04] border border-white/10 px-3.5 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <Radio
            size={15}
            className={
              presence.bridgeConnected
                ? 'text-emerald-400 shrink-0'
                : connState === 'connected'
                  ? 'text-sky-300 shrink-0'
                  : 'text-amber-300 shrink-0'
            }
            aria-hidden="true"
          />
          <div className="min-w-0">
            <div className="text-xs font-semibold text-white">
              {presence.bridgeConnected
                ? `Bridge live (${presence.bridgeCount})`
                : connState === 'connected'
                  ? 'Socket ready'
                  : 'Reconnecting'}
            </div>
            <div className="text-[11px] text-slate-400 truncate">
              {presence.bridgeConnected
                ? '2-way PC playback sync active'
                : 'Listening for Rust bridge on /ws/live'}
            </div>
          </div>
        </div>
      </section>

      {/* Send a Track Right Now */}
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
            <span>{pushing ? 'Sending...' : 'Send to Live Socket'}</span>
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
          Put the unzipped <code className="text-slate-200">site\</code> folder beside{' '}
          <code className="text-slate-200">lyricframe-bridge.exe</code>, run it in PowerShell, and
          open <code className="text-slate-200">http://127.0.0.1:3000</code>. Queries NetEase YRC,
          KuGou KRC, QQ Music, LRCLIB v2/Lyricsfile, and Lyrics.ovh with strict{' '}
          <span className="text-slate-200">syllable &gt; word &gt; line</span> priority.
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

        <details className="group rounded-xl bg-white/[0.02] border border-white/8 px-3 py-2">
          <summary className="cursor-pointer select-none text-[11px] font-medium text-neutral-300 hover:text-white list-none flex items-center justify-between">
            <span>Remote connect &amp; Windows build commands</span>
            <span className="text-neutral-500 group-open:rotate-180 transition-transform text-[10px]">
              ▾
            </span>
          </summary>
          <div className="mt-2.5 text-[11px] text-neutral-400 space-y-1.5 leading-relaxed">
            <div>Connect to this hosted preview instead:</div>
            <pre className="rounded-lg bg-black/45 border border-white/8 p-2.5 overflow-x-auto font-mono text-[10.5px] text-neutral-300">
              {remoteCommand}
            </pre>
            <div>Cross-compile for Windows (.exe):</div>
            <pre className="rounded-lg bg-black/45 border border-white/8 p-2.5 overflow-x-auto font-mono text-[10.5px] text-neutral-300">
              {crossCompileCmd}
            </pre>
          </div>
        </details>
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
  );
}
