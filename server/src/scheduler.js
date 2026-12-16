import { runDueRecurring } from './recurring.js';
import { buildDailySummary, reportDay } from './summary.js';
import { localNow } from './time.js';
import { checkQuietBanks } from './quietBank.js';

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
        // Mark the day as sent first: if saving it failed after sending, the summary would repeat every minute.
        await repo.updateSettings({ lastSummaryDate: day });
        try {
          await bot.send(await buildDailySummary(repo, day, { today: date }));
        } catch (e) {
          await repo.updateSettings({ lastSummaryDate: s.lastSummaryDate }).catch(() => {});
          throw e;
        }
        state.lastSummaryError = null;
        log.info(`Daily summary sent for ${day}`);
      }
    } catch (e) {
      state.lastSummaryError = e.message;
      retryAfter = Date.now() + 15 * 60 * 1000;
      log.error('Daily summary failed:', e.message);
    }
    try {
      const s = await repo.getSettings();
      if (bot?.connected && time >= s.summaryTime && await repo.getNote('quietCheckDate') !== date) {
        await repo.setNote('quietCheckDate', date);
        await checkQuietBanks(repo, bot, { now: now().getTime() });
      }
    } catch (e) { log.error('Quiet bank check failed:', e.message); }
    state.lastRun = new Date().toISOString();
  }

  return {
    state,
    tick,
    start() { tick(); timer = setInterval(tick, 60 * 1000); },
    stop() { clearInterval(timer); },
  };
}
