import { useSeason } from './SeasonalThemeProvider.jsx';

// Pure SVG + CSS (styles in seasonal.css): no images, no animation library, no
// JS animation loop. Every layer is aria-hidden and pointer-events: none.

const BULB_COLORS = ['#c8323c', '#d9b56c', '#2d7a55', '#e9eef4'];
const BULBS = 14;

/** A thin string of twinkling lights along the top edge of a header card. */
export function ChristmasLights() {
  return (
    <svg className="season-lights" viewBox="0 0 280 22" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0 4 Q 10 12 20 4 T 40 4 T 60 4 T 80 4 T 100 4 T 120 4 T 140 4 T 160 4 T 180 4 T 200 4 T 220 4 T 240 4 T 260 4 T 280 4" fill="none" stroke="#3b3f45" strokeWidth="1" />
      {Array.from({ length: BULBS }, (_, i) => {
        const x = 10 + i * 20;
        return (
          <g key={i}>
            <rect x={x - 1.2} y="7" width="2.4" height="2.5" fill="#6b7078" />
            <ellipse
              className="season-bulb season-anim"
              cx={x}
              cy="13"
              rx="2.6"
              ry="3.6"
              fill={BULB_COLORS[i % BULB_COLORS.length]}
              style={{ animationDelay: `${(i % 5) * 0.45}s` }}
            />
          </g>
        );
      })}
    </svg>
  );
}

// Fixed positions (not random): identical on every render, so no layout work.
const FLAKES = [
  [6, 0, 3, 9], [14, 2.4, 2, 11], [23, 1.1, 4, 10], [31, 3.6, 2, 12], [40, 0.6, 3, 9.5],
  [48, 2.9, 2, 11.5], [57, 1.7, 3, 10.5], [65, 4.2, 2, 12.5], [73, 0.3, 4, 9], [81, 2.2, 2, 11],
  [89, 3.3, 3, 10], [95, 1.4, 2, 12],
];

/** Light snowfall confined to the decorated card (its parent clips it). */
export function Snowfall() {
  return (
    <div className="season-snowfield" aria-hidden="true">
      {FLAKES.map(([left, delay, size, duration], i) => (
        <span
          key={i}
          className="season-snow season-anim"
          style={{ left: `${left}%`, width: size, height: size, animationDelay: `${delay}s`, animationDuration: `${duration}s` }}
        />
      ))}
    </div>
  );
}

/** Small tree for the greeting card. */
export function ChristmasTree({ size = 40, className = '' }) {
  return (
    <svg width={size} height={size * 1.15} viewBox="0 0 40 46" className={className} aria-hidden="true">
      <path d="M20 2 L22 6.5 L27 7 L23.2 10 L24.4 15 L20 12.4 L15.6 15 L16.8 10 L13 7 L18 6.5 Z" fill="#d9b56c" />
      <path d="M20 10 L31 24 H25 L34 36 H6 L15 24 H9 Z" fill="#1f5c3f" />
      <path d="M20 10 L31 24 H25 L34 36 H20 Z" fill="#174631" />
      <rect x="17" y="36" width="6" height="7" rx="1" fill="#6b4a2b" />
      <circle cx="16" cy="22" r="1.6" fill="#c8323c" />
      <circle cx="24.5" cy="28" r="1.6" fill="#d9b56c" />
      <circle cx="13" cy="32" r="1.6" fill="#d9b56c" />
      <circle cx="27" cy="33" r="1.6" fill="#c8323c" />
      <circle cx="20" cy="18" r="1.3" fill="#e9eef4" />
    </svg>
  );
}

/** Santa hat resting on the top-left of the ZORX logo (Christmas only). */
export function SeasonalLogoHat({ className = '' }) {
  const { season, effects } = useSeason();
  if (season !== 'christmas' || !effects) return null;
  return (
    <svg width="26" height="22" viewBox="0 0 26 22" className={`season-hat ${className}`} aria-hidden="true">
      <path d="M3 17 C 6 6, 14 1, 21 4 C 18 7, 18 11, 19 17 Z" fill="#c8323c" />
      <path d="M21 4 C 23 5, 24 7, 23.5 9" fill="none" stroke="#c8323c" strokeWidth="2" strokeLinecap="round" />
      <circle cx="23.5" cy="10" r="2.4" fill="#f4f4f4" />
      <rect x="1" y="15.5" width="20" height="5" rx="2.5" fill="#f4f4f4" />
    </svg>
  );
}

const SPARKLES = [
  [8, 22, 0], [18, 70, 0.8], [30, 35, 1.6], [46, 12, 0.4], [58, 64, 1.2], [70, 28, 2], [82, 58, 0.6], [92, 18, 1.4],
];
const BURSTS = [
  [14, 30, 0], [78, 26, 1.6], [52, 18, 3.1],
];

/**
 * Header-card background layer for the current season. Christmas: lights and
 * snow. New Year's Eve: sparkles and three small fireworks. 1 Jan: static gold
 * glints only (the one-time celebration is CelebrationEffect).
 */
export function SeasonHeaderDecor({ tone = 'light' }) {
  const { season, effects } = useSeason();
  if (!season || !effects) return null;
  return (
    <div className={`season-decor ${tone === 'dark' ? 'is-dark' : ''} pointer-events-none absolute inset-0 -z-10 overflow-hidden rounded-[inherit]`} aria-hidden="true">
      {season === 'christmas' && (
        <>
          <ChristmasLights />
          <Snowfall />
        </>
      )}
      {season === 'newYearsEve' && (
        <>
          {SPARKLES.map(([left, top, delay], i) => (
            <span key={i} className="season-sparkle season-anim" style={{ left: `${left}%`, top: `${top}%`, animationDelay: `${delay}s` }} />
          ))}
          {BURSTS.map(([left, top, delay], i) => (
            <span key={`b${i}`} className="season-firework season-anim" style={{ left: `${left}%`, top: `${top}%`, animationDelay: `${delay}s` }} />
          ))}
        </>
      )}
      {season === 'newYear' && SPARKLES.slice(0, 5).map(([left, top], i) => (
        <span key={i} className="season-glint" style={{ left: `${left}%`, top: `${top}%` }} />
      ))}
    </div>
  );
}
