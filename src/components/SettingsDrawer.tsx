import { useEffect, useRef } from 'react';
import gsap from 'gsap';
import { X } from 'lucide-react';
import type {
  AudioSourceMode,
  LiveBridgePayload,
  LiveBridgePresence,
  SongTrack,
  VisualSettings,
} from '../types/lyrics';
import { EffectsContent } from './EffectsDrawer';
import { LyricsContent } from './LyricsDrawer';
import { LiveBridgePanel } from '../pages/LiveBridgePage';

export type SettingsTab = 'bridge' | 'effects' | 'lyrics';

interface SettingsDrawerProps {
  open: boolean;
  activeTab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onClose: () => void;
  connState: 'connecting' | 'connected' | 'reconnecting';
  presence: LiveBridgePresence;
  currentTrack: SongTrack | null;
  livePayload: LiveBridgePayload | null;
  settings: VisualSettings;
  onChangeSettings: (patch: Partial<VisualSettings>) => void;
  audioMode: AudioSourceMode;
  onAudioModeChange: (mode: AudioSourceMode) => void;
  onUploadAudio: (file: File) => void;
  hasPreviewUrl: boolean;
  audioError: string | null;
  analyzingAi: boolean;
  aiError: string | null;
  onAnalyzeWithAi: () => void;
  transformLoading: boolean;
  transformError: string | null;
  detectedBpm: number;
  currentMs: number;
  onSeek: (ms: number) => void;
  onSelectTrack: (track: SongTrack) => void;
  onImportCustomLyrics: (title: string, artist: string, raw: string) => void;
}

const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'bridge', label: 'Bridge' },
  { id: 'effects', label: 'Effects' },
  { id: 'lyrics', label: 'Lyrics' },
];

export function SettingsDrawer({
  open,
  activeTab,
  onTabChange,
  onClose,
  connState,
  presence,
  currentTrack,
  livePayload,
  settings,
  onChangeSettings,
  audioMode,
  onAudioModeChange,
  onUploadAudio,
  hasPreviewUrl,
  audioError,
  analyzingAi,
  aiError,
  onAnalyzeWithAi,
  transformLoading,
  transformError,
  detectedBpm,
  currentMs,
  onSeek,
  onSelectTrack,
  onImportCustomLyrics,
}: SettingsDrawerProps) {
  const panelRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open || !panelRef.current) return;
    const ctx = gsap.context(() => {
      gsap.fromTo(
        panelRef.current,
        { x: 24, opacity: 0 },
        { x: 0, opacity: 1, duration: 0.28, ease: 'power3.out' }
      );
    }, panelRef);
    return () => ctx.revert();
  }, [open]);

  if (!open) return null;

  const statusLabel = presence.bridgeConnected
    ? `Live · ${presence.bridgeCount}`
    : connState === 'connected'
      ? 'Ready'
      : 'Offline';

  return (
    <aside
      ref={panelRef}
      aria-label="Settings menu"
      className="fixed top-14 right-4 bottom-5 w-[min(372px,calc(100vw-2rem))] z-50 rounded-xl bg-black/82 backdrop-blur-2xl border border-white/[0.09] shadow-[0_24px_64px_rgba(0,0,0,0.68)] flex flex-col overflow-hidden text-zinc-200"
    >
      {/* Minimal Single-Row Header */}
      <div className="flex items-center justify-between px-5 pt-4 pb-3">
        <div className="flex items-baseline gap-2.5 min-w-0">
          <h2 className="text-[13px] font-medium tracking-tight text-white">Settings</h2>
          <span className="text-[11px] font-mono tabular-nums text-zinc-500">
            {statusLabel}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close settings menu"
          className="p-1.5 -mr-1.5 rounded-md text-zinc-500 hover:text-white hover:bg-white/[0.06] transition-colors"
        >
          <X size={15} />
        </button>
      </div>

      {/* Flat Underline Tabs */}
      <div className="flex items-center gap-6 px-5 border-b border-white/[0.08]">
        {TABS.map((t) => {
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => onTabChange(t.id)}
              className={`pb-2.5 -mb-px text-xs font-medium border-b transition-colors whitespace-nowrap ${
                active
                  ? 'border-white text-white'
                  : 'border-transparent text-zinc-500 hover:text-zinc-300'
              }`}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      <div className="flex-1 overflow-y-auto lf-scroll px-5 py-5">
        {activeTab === 'bridge' && (
          <LiveBridgePanel
            connState={connState}
            presence={presence}
            currentTrack={currentTrack}
            livePayload={livePayload}
            activeMode={settings.mode}
            onSelectMode={(mode) => onChangeSettings({ mode })}
          />
        )}

        {activeTab === 'effects' && (
          <EffectsContent
            settings={settings}
            onChange={onChangeSettings}
            audioMode={audioMode}
            onAudioModeChange={onAudioModeChange}
            onUploadAudio={onUploadAudio}
            hasPreviewUrl={hasPreviewUrl}
            audioError={audioError}
            analyzingAi={analyzingAi}
            aiError={aiError}
            onAnalyzeWithAi={onAnalyzeWithAi}
            transformLoading={transformLoading}
            transformError={transformError}
            detectedBpm={detectedBpm}
          />
        )}

        {activeTab === 'lyrics' && (
          <LyricsContent
            track={currentTrack}
            currentMs={currentMs}
            textDirection={settings.textDirection}
            onSeek={onSeek}
            onSelectTrack={onSelectTrack}
            onImportCustomLyrics={onImportCustomLyrics}
          />
        )}
      </div>
    </aside>
  );
}
