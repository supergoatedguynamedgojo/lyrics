export type SyncTier = 'syllable' | 'word' | 'line' | 'plain';

export type VisualMode =
  | 'inferno'
  | 'tide'
  | 'constellation'
  | 'aurora'
  | 'storm'
  | 'noir';

export type LyricLayout = 'square' | 'aura' | 'stars' | 'lens';

export type FontStyle = 'inter-tight' | 'jakarta' | 'bricolage' | 'instrument';

export type AudioSourceMode = 'pulse' | 'preview' | 'file' | 'mic';

export type TextDirection = 'auto' | 'ltr' | 'rtl';

export type ScriptDisplayMode = 'original' | 'romanized' | 'both';

export interface LyricSyllable {
  text: string;
  startMs: number;
  endMs: number;
}

export interface LyricWord {
  text: string;
  startMs: number;
  endMs: number;
  syllables: LyricSyllable[];
}

export interface LyricLine {
  index: number;
  text: string;
  startMs: number;
  endMs: number;
  words: LyricWord[];
  energy: number; // 0..1 normalized intensity
  isPeak?: boolean;
  sectionLabel?: string;
  romanized?: string;
  translation?: string;
}

export interface HighlightSegment {
  id: string;
  label: string;
  reason: string;
  startLineIndex: number;
  endLineIndex: number;
  startMs: number;
  endMs: number;
  score: number; // 0..100 internal ranking score
}

export interface SongMoodProfile {
  mode: VisualMode;
  moodName: string;
  description: string;
  energy: number; // 0..1
  bpm: number;
  palette: {
    bgTop: string;
    bgBottom: string;
    accent: string;
    accentBright: string;
    secondary: string;
    unsung: string;
  };
}

export interface SongTrack {
  id: string;
  title: string;
  artist: string;
  album?: string;
  durationMs: number;
  artworkUrl?: string;
  previewUrl?: string;
  source: string; // e.g., "NetEase YRC", "LRCLIB Enhanced", "LRCLIB", "Lyrics.ovh", "Built-in Showcase"
  syncTier: SyncTier;
  isEstimatedTiming?: boolean;
  lines: LyricLine[];
  highlights: HighlightSegment[];
  mood: SongMoodProfile;
  aiAnalyzed?: boolean;
}

export interface SearchResultItem {
  id: string;
  title: string;
  artist: string;
  album?: string;
  durationMs: number;
  artworkUrl?: string;
  previewUrl?: string;
  hasSyncedLyrics: boolean;
  hasSyllableHint?: boolean;
  providers: string[];
  lrclibId?: number;
  neteaseId?: number;
}

export type LiveBridgeCommandAction =
  | 'play'
  | 'pause'
  | 'toggle'
  | 'next'
  | 'previous'
  | 'seek';

export interface LiveBridgePresence {
  bridgeConnected: boolean;
  bridgeCount: number;
  viewerCount: number;
}

export interface LiveBridgePayload {
  title: string;
  artist: string;
  album?: string;
  positionMs?: number;
  durationMs?: number;
  isPlaying?: boolean;
  source?: string;
  status?: 'idle' | 'fetching' | 'ready' | 'error';
  updatedAt: number;
  serverTs?: number;
  track?: SongTrack | null;
  rawLyrics?: {
    title: string;
    artist?: string;
    album?: string;
    durationMs?: number;
    artworkUrl?: string;
    previewUrl?: string;
    source?: string;
    yrc?: string | null;
    krc?: string | null;
    klyric?: string | null;
    lyricsfile?: string | null;
    enhancedLrc?: string | null;
    lrc?: string | null;
    qqLrc?: string | null;
    kugouLrc?: string | null;
    plain?: string | null;
  } | null;
  error?: string | null;
}

export interface VisualSettings {
  mode: VisualMode;
  layout: LyricLayout;
  fontStyle: FontStyle;
  wipeIntensity: number; // 0.3..1.6
  particleDensity: number; // 0.2..1.5
  reactiveStrength: number; // 0.2..1.6
  showNeighbors: boolean;
  autoPeakLoop: boolean;
  autoMoodSync: boolean;
  audioOffsetMs: number; // -2000..2000
  playbackRate: number; // 0.75..1.25
  bpmOverride: number | null;
  manualWordScale: number; // 0.8..1.35
  showAlbumBackdrop: boolean;
  albumBlur: number; // 12..80 px equivalent
  coverTintStrength: number; // 0..1
  filmGrain: boolean;
  hidePlayerInWallpaper: boolean;
  scriptDisplay: ScriptDisplayMode;
  showTranslation: boolean;
  translationLang: string;
  textDirection: TextDirection;
}
