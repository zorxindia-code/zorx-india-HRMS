import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../hooks/useAuth.js';
import {
  currentSeason,
  dateKeyIn,
  effectsDisabled,
  isLowPowerDevice,
  msUntilNextMidnight,
  previewOverride,
  setEffectsDisabled,
  timeZoneForUser,
} from './seasonalSchedule.js';
import './seasonal.css';

const SeasonalContext = createContext({ season: null, effects: false, lowPower: false, timeZone: 'Asia/Kolkata', dateKey: '', setEffects: () => {} });

/**
 * Temporary Christmas / New Year theme (16 Dec 2026 – 1 Jan 2027, see
 * seasonalSchedule.js). Sets `data-season` on <html> for the CSS accents and
 * re-checks at the viewer's local midnight and whenever the tab becomes visible
 * again (a laptop waking from sleep). Outside the dates it renders nothing extra
 * and every seasonal component returns null.
 */
export function SeasonalThemeProvider({ children }) {
  const { user } = useAuth();
  const timeZone = timeZoneForUser(user);
  const read = useCallback(() => {
    const override = previewOverride();
    return { season: currentSeason(timeZone, new Date(), override), dateKey: override?.dateKey || dateKeyIn(timeZone) };
  }, [timeZone]);
  const [state, setState] = useState(read);
  const [effects, setEffectsState] = useState(() => !effectsDisabled());
  const [lowPower] = useState(() => isLowPowerDevice());

  useEffect(() => {
    let timer;
    const refresh = () => setState((prev) => {
      const next = read();
      return prev.season === next.season && prev.dateKey === next.dateKey ? prev : next;
    });
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        refresh();
        schedule();
      }, msUntilNextMidnight(timeZone) + 500);
    };
    const onVisible = () => {
      document.documentElement.toggleAttribute('data-page-hidden', document.hidden);
      if (!document.hidden) {
        refresh();
        schedule(); // timers drift or stop while asleep: re-arm from the real clock
      }
    };
    refresh();
    schedule();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [read, timeZone]);

  const active = Boolean(state.season) && effects;
  useEffect(() => {
    const root = document.documentElement;
    if (active) root.setAttribute('data-season', state.season);
    else root.removeAttribute('data-season');
    root.toggleAttribute('data-season-lowpower', active && lowPower);
    return () => {
      root.removeAttribute('data-season');
      root.removeAttribute('data-season-lowpower');
    };
  }, [active, state.season, lowPower]);

  const setEffects = useCallback((on) => {
    setEffectsDisabled(!on);
    setEffectsState(on);
  }, []);

  const value = useMemo(
    () => ({ season: state.season, dateKey: state.dateKey, effects: active, lowPower, timeZone, setEffects }),
    [state.season, state.dateKey, active, lowPower, timeZone, setEffects]
  );
  return <SeasonalContext.Provider value={value}>{children}</SeasonalContext.Provider>;
}

/**
 * { season, effects, ... }. `season` is set during the dates even when the viewer
 * turned effects off (so the "Show festive theme" pill can appear); decorations
 * check `effects`.
 */
export function useSeason() {
  return useContext(SeasonalContext);
}
