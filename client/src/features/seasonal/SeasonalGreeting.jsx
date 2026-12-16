import { Sparkles, X } from 'lucide-react';
import { useSeason } from './SeasonalThemeProvider.jsx';
import { ChristmasTree } from './ChristmasDecorations.jsx';
import { NewYearCountdown } from './NewYearCountdown.jsx';

const COPY = {
  christmas: { title: 'Merry Christmas!', text: 'Wishing the ZORX family a joyful festive season.' },
  newYearsEve: { title: 'New Year. New Possibilities.', text: 'Counting down to 2027 together.' },
  newYear: { title: 'Happy New Year 2027!', text: "Here's to another year of creating together." },
};

const SURFACE = {
  christmas: 'bg-gradient-to-r from-[#0f1f17] via-[#163527] to-[#1f4a35] border-[#d9b56c]/40',
  newYearsEve: 'bg-gradient-to-r from-black via-[#16130d] to-[#2a2214] border-[#d9b56c]/45',
  newYear: 'bg-gradient-to-r from-black via-[#16130d] to-[#2a2214] border-[#d9b56c]/45',
};

/**
 * The festive greeting card (dashboards, login). `tone="dark"` for the phone
 * shell; `compact` drops the countdown and the large 2027 (login card).
 * While the viewer has turned effects off, a small pill offers to turn them back on.
 * Renders nothing outside 16 Dec 2026 – 1 Jan 2027.
 */
export function SeasonalGreeting({ tone = 'light', compact = false, className = '' }) {
  const { season, effects, setEffects, timeZone } = useSeason();
  if (!season) return null;
  const dark = tone === 'dark';

  if (!effects) {
    if (compact) return null;
    return (
      <button
        type="button"
        onClick={() => setEffects(true)}
        className={`inline-flex items-center gap-1.5 self-start rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
          dark ? 'border-zm-border text-zm-muted hover:text-zm-text' : 'border-slate-200 bg-white text-slate-500 hover:text-slate-800'
        } ${className}`}
      >
        <Sparkles size={14} aria-hidden="true" /> Show festive theme
      </button>
    );
  }

  const { title, text } = COPY[season];
  const big2027 = season !== 'christmas' && !compact;
  return (
    <section
      aria-label="Season's greetings"
      className={`relative overflow-hidden rounded-2xl border flex flex-wrap items-center ${SURFACE[season]} ${
        compact ? 'gap-2.5 px-3 py-2.5' : dark ? 'gap-3 px-3 py-3' : 'gap-4 px-4 sm:px-5 py-3.5 shadow-sm'
      } ${className}`}
    >
      <span aria-hidden="true" className="pointer-events-none absolute -right-8 -top-12 w-36 h-36 rounded-full bg-[#d9b56c]/10" />
      {season === 'christmas' && <ChristmasTree size={compact ? 26 : dark ? 30 : 40} className="shrink-0" />}
      {big2027 && (
        <span className={`season-2027 shrink-0 font-black leading-none tracking-tight ${dark ? 'text-3xl' : 'text-4xl sm:text-5xl'}`} aria-hidden="true">
          2027
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className={`font-extrabold text-[#f3dfae] leading-tight ${compact || dark ? 'text-sm' : 'text-base sm:text-lg'}`}>{title}</p>
        <p className={`text-[#e3e8e4] leading-snug ${compact || dark ? 'text-[11px]' : 'text-xs sm:text-sm mt-0.5'}`}>{text}</p>
      </div>
      {season === 'newYearsEve' && !compact && (
        // Phones: its own full-width row (order-last), so it never squeezes the text.
        <div className={dark ? 'order-last basis-full flex justify-center' : 'hidden sm:block shrink-0'}>
          <NewYearCountdown timeZone={timeZone} tone={tone} />
        </div>
      )}
      {!compact && (
        <button
          type="button"
          onClick={() => setEffects(false)}
          aria-label="Turn off festive effects"
          title="Turn off festive effects"
          className="relative shrink-0 w-9 h-9 -mr-1 rounded-full flex items-center justify-center text-[#e3e8e4]/70 hover:text-white hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#d9b56c]"
        >
          <X size={16} aria-hidden="true" />
        </button>
      )}
    </section>
  );
}
