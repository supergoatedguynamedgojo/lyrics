import { useEffect, useRef, useState } from 'react';
import { Loader2, Search, X, Music } from 'lucide-react';
import type { SearchResultItem } from '../types/lyrics';
import { formatTimeMs } from '../utils/lyricsParser';

interface SearchBarProps {
  onSelectSong: (item: SearchResultItem) => Promise<void>;
  loadingTrack: boolean;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}

export function SearchBar({ onSelectSong, loadingTrack, inputRef }: SearchBarProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    setOpen(true);
    setSearching(true);
    setError(null);
    try {
      const res = await fetch(`/api/lyrics/search?q=${encodeURIComponent(trimmed)}`);
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error || 'Search failed. Please try again.');
        setResults([]);
        return;
      }
      const list = Array.isArray(data?.results) ? (data.results as SearchResultItem[]) : [];
      setResults(list);
      if (list.length === 0) {
        setError(`No matches found for "${trimmed}".`);
      }
    } catch {
      setError('Network error while searching lyrics providers.');
      setResults([]);
    } finally {
      setSearching(false);
    }
  };

  const handlePick = async (item: SearchResultItem) => {
    setOpen(false);
    await onSelectSong(item);
  };

  return (
    <div ref={wrapRef} className="relative w-full max-w-md z-30">
      <form onSubmit={handleSubmit} role="search" className="relative flex items-center">
        <Search
          size={16}
          className="pointer-events-none absolute left-3.5 text-neutral-400"
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => {
            if (results.length > 0 || error) setOpen(true);
          }}
          placeholder="Search any song or artist..."
          aria-label="Search song name"
          className="w-full rounded-xl bg-[#040916]/68 backdrop-blur-md border border-white/14 pl-10 pr-20 py-2.5 text-sm text-white placeholder:text-slate-400 focus:border-[var(--lf-accent)] transition-colors"
        />
        <div className="absolute right-2 flex items-center gap-1">
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setResults([]);
                setError(null);
                setOpen(false);
              }}
              aria-label="Clear search"
              className="p-1.5 text-slate-400 hover:text-white transition-colors rounded-lg"
            >
              <X size={14} />
            </button>
          )}
          <button
            type="submit"
            disabled={searching || loadingTrack}
            className="px-2.5 py-1 text-xs font-medium rounded-lg bg-white/12 hover:bg-white/22 text-white transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            {searching || loadingTrack ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              'Find'
            )}
          </button>
        </div>
      </form>

      {open && (
        <div
          role="listbox"
          aria-label="Song search results"
          className="absolute left-0 right-0 mt-2 max-h-80 overflow-y-auto lf-scroll rounded-xl bg-[#040916]/94 backdrop-blur-2xl border border-white/14 shadow-[0_24px_70px_rgba(0,0,0,0.75)] p-2"
        >
          {searching && (
            <div className="flex items-center gap-2.5 px-3 py-4 text-sm text-slate-200">
              <Loader2 size={15} className="animate-spin" style={{ color: 'var(--lf-accent)' }} />
              <span>Searching syllable &amp; synced lyrics sources...</span>
            </div>
          )}

          {!searching && error && (
            <div className="px-3 py-3 text-sm text-neutral-300">{error}</div>
          )}

          {!searching &&
            results.map((item) => {
              const syncLabel = item.hasSyllableHint
                ? 'Syllable / Word'
                : item.hasSyncedLyrics
                  ? 'Time Synced'
                  : 'Plain / Lookup';
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={false}
                  onClick={() => void handlePick(item)}
                  className="w-full flex items-center gap-3 px-2.5 py-2 rounded-lg text-left hover:bg-white/10 transition-colors"
                >
                  <div className="w-10 h-10 rounded-md overflow-hidden shrink-0 bg-white/8 flex items-center justify-center border border-white/10">
                    {item.artworkUrl ? (
                      <img
                        src={item.artworkUrl}
                        alt={item.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Music size={16} className="text-neutral-400" aria-hidden="true" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-white truncate">
                      {item.title}
                    </div>
                    <div className="text-xs text-slate-400 truncate mt-0.5 flex items-center gap-1.5">
                      <span className="truncate">{item.artist}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums shrink-0">{formatTimeMs(item.durationMs)}</span>
                      <span aria-hidden="true">·</span>
                      <span className="shrink-0" style={{ color: 'var(--lf-accent)' }}>{syncLabel}</span>
                    </div>
                  </div>
                </button>
              );
            })}
        </div>
      )}
    </div>
  );
}
