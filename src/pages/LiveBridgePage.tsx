import { useEffect, useRef, useState } from 'react';
import { Copy, Check, Loader2 } from 'lucide-react';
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
      setPushMsg('Enter a song title.');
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
        setPushMsg(data?.error || 'Send failed.');
        return;
      }
      setPushMsg(`Queued "${t}".`);
      setPushTitle('');
      setPushArtist('');
    } catch {
      setPushMsg('Could not reach live server.');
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
    <div className="space-y-6">
      {/* Connection status (plain line) */}
      <div className="flex items-center justify-between text-xs">
        <span className="flex items-center gap-2 text-zinc-200 font-medium">
          {presence.bridgeConnected && (
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
          )}
          {presence.bridgeConnected
            ? `Connected (${presence.bridgeCount})`
            : connState === 'connected'
              ? 'Waiting for bridge'
              : 'Reconnecting'}
        </span>
        <span className="font-mono text-[11px] text-zinc-500">/ws/live</span>
      </div>

      {/* Send Track */}
      <section className="space-y-2.5 border-t border-white/[0.07] pt-5">
        <h3 className="text-[11px] font-medium uppercase tracking-[0.06em] text-zinc-500">
          Send Track
        </h3>
        <form onSubmit={handleManualPush} className="space-y-2">
          <input
            type="text"
            value={pushTitle}
            onChange={(e) => setPushTitle(e.target.value)}
            placeholder="Song title"
            aria-label="Now playing song title"
            className="w-full rounded-md bg-white/[0.04] border border-white/[0.1] focus:border-white/30 focus:outline-none px-3 py-2 text-xs text-white placeholder:text-zinc-600"
          />
          <input
            type="text"
            value={pushArtist}
            onChange={(e) => setPushArtist(e.target.value)}
            placeholder="Artist (optional)"
            aria-label="Now playing artist"
            className="w-full rounded-md bg-white/[0.04] border border-white/[0.1] focus:border-white/30 focus:outline-none px-3 py-2 text-xs text-white placeholder:text-zinc-600"
          />
          <button
            type="submit"
            disabled={pushing}
            className="w-full flex items-center justify-center gap-1.5 py-2 rounded-md bg-white hover:bg-zinc-200 text-zinc-950 text-xs font-medium transition-colors disabled:opacity-50"
          >
            {pushing && <Loader2 size={12} className="animate-spin" />}
            <span>{pushing ? 'Sending...' : 'Send'}</span>
          </button>
        </form>
        {pushMsg && <p className="text-[11px] text-zinc-400">{pushMsg}</p>}
        {fetchError && <p className="text-[11px] text-rose-400 leading-relaxed">{fetchError}</p>}
      </section>

      {/* Downloads & Run Command */}
      <section className="space-y-3 border-t border-white/[0.07] pt-5">
        <h3 className="text-[11px] font-medium uppercase tracking-[0.06em] text-zinc-500">
          Desktop Bridge
        </h3>
        <div className="grid grid-cols-2 gap-1.5">
          <a
            href="/api/live/rust-bridge"
            download="lyricframe-bridge-rust.zip"
            className="py-2 px-3 rounded-md border border-white/[0.1] hover:border-white/25 text-center text-xs text-zinc-200 hover:text-white transition-colors whitespace-nowrap"
          >
            Rust bridge
          </a>
          <a
            href="/api/live/site-bundle"
            download="site.zip"
            className="py-2 px-3 rounded-md border border-white/[0.1] hover:border-white/25 text-center text-xs text-zinc-200 hover:text-white transition-colors whitespace-nowrap"
          >
            Web bundle
          </a>
        </div>

        <div className="rounded-md bg-white/[0.03] border border-white/[0.08] px-3 py-2 font-mono text-[11px] text-zinc-300 flex items-center justify-between gap-2">
          <code className="truncate">{runCommand}</code>
          <button
            type="button"
            onClick={() => void handleCopyCommand()}
            aria-label="Copy command"
            className="text-zinc-500 hover:text-white transition-colors shrink-0"
          >
            {copiedCmd ? <Check size={13} className="text-zinc-200" /> : <Copy size={13} />}
          </button>
        </div>

        <details className="group">
          <summary className="cursor-pointer select-none text-[11px] text-zinc-500 hover:text-zinc-300 transition-colors list-none flex items-center justify-between py-0.5">
            <span>Remote &amp; build commands</span>
            <span className="group-open:rotate-180 transition-transform text-[10px]">▾</span>
          </summary>
          <div className="mt-2 space-y-2 text-[11px] text-zinc-500">
            <pre className="rounded-md bg-white/[0.03] border border-white/[0.07] p-2.5 overflow-x-auto font-mono text-[10.5px] text-zinc-400">
              {remoteCommand}
            </pre>
            <pre className="rounded-md bg-white/[0.03] border border-white/[0.07] p-2.5 overflow-x-auto font-mono text-[10.5px] text-zinc-400">
              {crossCompileCmd}
            </pre>
          </div>
        </details>
      </section>

      {/* Quick Atmosphere */}
      <section className="space-y-2.5 border-t border-white/[0.07] pt-5">
        <h3 className="text-[11px] font-medium uppercase tracking-[0.06em] text-zinc-500">
          Atmosphere
        </h3>
        <div className="grid grid-cols-3 gap-1.5">
          {VISUAL_MODES.map((m) => {
            const active = activeMode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => onSelectMode(m.id)}
                className={`flex items-center gap-2 px-2.5 py-1.5 rounded-md border text-xs transition-colors ${
                  active
                    ? 'bg-white text-zinc-950 border-white font-medium'
                    : 'bg-transparent text-zinc-400 border-white/[0.08] hover:border-white/20 hover:text-zinc-200'
                }`}
              >
                <span
                  aria-hidden="true"
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: active ? '#18181b' : m.palette.accent }}
                />
                <span className="truncate">{m.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Now Playing */}
      <section className="border-t border-white/[0.07] pt-4 text-xs text-zinc-500">
        {currentTrack ? (
          <div className="space-y-0.5">
            <div className="text-zinc-200 font-medium truncate">{currentTrack.title}</div>
            <div className="text-[11px] truncate">
              {currentTrack.artist} · {currentTrack.source} · {currentTrack.syncTier}
            </div>
          </div>
        ) : (
          <div className="text-[11px]">No active track.</div>
        )}
      </section>
    </div>
  );
}
