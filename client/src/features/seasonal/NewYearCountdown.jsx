import { useEffect, useState } from 'react';
import { countdownParts, newYearInstant } from './seasonalSchedule.js';

const pad = (n) => String(n).padStart(2, '0');

/**
 * Countdown to 1 Jan 2027 00:00 in the viewer's own time zone. Only this small
 * component re-renders each second; it stops ticking while the tab is hidden.
 * Fixed-width digits, so the numbers never shift the layout.
 */
export function NewYearCountdown({ timeZone, tone = 'light' }) {
  const target = newYearInstant(timeZone);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let id;
    const start = () => {
      clearInterval(id);
      setNow(Date.now());
      if (!document.hidden) id = setInterval(() => setNow(Date.now()), 1000);
    };
    start();
    document.addEventListener('visibilitychange', start);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', start);
    };
  }, []);

  const { hours, minutes, seconds, done } = countdownParts(target, now);
  const dark = tone === 'dark';
  if (done) return <p className="font-extrabold text-[#f3dfae]">Happy New Year!</p>;
  const unit = (value, label) => (
    <div className={`flex flex-col items-center rounded-xl border ${dark ? 'border-[#d9b56c]/30 bg-black/40 px-2 py-1 min-w-[48px]' : 'border-[#d9b56c]/40 bg-black/50 px-3 py-1.5 min-w-[60px]'}`}>
      <span className={`font-extrabold tabular-nums text-[#f3dfae] leading-none ${dark ? 'text-lg' : 'text-2xl'}`}>{pad(value)}</span>
      <span className="text-[10px] font-semibold uppercase tracking-wider text-[#d9b56c]/80 mt-1">{label}</span>
    </div>
  );
  return (
    <div className="flex items-center gap-1.5" role="timer" aria-label={`${hours} hours ${minutes} minutes until 2027`}>
      {unit(hours, 'hrs')}
      <span className="text-[#d9b56c] font-bold" aria-hidden="true">:</span>
      {unit(minutes, 'min')}
      <span className="text-[#d9b56c] font-bold" aria-hidden="true">:</span>
      {unit(seconds, 'sec')}
    </div>
  );
}
