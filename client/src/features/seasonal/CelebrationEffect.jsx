import { useEffect, useState } from 'react';
import { useSeason } from './SeasonalThemeProvider.jsx';
import { markCelebrated, shouldCelebrate } from './seasonalSchedule.js';

const COLORS = ['#d9b56c', '#f3dfae', '#c8323c', '#4881ff', '#e9eef4', '#b8934a'];
// Fixed pieces (no randomness at render): left %, delay s, duration s, size px, drift px.
const PIECES = Array.from({ length: 36 }, (_, i) => ({
  left: (i * 37) % 100,
  delay: ((i * 7) % 10) / 10,
  duration: 2.4 + ((i * 13) % 10) / 10,
  size: 6 + (i % 4),
  drift: ((i % 7) - 3) * 18,
  color: COLORS[i % COLORS.length],
  round: i % 3 === 0,
}));

/**
 * One short confetti burst on 1 Jan 2027, the first time that day this browser
 * opens a dashboard. Mounted once per layout (so route changes never replay it).
 * Skipped under reduced motion, on low-power devices and when effects are off.
 * Fixed overlay with pointer-events: none: never blocks clicks or scrolling.
 */
export function CelebrationEffect() {
  const { season, effects, lowPower, dateKey } = useSeason();
  const [play, setPlay] = useState(false);

  useEffect(() => {
    if (season !== 'newYear' || !effects || lowPower) return undefined;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined;
    if (!shouldCelebrate(dateKey)) return undefined;
    markCelebrated(dateKey); // before playing: a refresh mid-show never replays
    setPlay(true);
    return undefined;
  }, [season, effects, lowPower, dateKey]);

  useEffect(() => {
    if (!play) return undefined;
    const t = setTimeout(() => setPlay(false), 4200); // then unmount the layer entirely
    return () => clearTimeout(t);
  }, [play]);

  if (!play) return null;
  return (
    <div className="season-confetti-layer" aria-hidden="true">
      {PIECES.map((p, i) => (
        <span
          key={i}
          className="season-confetti season-anim"
          style={{
            left: `${p.left}%`,
            width: p.size,
            height: p.round ? p.size : p.size * 0.45,
            borderRadius: p.round ? '50%' : 1,
            background: p.color,
            animationDelay: `${p.delay}s`,
            animationDuration: `${p.duration}s`,
            '--drift': `${p.drift}px`,
          }}
        />
      ))}
    </div>
  );
}
