import { useEffect, useRef } from 'react';
import gsap from 'gsap';
import {
  Flame,
  Waves,
  Star,
  Wind,
  Zap,
  Feather,
  X,
  Mic,
  Upload,
  Volume2,
  Loader2,
  Wand2,
  LayoutGrid,
  Disc3,
  Sparkles,
  Focus,
  RotateCcw,
} from 'lucide-react';
import type {
  AudioSourceMode,
  FontStyle,
  LyricLayout,
  VisualMode,
  VisualSettings,
} from '../types/lyrics';
import { VISUAL_MODES } from '../utils/moods';

interface EffectsDrawerProps {
  open: boolean;
  onClose: () => void;
  settings: VisualSettings;
  onChange: (patch: Partial<VisualSettings>) => void;
  audioMode: AudioSourceMode;
  onAudioModeChange: (mode: AudioSourceMode) => void;
  onUploadAudio: (file: File) => void;
  hasPreviewUrl: boolean;
  audioError: string | null;
  analyzingAi: boolean;
  aiError: string | null;
  onAnalyzeWithAi: () => void;
  detectedBpm: number;
}

const MODE_ICONS: Record<VisualMode, React.ReactNode> = {
  inferno: <Flame size={15} />,
  tide: <Waves size={15} />,
  constellation: <Star size={15} />,
  aurora: <Wind size={15} />,
  storm: <Zap size={15} />,
  noir: <Feather size={15} />,
};

const LAYOUT_OPTIONS: {
  id: LyricLayout;
  label: string;
  desc: string;
  icon: React.ReactNode;
}[] = [
  { id: 'lens', label: 'Lens', desc: 'Vertical focus flow', icon: <Focus size={15} /> },
  { id: 'aura', label: 'Aura', desc: 'Album card & scroll', icon: <Disc3 size={15} /> },
  { id: 'square', label: 'Poster', desc: 'Editorial square type', icon: <LayoutGrid size={15} /> },
  { id: 'stars', label: 'Stars', desc: 'Constellation chart', icon: <Sparkles size={15} /> },
];

const FONT_OPTIONS: { id: FontStyle; label: string; sample: string; family: string }[] = [
  { id: 'inter-tight', label: 'Inter Tight', sample: 'Aa', family: '"Inter Tight", system-ui, sans-serif' },
  { id: 'jakarta', label: 'Jakarta Sans', sample: 'Aa', family: '"Plus Jakarta Sans", system-ui, sans-serif' },
  { id: 'bricolage', label: 'Bricolage', sample: 'Aa', family: '"Bricolage Grotesque", system-ui, sans-serif' },
  { id: 'instrument', label: 'Instrument Serif', sample: 'Aa', family: '"Instrument Serif", Georgia, serif' },
];

