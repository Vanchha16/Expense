// Warns once when a bank that normally sends notifications has been silent for a few days,
// because a broken phone filter or switched-off app notifications look exactly like "no payments".
const DAY = 24 * 60 * 60 * 1000;

function asTime(s) {
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : String(s).replace(' ', 'T') + 'Z');
  return Number.isFinite(t) ? t : null;
}

export async function checkQuietBanks(repo, bot, { now = Date.now(), days = 3, minAlerts = 2 } = {}) {
  const sent = [];
  for (const { bank, last, count } of await repo.bankActivity()) {
    const at = asTime(last);
    if (at == null || count < minAlerts || now - at < days * DAY) continue;
    const key = `quietBank:${bank}`;
    if (await repo.getNote(key) === String(last)) continue; // already warned about this silence
    const quiet = Math.floor((now - at) / DAY);
    await repo.setNote(key, last); // mark first so a failed send is not repeated every day
    await bot.send(`🔕 ${bank} has sent nothing for ${quiet} days.\nIf you paid with ${bank} meanwhile, check the iPhone Shortcut and the app's notification settings.`);
    sent.push(bank);
  }
  return sent;
}
