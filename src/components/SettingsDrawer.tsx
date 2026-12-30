import { useEffect, useRef } from 'react';
import gsap from 'gsap';
import { Radio, SlidersHorizontal, FileText, X } from 'lucide-react';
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
  // Live bridge
  connState: 'connecting' | 'connected' | 'reconnecting';
  presence: LiveBridgePresence;
  currentTrack: SongTrack | null;
  livePayload: LiveBridgePayload | null;
  // Effects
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
  detectedBpm: number;
  // Lyrics
  currentMs: number;
  onSeek: (ms: number) => void;
  onSelectTrack: (track: SongTrack) => void;
  onImportCustomLyrics: (title: string, artist: string, raw: string) => void;
}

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
        { x: 36, opacity: 0, scale: 0.985 },
        { x: 0, opacity: 1, scale: 1, duration: 0.36, ease: 'expo.out' }
      );
    }, panelRef);
    return () => ctx.revert();
  }, [open]);

  if (!open) return null;

  const statusText = presence.bridgeConnected
    ? `Bridge live (${presence.bridgeCount})`
    : connState === 'connected'
      ? 'Socket ready'
      : 'Reconnecting';

  const statusDotClass = presence.bridgeConnected
    ? 'bg-emerald-400'
    : connState === 'connected'
      ? 'bg-sky-400'
      : 'bg-amber-400';

  return (
    <aside
      ref={panelRef}
      aria-label="Settings menu"
      className="fixed top-16 right-4 bottom-6 w-[min(410px,calc(100vw-2rem))] z-50 rounded-2xl bg-[#040916]/90 backdrop-blur-2xl border border-white/12 shadow-[0_24px_80px_rgba(0,0,0,0.78)] flex flex-col overflow-hidden"
    >
      {/* Header with live socket status */}
      <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/10">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-white">Settings</h2>
            <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 px-2 py-0.5 rounded-full bg-white/[0.06] border border-white/10">
              <span className={`w-1.5 h-1.5 rounded-full ${statusDotClass}`} aria-hidden="true" />
              {statusText}
            </span>
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5 truncate">
            Live Bridge · Effects · Lyrics
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close settings menu"
          className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
        >
          <X size={16} />
        </button>
      </div>

      {/* Unified Tabs */}
      <div className="px-4 pt-3 pb-2 border-b border-white/8">
        <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-white/[0.06]">
          <button
            type="button"
            onClick={() => onTabChange('bridge')}
            className={`flex items-center justify-center gap-1.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
              activeTab === 'bridge'
                ? 'bg-white text-[#040916]'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            <Radio size={13} />
            <span>Bridge</span>
          </button>
          <button
            type="button"
            onClick={() => onTabChange('effects')}
            className={`flex items-center justify-center gap-1.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
              activeTab === 'effects'
                ? 'bg-white text-[#040916]'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            <SlidersHorizontal size={13} />
            <span>Effects</span>
          </button>
          <button
            type="button"
            onClick={() => onTabChange('lyrics')}
            className={`flex items-center justify-center gap-1.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
              activeTab === 'lyrics'
                ? 'bg-white text-[#040916]'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            <FileText size={13} />
            <span>Lyrics</span>
          </button>
        </div>
      </div>

      {/* Active Tab Content */}
      <div className="flex-1 overflow-y-auto lf-scroll px-5 py-4">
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
            detectedBpm={detectedBpm}
          />
        )}

        {activeTab === 'lyrics' && (
          <LyricsContent
            track={currentTrack}
            currentMs={currentMs}
            onSeek={onSeek}
            onSelectTrack={onSelectTrack}
            onImportCustomLyrics={onImportCustomLyrics}
          />
        )}
      </div>
    </aside>
  );
}