export function EffectsContent({
  settings,
  onChange,
  audioMode,
  onAudioModeChange,
  onUploadAudio,
  hasPreviewUrl,
  audioError,
  analyzingAi,
  aiError,
  onAnalyzeWithAi,
  detectedBpm,
}: Omit<EffectsDrawerProps, 'open' | 'onClose'>) {
  const handleResetTuning = () => {
    onChange({
      wipeIntensity: 1.0,
      particleDensity: 0.95,
      reactiveStrength: 1.0,
      manualWordScale: 1.0,
      audioOffsetMs: 0,
      bpmOverride: null,
      showAlbumBackdrop: true,
      albumBlur: 38,
      coverTintStrength: 0.72,
      filmGrain: true,
    });
  };

  return (
    <div className="space-y-6">
        {/* 1. Layout Chooser (Hero Placement) */}
        <section className="lf-fx-section">
          <div className="flex items-center justify-between mb-2.5">
            <h3 className="text-xs font-semibold text-slate-100">Lyric Layout</h3>
            <span className="text-[11px] text-slate-400">Live switch</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {LAYOUT_OPTIONS.map((lay) => {
              const active = settings.layout === lay.id;
              return (
                <button
                  key={lay.id}
                  type="button"
                  onClick={() => onChange({ layout: lay.id })}
                  className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-left transition-all duration-200 ${
                    active
                      ? 'bg-white/18 border-white/40 text-white shadow-[0_6px_22px_rgba(0,0,0,0.28)] scale-[1.01]'
                      : 'bg-white/[0.04] border-white/10 text-slate-300 hover:bg-white/10 hover:border-white/20'
                  }`}
                >
                  <span
                    className="mt-0.5 shrink-0 p-1.5 rounded-lg"
                    style={{
                      backgroundColor: active ? 'var(--lf-accent)' : 'rgba(255,255,255,0.08)',
                      color: active ? '#040916' : '#E2E8F0',
                    }}
                  >
                    {lay.icon}
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold leading-tight">{lay.label}</div>
                    <div className="text-[11px] text-slate-400 leading-tight mt-1 truncate">
                      {lay.desc}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* 2. Atmosphere Mode Grid with Dual Color Swatch */}
        <section className="lf-fx-section border-t border-white/10 pt-4">
          <div className="flex items-center justify-between mb-2.5">
            <h3 className="text-xs font-semibold text-slate-100">Atmosphere Mode</h3>
            <button
              type="button"
              onClick={onAnalyzeWithAi}
              disabled={analyzingAi}
              className="flex items-center gap-1.5 text-xs font-medium hover:text-white transition-colors disabled:opacity-50 whitespace-nowrap"
              style={{ color: 'var(--lf-accent)' }}
            >
              {analyzingAi ? <Loader2 size={12} className="animate-spin" /> : <Wand2 size={12} />}
              <span>{analyzingAi ? 'Analyzing...' : 'Auto Mood'}</span>
            </button>
          </div>
          {aiError && (
            <p className="text-xs text-rose-300 mb-2.5 leading-relaxed">{aiError}</p>
          )}
          <div className="grid grid-cols-2 gap-2">
            {VISUAL_MODES.map((m) => {
              const active = settings.mode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => onChange({ mode: m.id, fontStyle: m.defaultFont })}
                  className={`relative overflow-hidden flex items-start gap-2.5 p-2.5 rounded-xl border text-left transition-all duration-200 ${
                    active
                      ? 'bg-white/15 border-white/38 text-white shadow-[0_6px_20px_rgba(0,0,0,0.28)]'
                      : 'bg-white/[0.04] border-white/8 text-slate-300 hover:bg-white/10 hover:border-white/18'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 top-0 h-[2px]"
                    style={{
                      background: `linear-gradient(90deg, ${m.palette.accent}, ${m.palette.secondary})`,
                      opacity: active ? 1 : 0.42,
                    }}
                  />
                  <span
                    className="mt-0.5 shrink-0"
                    style={{ color: active ? '#FFFFFF' : m.palette.accent }}
                  >
                    {MODE_ICONS[m.id]}
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold truncate">{m.label}</div>
                    <div className="text-[11px] text-slate-400 truncate mt-0.5">
                      {m.wipeStyle}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* 3. Blurred Acrylic Album Backdrop & Light Haze */}
        <section className="lf-fx-section space-y-3 border-t border-white/10 pt-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-100">Acrylic Backdrop &amp; Haze</h3>
            <span className="text-[11px] text-slate-400">All effects</span>
          </div>
          <ToggleRow
            label="Blurred acrylic album backdrop"
            checked={settings.showAlbumBackdrop}
            onToggle={() => onChange({ showAlbumBackdrop: !settings.showAlbumBackdrop })}
          />
          <SliderRow
            label="Backdrop Blur"
            value={settings.albumBlur}
            display={`${Math.round(settings.albumBlur)} px`}
            min={8}
            max={80}
            step={2}
            onChange={(v) => onChange({ albumBlur: v })}
          />
          <SliderRow
            label="Color Haze & Bokeh Orbs"
            value={settings.coverTintStrength}
            display={`${Math.round(settings.coverTintStrength * 100)}%`}
            min={0}
            max={1}
            step={0.05}
            onChange={(v) => onChange({ coverTintStrength: v })}
          />
          <ToggleRow
            label="Subtle 35mm film grain"
            checked={settings.filmGrain}
            onToggle={() => onChange({ filmGrain: !settings.filmGrain })}
          />
        </section>

        {/* 4. Typography with Actual Font Previews */}
        <section className="lf-fx-section space-y-2.5 border-t border-white/10 pt-4">
          <h3 className="text-xs font-semibold text-slate-100">Typography</h3>
          <div className="grid grid-cols-2 gap-1.5">
            {FONT_OPTIONS.map((f) => {
              const active = settings.fontStyle === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => onChange({ fontStyle: f.id })}
                  className={`flex items-center gap-2 px-2.5 py-2 rounded-xl border text-left transition-all ${
                    active
                      ? 'bg-white/18 border-white/35 text-white'
                      : 'bg-white/[0.04] border-white/8 text-slate-300 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <span
                    className="text-base font-bold leading-none shrink-0 w-6 text-center"
                    style={{ fontFamily: f.family, color: active ? 'var(--lf-accent)' : '#CBD5E1' }}
                  >
                    {f.sample}
                  </span>
                  <span className="text-xs font-medium truncate" style={{ fontFamily: f.family }}>
                    {f.label}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* 5. Fine Sliders with Reset */}
        <section className="lf-fx-section space-y-3.5 border-t border-white/10 pt-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-100">Simulation Tuning</h3>
            <button
              type="button"
              onClick={handleResetTuning}
              className="flex items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-white transition-colors"
            >
              <RotateCcw size={11} />
              <span>Reset</span>
            </button>
          </div>

          <SliderRow
            label="Lyric Scale"
            value={settings.manualWordScale}
            display={`${Math.round(settings.manualWordScale * 100)}%`}
            min={0.75}
            max={1.35}
            step={0.05}
            onChange={(v) => onChange({ manualWordScale: v })}
          />
          <SliderRow
            label="Wipe Intensity"
            value={settings.wipeIntensity}
            display={`${Math.round(settings.wipeIntensity * 100)}%`}
            min={0.35}
            max={1.6}
            step={0.05}
            onChange={(v) => onChange({ wipeIntensity: v })}
          />
          <SliderRow
            label="Particle Density"
            value={settings.particleDensity}
            display={`${Math.round(settings.particleDensity * 100)}%`}
            min={0.25}
            max={1.5}
            step={0.05}
            onChange={(v) => onChange({ particleDensity: v })}
          />
          <SliderRow
            label="Beat Reactivity"
            value={settings.reactiveStrength}
            display={`${Math.round(settings.reactiveStrength * 100)}%`}
            min={0.2}
            max={1.6}
            step={0.05}
            onChange={(v) => onChange({ reactiveStrength: v })}
          />
          <SliderRow
            label="Sync Offset"
            value={settings.audioOffsetMs}
            display={`${settings.audioOffsetMs > 0 ? '+' : ''}${(settings.audioOffsetMs / 1000).toFixed(2)}s`}
            min={-2000}
            max={2000}
            step={50}
            onChange={(v) => onChange({ audioOffsetMs: v })}
          />
          <SliderRow
            label="Tempo Override"
            value={settings.bpmOverride ?? detectedBpm}
            display={`${settings.bpmOverride ?? detectedBpm} BPM`}
            min={64}
            max={164}
            step={1}
            onChange={(v) => onChange({ bpmOverride: v })}
          />
        </section>

        {/* 6. Display Options */}
        <section className="lf-fx-section space-y-2.5 border-t border-white/10 pt-4">
          <h3 className="text-xs font-semibold text-slate-100">Display Options</h3>
          <ToggleRow
            label="Loop best song part"
            checked={settings.autoPeakLoop}
            onToggle={() => onChange({ autoPeakLoop: !settings.autoPeakLoop })}
          />
          <ToggleRow
            label="Auto-match mood on song load"
            checked={settings.autoMoodSync}
            onToggle={() => onChange({ autoMoodSync: !settings.autoMoodSync })}
          />
          <ToggleRow
            label="Hide playback bar in wallpaper mode"
            checked={settings.hidePlayerInWallpaper}
            onToggle={() =>
              onChange({ hidePlayerInWallpaper: !settings.hidePlayerInWallpaper })
            }
          />
        </section>

        {/* 7. Audio Reactivity Input */}
        <section className="lf-fx-section space-y-2.5 border-t border-white/10 pt-4">
          <h3 className="text-xs font-semibold text-slate-100">Beat Source</h3>
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-white/[0.06]">
            <button
              type="button"
              onClick={() => onAudioModeChange('pulse')}
              className={`py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                audioMode === 'pulse' ? 'bg-white/20 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Auto Pulse
            </button>
            <button
              type="button"
              disabled={!hasPreviewUrl}
              onClick={() => onAudioModeChange('preview')}
              className={`py-1.5 text-xs font-medium rounded-lg transition-colors flex items-center justify-center gap-1 whitespace-nowrap disabled:opacity-35 ${
                audioMode === 'preview' ? 'bg-white/20 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Volume2 size={12} />
              <span>Preview</span>
            </button>
            <button
              type="button"
              onClick={() => onAudioModeChange('mic')}
              className={`py-1.5 text-xs font-medium rounded-lg transition-colors flex items-center justify-center gap-1 whitespace-nowrap ${
                audioMode === 'mic' ? 'bg-white text-slate-950' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Mic size={12} />
              <span>Mic</span>
            </button>
          </div>
          <label className="flex items-center justify-center gap-2 w-full py-2 px-3 rounded-xl border border-dashed border-white/20 hover:border-white/40 text-xs text-slate-200 cursor-pointer transition-colors">
            <Upload size={13} />
            <span>Load local audio file for real FFT sync</span>
            <input
              type="file"
              accept="audio/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onUploadAudio(file);
              }}
            />
          </label>
          {audioError && <p className="text-xs text-rose-300 leading-relaxed">{audioError}</p>}
        </section>
    </div>
  );
}

export function EffectsDrawer(props: EffectsDrawerProps) {
  const { open, onClose } = props;
  const panelRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open || !panelRef.current) return;
    const ctx = gsap.context(() => {
      gsap.fromTo(
        panelRef.current,
        { x: 42, opacity: 0, scale: 0.98 },
        { x: 0, opacity: 1, scale: 1, duration: 0.42, ease: 'expo.out' }
      );
      gsap.fromTo(
        '.lf-fx-section',
        { y: 14, opacity: 0 },
        { y: 0, opacity: 1, duration: 0.36, stagger: 0.05, delay: 0.06, ease: 'power3.out' }
      );
    }, panelRef);
    return () => ctx.revert();
  }, [open]);

  if (!open) return null;

  return (
    <aside
      ref={panelRef}
      aria-label="Wallpaper effects and typography settings"
      className="fixed top-16 right-4 bottom-24 w-[min(368px,calc(100vw-2rem))] z-40 rounded-2xl bg-[#040916]/88 backdrop-blur-2xl border border-white/12 shadow-[0_24px_80px_rgba(0,0,0,0.72)] flex flex-col overflow-hidden"
    >
      <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
        <div>
          <h2 className="text-sm font-semibold text-white">Effects &amp; Cover Theme</h2>
          <p className="text-xs text-slate-400 mt-0.5">Atmosphere, blurred artwork &amp; wipe physics</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close effects panel"
          className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
        >
          <X size={16} />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto lf-scroll px-5 py-4">
        <EffectsContent {...props} />
      </div>
    </aside>
  );
}

function SliderRow({
  label,
  value,
  display,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number;
  display: string;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="block space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="text-slate-300">{label}</span>
        <span className="font-mono tabular-nums text-slate-400">{display}</span>
      </div>
      <input
        type="range"
        className="lf-range w-full"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(e) => onChange(parseFloat(e.target.value))}
      />
    </label>
  );
}

function ToggleRow({
  label,
  checked,
  onToggle,
}: {
  label: string;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={onToggle}
      className="w-full flex items-center justify-between py-1 text-left"
    >
      <span className="text-xs text-slate-300">{label}</span>
      <span
        className="relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors"
        style={{ backgroundColor: checked ? 'var(--lf-accent)' : 'rgba(255,255,255,0.16)' }}
      >
        <span
          className={`inline-block h-3.5 w-3.5 rounded-full bg-slate-950 transform transition-transform mt-[3px] ${
            checked ? 'translate-x-[18px]' : 'translate-x-[3px]'
          }`}
        />
      </span>
    </button>
  );
}
