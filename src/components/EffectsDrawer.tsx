import { useEffect, useRef } from 'react';
import gsap from 'gsap';
import { X, Loader2 } from 'lucide-react';
import type {
  AudioSourceMode,
  FontStyle,
  LyricLayout,
  ScriptDisplayMode,
  TextDirection,
  VisualSettings,
} from '../types/lyrics';
import { VISUAL_MODES } from '../utils/moods';
import { TRANSLATION_LANGUAGES } from '../utils/rtlAndScript';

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
  transformLoading?: boolean;
  transformError?: string | null;
  detectedBpm: number;
}

const LAYOUT_OPTIONS: { id: LyricLayout; label: string }[] = [
  { id: 'lens', label: 'Lens' },
  { id: 'aura', label: 'Aura' },
  { id: 'square', label: 'Poster' },
  { id: 'stars', label: 'Stars' },
];

const SCRIPT_OPTIONS: { id: ScriptDisplayMode; label: string }[] = [
  { id: 'original', label: 'Original' },
  { id: 'romanized', label: 'Romanized' },
  { id: 'both', label: 'Both' },
];

const DIRECTION_OPTIONS: { id: TextDirection; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'ltr', label: 'LTR' },
  { id: 'rtl', label: 'RTL' },
];

const FONT_OPTIONS: { id: FontStyle; label: string; family: string }[] = [
  { id: 'inter-tight', label: 'Inter Tight', family: '"Inter Tight", system-ui, sans-serif' },
  { id: 'jakarta', label: 'Jakarta Sans', family: '"Plus Jakarta Sans", system-ui, sans-serif' },
  { id: 'bricolage', label: 'Bricolage', family: '"Bricolage Grotesque", system-ui, sans-serif' },
  { id: 'instrument', label: 'Instrument Serif', family: '"Instrument Serif", Georgia, serif' },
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
  transformLoading = false,
  transformError = null,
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
      {/* Layout */}
      <section className="space-y-2.5">
        <SectionLabel>Layout</SectionLabel>
        <SegmentedRow
          options={LAYOUT_OPTIONS}
          value={settings.layout}
          onChange={(layout) => onChange({ layout })}
        />
      </section>

      {/* Atmosphere */}
      <section className="space-y-2.5 border-t border-white/[0.07] pt-5">
        <div className="flex items-center justify-between">
          <SectionLabel>Atmosphere</SectionLabel>
          <button
            type="button"
            onClick={onAnalyzeWithAi}
            disabled={analyzingAi}
            className="text-[11px] text-zinc-400 hover:text-white transition-colors disabled:opacity-40 flex items-center gap-1"
          >
            {analyzingAi && <Loader2 size={11} className="animate-spin" />}
            <span>{analyzingAi ? 'Matching...' : 'Auto'}</span>
          </button>
        </div>
        {aiError && <p className="text-[11px] text-rose-400 leading-relaxed">{aiError}</p>}
        <div className="grid grid-cols-3 gap-1.5">
          {VISUAL_MODES.map((m) => {
            const active = settings.mode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => onChange({ mode: m.id, fontStyle: m.defaultFont })}
                className={`flex items-center gap-2 px-2.5 py-2 rounded-md border text-xs transition-colors ${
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

      {/* Language & Script */}
      <section className="space-y-3 border-t border-white/[0.07] pt-5">
        <div className="flex items-center justify-between">
          <SectionLabel>Language &amp; Script</SectionLabel>
          {transformLoading && (
            <span className="flex items-center gap-1 text-[11px] text-zinc-500">
              <Loader2 size={10} className="animate-spin" />
              <span>Updating</span>
            </span>
          )}
        </div>

        <div className="space-y-1.5">
          <div className="text-[11px] text-zinc-500">Script</div>
          <SegmentedRow
            options={SCRIPT_OPTIONS}
            value={settings.scriptDisplay}
            onChange={(scriptDisplay) => onChange({ scriptDisplay })}
          />
        </div>

        <ToggleRow
          label="Show translation"
          checked={settings.showTranslation}
          onToggle={() => onChange({ showTranslation: !settings.showTranslation })}
        />

        {settings.showTranslation && (
          <label className="flex items-center justify-between gap-3 text-xs">
            <span className="text-zinc-400">Translate to</span>
            <select
              value={settings.translationLang}
              onChange={(e) => onChange({ translationLang: e.target.value })}
              aria-label="Translation language"
              className="bg-zinc-900/90 border border-white/12 rounded-md px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-white/35"
            >
              {TRANSLATION_LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code} className="bg-zinc-950 text-zinc-100">
                  {lang.label}
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="space-y-1.5 pt-0.5">
          <div className="text-[11px] text-zinc-500">Text direction</div>
          <SegmentedRow
            options={DIRECTION_OPTIONS}
            value={settings.textDirection}
            onChange={(textDirection) => onChange({ textDirection })}
          />
        </div>

        {transformError && (
          <p className="text-[11px] text-rose-400 leading-relaxed">{transformError}</p>
        )}
      </section>

      {/* Backdrop */}
      <section className="space-y-3 border-t border-white/[0.07] pt-5">
        <SectionLabel>Backdrop</SectionLabel>
        <ToggleRow
          label="Blurred acrylic album art"
          checked={settings.showAlbumBackdrop}
          onToggle={() => onChange({ showAlbumBackdrop: !settings.showAlbumBackdrop })}
        />
        <SliderRow
          label="Blur"
          value={settings.albumBlur}
          display={`${Math.round(settings.albumBlur)}px`}
          min={8}
          max={80}
          step={2}
          onChange={(v) => onChange({ albumBlur: v })}
        />
        <SliderRow
          label="Color haze & orbs"
          value={settings.coverTintStrength}
          display={`${Math.round(settings.coverTintStrength * 100)}%`}
          min={0}
          max={1}
          step={0.05}
          onChange={(v) => onChange({ coverTintStrength: v })}
        />
        <ToggleRow
          label="Film grain"
          checked={settings.filmGrain}
          onToggle={() => onChange({ filmGrain: !settings.filmGrain })}
        />
      </section>

      {/* Typography */}
      <section className="space-y-2.5 border-t border-white/[0.07] pt-5">
        <SectionLabel>Typography</SectionLabel>
        <div className="grid grid-cols-2 gap-1.5">
          {FONT_OPTIONS.map((f) => {
            const active = settings.fontStyle === f.id;
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => onChange({ fontStyle: f.id })}
                className={`px-3 py-2 rounded-md border text-left text-xs transition-colors truncate ${
                  active
                    ? 'bg-white text-zinc-950 border-white font-medium'
                    : 'bg-transparent text-zinc-400 border-white/[0.08] hover:border-white/20 hover:text-zinc-200'
                }`}
                style={{ fontFamily: f.family }}
              >
                {f.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* Tuning */}
      <section className="space-y-3.5 border-t border-white/[0.07] pt-5">
        <div className="flex items-center justify-between">
          <SectionLabel>Tuning</SectionLabel>
          <button
            type="button"
            onClick={handleResetTuning}
            className="text-[11px] text-zinc-500 hover:text-white transition-colors"
          >
            Reset
          </button>
        </div>

        <SliderRow
          label="Lyric scale"
          value={settings.manualWordScale}
          display={`${Math.round(settings.manualWordScale * 100)}%`}
          min={0.75}
          max={1.35}
          step={0.05}
          onChange={(v) => onChange({ manualWordScale: v })}
        />
        <SliderRow
          label="Wipe intensity"
          value={settings.wipeIntensity}
          display={`${Math.round(settings.wipeIntensity * 100)}%`}
          min={0.35}
          max={1.6}
          step={0.05}
          onChange={(v) => onChange({ wipeIntensity: v })}
        />
        <SliderRow
          label="Particles"
          value={settings.particleDensity}
          display={`${Math.round(settings.particleDensity * 100)}%`}
          min={0.25}
          max={1.5}
          step={0.05}
          onChange={(v) => onChange({ particleDensity: v })}
        />
        <SliderRow
          label="Beat reactivity"
          value={settings.reactiveStrength}
          display={`${Math.round(settings.reactiveStrength * 100)}%`}
          min={0.2}
          max={1.6}
          step={0.05}
          onChange={(v) => onChange({ reactiveStrength: v })}
        />
        <SliderRow
          label="Sync offset"
          value={settings.audioOffsetMs}
          display={`${settings.audioOffsetMs > 0 ? '+' : ''}${(settings.audioOffsetMs / 1000).toFixed(2)}s`}
          min={-2000}
          max={2000}
          step={50}
          onChange={(v) => onChange({ audioOffsetMs: v })}
        />
        <SliderRow
          label="Tempo"
          value={settings.bpmOverride ?? detectedBpm}
          display={`${settings.bpmOverride ?? detectedBpm} bpm`}
          min={64}
          max={164}
          step={1}
          onChange={(v) => onChange({ bpmOverride: v })}
        />
      </section>

      {/* Display */}
      <section className="space-y-2.5 border-t border-white/[0.07] pt-5">
        <SectionLabel>Display</SectionLabel>
        <ToggleRow
          label="Loop best part"
          checked={settings.autoPeakLoop}
          onToggle={() => onChange({ autoPeakLoop: !settings.autoPeakLoop })}
        />
        <ToggleRow
          label="Auto-match mood on load"
          checked={settings.autoMoodSync}
          onToggle={() => onChange({ autoMoodSync: !settings.autoMoodSync })}
        />
        <ToggleRow
          label="Hide playback bar"
          checked={settings.hidePlayerInWallpaper}
          onToggle={() =>
            onChange({ hidePlayerInWallpaper: !settings.hidePlayerInWallpaper })
          }
        />
      </section>

      {/* Beat Source */}
      <section className="space-y-2.5 border-t border-white/[0.07] pt-5 pb-1">
        <SectionLabel>Beat Source</SectionLabel>
        <div className="grid grid-cols-3 p-0.5 rounded-md border border-white/[0.09] bg-white/[0.02]">
          <button
            type="button"
            onClick={() => onAudioModeChange('pulse')}
            className={`py-1.5 text-xs rounded transition-colors ${
              audioMode === 'pulse'
                ? 'bg-white text-zinc-950 font-medium'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Pulse
          </button>
          <button
            type="button"
            disabled={!hasPreviewUrl}
            onClick={() => onAudioModeChange('preview')}
            className={`py-1.5 text-xs rounded transition-colors disabled:opacity-30 ${
              audioMode === 'preview'
                ? 'bg-white text-zinc-950 font-medium'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Preview
          </button>
          <button
            type="button"
            onClick={() => onAudioModeChange('mic')}
            className={`py-1.5 text-xs rounded transition-colors ${
              audioMode === 'mic'
                ? 'bg-white text-zinc-950 font-medium'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Mic
          </button>
        </div>
        <label className="block w-full py-2 px-3 rounded-md border border-white/[0.1] hover:border-white/25 text-center text-xs text-zinc-300 hover:text-white cursor-pointer transition-colors">
          <span>Upload audio file</span>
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
        {audioError && <p className="text-[11px] text-rose-400 leading-relaxed">{audioError}</p>}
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
        { x: 24, opacity: 0 },
        { x: 0, opacity: 1, duration: 0.28, ease: 'power3.out' }
      );
    }, panelRef);
    return () => ctx.revert();
  }, [open]);

  if (!open) return null;

  return (
    <aside
      ref={panelRef}
      aria-label="Wallpaper effects and typography settings"
      className="fixed top-14 right-4 bottom-20 w-[min(352px,calc(100vw-2rem))] z-40 rounded-xl bg-black/82 backdrop-blur-2xl border border-white/[0.09] shadow-[0_24px_64px_rgba(0,0,0,0.68)] flex flex-col overflow-hidden"
    >
      <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/[0.08]">
        <h2 className="text-[13px] font-medium text-white">Effects</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close effects panel"
          className="p-1.5 -mr-1.5 rounded-md text-zinc-500 hover:text-white hover:bg-white/[0.06] transition-colors"
        >
          <X size={15} />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto lf-scroll px-5 py-5">
        <EffectsContent {...props} />
      </div>
    </aside>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-[11px] font-medium uppercase tracking-[0.06em] text-zinc-500">
      {children}
    </h3>
  );
}

function SegmentedRow<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { id: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div
      className="grid p-0.5 rounded-md border border-white/[0.09] bg-white/[0.02]"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            onClick={() => onChange(opt.id)}
            className={`py-1.5 text-xs rounded transition-colors whitespace-nowrap ${
              active
                ? 'bg-white text-zinc-950 font-medium'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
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
    <label className="block space-y-2">
      <div className="flex items-center justify-between text-xs">
        <span className="text-zinc-300">{label}</span>
        <span className="font-mono tabular-nums text-[11px] text-zinc-500">{display}</span>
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
      className="w-full flex items-center justify-between py-0.5 text-left group"
    >
      <span className="text-xs text-zinc-300 group-hover:text-white transition-colors">
        {label}
      </span>
      <span
        className={`relative inline-flex h-[18px] w-8 shrink-0 rounded-full border transition-colors ${
          checked
            ? 'bg-white border-white'
            : 'bg-white/[0.06] border-white/[0.14]'
        }`}
      >
        <span
          className={`inline-block h-3 w-3 rounded-full transform transition-transform mt-[2px] ${
            checked ? 'translate-x-[16px] bg-zinc-950' : 'translate-x-[2px] bg-zinc-400'
          }`}
        />
      </span>
    </button>
  );
}
