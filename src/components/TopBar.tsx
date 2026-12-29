interface TopBarProps {
  route: 'studio' | 'live';
  onNavigate: (route: 'studio' | 'live') => void;
  onToggleEffects: () => void;
  onToggleLyrics: () => void;
  effectsOpen: boolean;
  lyricsOpen: boolean;
  onEnterWallpaper: () => void;
  accentLabel?: string;
}

export function TopBar({
  route,
  onNavigate,
  onToggleEffects,
  onToggleLyrics,
  effectsOpen,
  lyricsOpen,
  onEnterWallpaper,
}: TopBarProps) {
  return (
    <header className="lf-boot fixed top-0 left-0 right-0 z-30 h-14 px-5 md:px-7 flex items-center justify-between gap-8 bg-gradient-to-b from-[#02040A]/85 via-[#040916]/35 to-transparent">
      {/* Zone 1: Single-line wordmark */}
      <a
        href="/"
        onClick={(e) => {
          e.preventDefault();
          onNavigate('studio');
        }}
        className="text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
        style={{ fontFamily: 'var(--font-display)' }}
      >
        Lyricframe
      </a>

      {/* Zone 2: 4 concise single-line text nav links */}
      <nav aria-label="Primary navigation" className="hidden sm:flex items-center gap-6 text-sm font-medium">
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            onNavigate('studio');
          }}
          className={`whitespace-nowrap shrink-0 transition-colors ${
            route === 'studio'
              ? 'text-white underline underline-offset-8 decoration-[var(--lf-accent)]'
              : 'text-slate-300/80 hover:text-white'
          }`}
        >
          Studio
        </a>
        <a
          href="/live"
          onClick={(e) => {
            e.preventDefault();
            onNavigate('live');
          }}
          className={`whitespace-nowrap shrink-0 transition-colors ${
            route === 'live'
              ? 'text-white underline underline-offset-8 decoration-[var(--lf-accent)]'
              : 'text-slate-300/80 hover:text-white'
          }`}
        >
          Live Bridge
        </a>
        <button
          type="button"
          onClick={onToggleEffects}
          className={`whitespace-nowrap shrink-0 transition-colors ${
            effectsOpen
              ? 'text-white underline underline-offset-8 decoration-[var(--lf-accent)]'
              : 'text-slate-300/80 hover:text-white'
          }`}
        >
          Effects
        </button>
        <button
          type="button"
          onClick={onToggleLyrics}
          className={`whitespace-nowrap shrink-0 transition-colors ${
            lyricsOpen
              ? 'text-white underline underline-offset-8 decoration-[var(--lf-accent)]'
              : 'text-slate-300/80 hover:text-white'
          }`}
        >
          Lyrics
        </button>
      </nav>

      {/* Zone 3: 1 primary action */}
      <div className="flex items-center shrink-0">
        <button
          type="button"
          onClick={onEnterWallpaper}
          className="px-4 py-2 text-xs font-semibold rounded-lg bg-white text-[#040814] hover:opacity-90 transition-all duration-200 hover:scale-[1.03] active:scale-[0.98] whitespace-nowrap shrink-0"
        >
          Wallpaper Mode
        </button>
      </div>
    </header>
  );
}
