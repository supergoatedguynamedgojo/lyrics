import { useEffect, useRef } from 'react';
import gsap from 'gsap';
import { Disc3 } from 'lucide-react';
import type { SongTrack } from '../types/lyrics';
import { getProxiedArtworkUrl, type CoverTheme } from '../utils/coverPalette';

interface SongRevealOverlayProps {
  track: SongTrack | null;
  coverTheme: CoverTheme;
  revealKey: number;
  modeFlashKey: number;
}

/**
 * GSAP-choreographed cinematic floating album cover reveal card +
 * mode-switch atmospheric pulse flash. Turns heads every time a song
 * changes or an atmosphere switches in fullscreen.
 */
export function SongRevealOverlay({
  track,
  coverTheme,
  revealKey,
  modeFlashKey,
}: SongRevealOverlayProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const sheenRef = useRef<HTMLDivElement | null>(null);
  const flashRef = useRef<HTMLDivElement | null>(null);

  // Cinematic 3D cover reveal whenever song changes
  useEffect(() => {
    if (!cardRef.current || !track) return;
    const ctx = gsap.context(() => {
      const tl = gsap.timeline();
      tl.set(cardRef.current, { display: 'flex' })
        .fromTo(
          cardRef.current,
          { x: -38, y: 18, opacity: 0, scale: 0.9, rotateY: -18 },
          {
            x: 0,
            y: 0,
            opacity: 1,
            scale: 1,
            rotateY: 0,
            duration: 0.72,
            ease: 'expo.out',
          }
        )
        .fromTo(
          sheenRef.current,
          { xPercent: -120, opacity: 0.65 },
          { xPercent: 180, opacity: 0, duration: 1.05, ease: 'power2.out' },
          '-=0.45'
        )
        .to(cardRef.current, {
          y: -10,
          opacity: 0,
          scale: 0.96,
          duration: 0.7,
          delay: 3.1,
          ease: 'power2.inOut',
        })
        .set(cardRef.current, { display: 'none' });
    });
    return () => ctx.revert();
  }, [revealKey, track?.id]);

  // Mode switch atmospheric pulse wave
  useEffect(() => {
    if (modeFlashKey === 0 || !flashRef.current) return;
    const ctx = gsap.context(() => {
      gsap.fromTo(
        flashRef.current,
        { opacity: 0.42, scale: 0.85 },
        { opacity: 0, scale: 1.35, duration: 0.78, ease: 'expo.out' }
      );
    });
    return () => ctx.revert();
  }, [modeFlashKey]);

  return (
    <>
      {/* Mode transition atmospheric pulse */}
      <div
        ref={flashRef}
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-10 opacity-0"
        style={{
          background: `radial-gradient(circle at 50% 48%, ${coverTheme.glowRgba(0.55)} 0%, ${coverTheme.glowRgba(0.12)} 42%, transparent 72%)`,
        }}
      />

      {/* Floating 3D-tilted album art reveal badge */}
      {track && (
        <div
          className="pointer-events-none fixed bottom-28 left-6 z-20"
          style={{ perspective: '900px' }}
          aria-hidden="true"
        >
          <div
            ref={cardRef}
            className="hidden items-center gap-3.5 pr-5 p-2 rounded-2xl bg-[#040916]/78 backdrop-blur-2xl border border-white/15 shadow-[0_20px_60px_rgba(0,0,0,0.72)] overflow-hidden"
          >
            <div
              ref={sheenRef}
              className="absolute inset-y-0 w-24 bg-gradient-to-r from-transparent via-white/25 to-transparent -skew-x-12 pointer-events-none"
            />
            <div
              className="relative w-14 h-14 rounded-xl overflow-hidden shrink-0 border border-white/15 flex items-center justify-center"
              style={{
                background: `linear-gradient(135deg, ${coverTheme.glowRgba(0.55)} 0%, #050B18 100%)`,
              }}
            >
              {track.artworkUrl ? (
                <img
                  src={getProxiedArtworkUrl(track.artworkUrl)}
                  alt=""
                  referrerPolicy="no-referrer"
                  onError={(e) => {
                    const img = e.currentTarget;
                    if (track.artworkUrl && img.dataset.fallback !== '1') {
                      img.dataset.fallback = '1';
                      img.src = track.artworkUrl;
                    }
                  }}
                  className="w-full h-full object-cover"
                />
              ) : (
                <Disc3 size={24} className="text-white/80 animate-spin" style={{ animationDuration: '9s' }} />
              )}
            </div>
            <div className="min-w-0">
              <div className="text-[11px] font-medium tracking-wide" style={{ color: coverTheme.softHex }}>
                Now Playing
              </div>
              <div className="text-sm font-semibold text-white truncate max-w-[200px] mt-0.5">
                {track.title}
              </div>
              <div className="text-xs text-slate-300/80 truncate max-w-[200px]">
                {track.artist}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
