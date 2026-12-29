import type { SongMoodProfile, VisualMode } from '../types/lyrics';

export interface ModeMeta {
  id: VisualMode;
  label: string;
  shortLabel: string;
  moodName: string;
  description: string;
  wipeStyle: string;
  palette: SongMoodProfile['palette'];
  defaultBpm: number;
  defaultFont: 'inter-tight' | 'jakarta' | 'bricolage' | 'instrument';
}

export const VISUAL_MODES: ModeMeta[] = [
  {
    id: 'inferno',
    label: 'Inferno',
    shortLabel: 'Fire',
    moodName: 'Molten Ember',
    description: 'Rising flame tongues, incandescent sparks, and a burning frontier wipe.',
    wipeStyle: 'Combustion edge',
    palette: {
      bgTop: '#0B0605',
      bgBottom: '#1C0A05',
      accent: '#F97316',
      accentBright: '#FEF08A',
      secondary: '#DC2626',
      unsung: 'rgba(255, 224, 194, 0.24)',
    },
    defaultBpm: 112,
    defaultFont: 'inter-tight',
  },
  {
    id: 'tide',
    label: 'Tide',
    shortLabel: 'Water',
    moodName: 'Abyssal Caustics',
    description: 'Shimmering underwater light ribbons, rising bubbles, and liquid crest wipes.',
    wipeStyle: 'Liquid wave',
    palette: {
      bgTop: '#030B14',
      bgBottom: '#062030',
      accent: '#22D3EE',
      accentBright: '#E0F7FF',
      secondary: '#0284C7',
      unsung: 'rgba(186, 230, 253, 0.24)',
    },
    defaultBpm: 92,
    defaultFont: 'jakarta',
  },
  {
    id: 'constellation',
    label: 'Constellation',
    shortLabel: 'Stars',
    moodName: 'Celestial Chart',
    description: 'Parallax starfields with live filaments linking each sung syllable.',
    wipeStyle: 'Starlight trace',
    palette: {
      bgTop: '#050712',
      bgBottom: '#0F152B',
      accent: '#E2E8F0',
      accentBright: '#FDE68A',
      secondary: '#60A5FA',
      unsung: 'rgba(226, 232, 240, 0.22)',
    },
    defaultBpm: 100,
    defaultFont: 'inter-tight',
  },
  {
    id: 'aurora',
    label: 'Aurora',
    shortLabel: 'Aurora',
    moodName: 'Northern Drift',
    description: 'Flowing silk light curtains with frost motes and a prism sweep.',
    wipeStyle: 'Prism curtain',
    palette: {
      bgTop: '#040B0E',
      bgBottom: '#0B1F24',
      accent: '#34D399',
      accentBright: '#CCFBF1',
      secondary: '#38BDF8',
      unsung: 'rgba(204, 251, 241, 0.24)',
    },
    defaultBpm: 98,
    defaultFont: 'jakarta',
  },
  {
    id: 'storm',
    label: 'Ember Storm',
    shortLabel: 'Storm',
    moodName: 'Kinetic Surge',
    description: 'Beat-reactive particle vortex with shockwave rings and shattered sparks.',
    wipeStyle: 'Shockwave spark',
    palette: {
      bgTop: '#09070B',
      bgBottom: '#181018',
      accent: '#F59E0B',
      accentBright: '#FFFBEB',
      secondary: '#FB7185',
      unsung: 'rgba(254, 243, 199, 0.22)',
    },
    defaultBpm: 124,
    defaultFont: 'bricolage',
  },
  {
    id: 'noir',
    label: 'Noir Ink',
    shortLabel: 'Noir',
    moodName: 'Gilded Velvet',
    description: 'Dramatic diagonal light shaft, drifting dust, and wet-gold ink wipes.',
    wipeStyle: 'Liquid gold ink',
    palette: {
      bgTop: '#08080A',
      bgBottom: '#141311',
      accent: '#D4AF37',
      accentBright: '#FBF3D5',
      secondary: '#A8A29E',
      unsung: 'rgba(244, 242, 237, 0.22)',
    },
    defaultBpm: 80,
    defaultFont: 'instrument',
  },
];

export const MODE_MAP: Record<VisualMode, ModeMeta> = VISUAL_MODES.reduce(
  (acc, m) => {
    acc[m.id] = m;
    return acc;
  },
  {} as Record<VisualMode, ModeMeta>
);

export function createMoodProfile(
  mode: VisualMode,
  overrides?: Partial<Omit<SongMoodProfile, 'mode' | 'palette'>>
): SongMoodProfile {
  const meta = MODE_MAP[mode] ?? MODE_MAP.inferno;
  return {
    mode: meta.id,
    moodName: overrides?.moodName ?? meta.moodName,
    description: overrides?.description ?? meta.description,
    energy: overrides?.energy ?? 0.72,
    bpm: overrides?.bpm ?? meta.defaultBpm,
    palette: meta.palette,
  };
}
