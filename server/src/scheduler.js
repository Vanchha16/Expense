import { runDueRecurring } from './recurring.js';
import { buildDailySummary, reportDay } from './summary.js';
import { localNow } from './time.js';

// One tick a minute: add due repeat payments, then send the daily summary once its time has passed.
export function createScheduler({ repo, bot, tz, log = console, now = () => new Date() }) {
  let timer = null, retryAfter = 0;
  const state = { lastRun: null, lastSummaryError: null };

  async function tick() {
    const { date, time } = localNow(tz, now());
    try {
      const added = await runDueRecurring(repo, date);
      if (added.length) log.info(`Added ${added.length} repeat payment(s)`);
    } catch (e) { log.error('Repeat payments failed:', e.message); }

    try {
      const s = await repo.getSettings();
      const day = reportDay(s.summaryTime, date);
      if (s.summaryEnabled && bot?.connected && time >= s.summaryTime && s.lastSummaryDate < day && Date.now() >= retryAfter) {
        await bot.send(await buildDailySummary(repo, day, { today: date }));
        await repo.updateSettings({ lastSummaryDate: day });
        state.lastSummaryError = null;
        log.info(`Daily summary sent for ${day}`);
      }
    } catch (e) {
      state.lastSummaryError = e.message;
      retryAfter = Date.now() + 15 * 60 * 1000;
      log.error('Daily summary failed:', e.message);
    }
    state.lastRun = new Date().toISOString();
  }

  return {
    state,
    tick,
    start() { tick(); timer = setInterval(tick, 60 * 1000); },
    stop() { clearInterval(timer); },
  };
}
