# How to continue this project

This file hands the project to whoever works on it next: you, or a new Claude chat or session.
**Claude: read this whole file first, then README.md.** It sums up everything built and decided so far.

---

## 1. Start a new Claude on this project

Upload `money-tracker.zip` (or connect the GitHub repo, once it exists) and paste this:

> This is my money in/out tracker (React + Vite web app, Node.js + Express API, SQLite, Telegram bot).
> Unzip it and read `CONTINUE.md`, then `README.md`. Run the server tests (`cd server && npm install && npm test`, all should pass) and build the web app (`cd web && npm install && npm run build`) to check everything works before changing anything.
> Rules: keep bank details and bot tokens in environment variables, never in code or chat. Ask me before deploying anywhere or connecting to any real account.
> Next I want: **(write what you want here, for example "Back up and Restore buttons" from the list in CONTINUE.md section 6)**.
> When you finish, give me the updated project as a zip, and update CONTINUE.md.

Best option: put the code on GitHub first (section 7). Then any Claude Code session, on any account, can open the repo directly and push its changes, with no zip files to pass around.

---

## 2. What the app does (all built and tested)

- **Daily money in/out** in USD or KHR (riel), kept apart unless an exchange rate is set in Settings. Each entry has an amount, category, note, date and time. You can edit, delete (with a 5-second Undo), and see day and month totals, spending by category, a daily chart, a comparison with last month, search and filters, and export to CSV.
- **Bank alerts:** reads ABA and ACLEDA alerts forwarded to the Telegram bot, posted by an SMS forwarder to `/api/ingest`, or pasted into the app. It finds the amount, currency, in/out, date, time, payee and transaction ID. Each alert is logged only once (by transaction ID, or by a hash of the text when there's no ID). Anything it can't read waits under **Automations → Bank alerts → Needs a check**. It picks categories by learning from your past fixes, then by keyword rules.
- **Repeat payments:** rent, phone top-up and so on. Each one is added automatically on its schedule, every N days, weeks, months or years. A "31st" in a short month moves to the last day, and days missed while the server was down are filled in. It never adds the same payment twice.
- **Daily summary:** at 00:00 (the default) the Telegram bot sends the whole day that just ended. Any time before 06:00 reports the day before; later times report the same day so far. It's sent once per day. Home shows a "Yesterday's report" card until 12:00 noon.
- **Loans (who borrowed):** tracks money you lent or borrowed, with an optional pay-back date and part or full paybacks. Each one can also be logged as money in or out (category "Loan"). Late loans are flagged and appear in the daily summary. The bot answers `/loans`.
- **Telegram bot commands:** `/today`, `/month`, `/review`, `/loans`, `/help`. It only answers the chat IDs in `TELEGRAM_CHAT_ID`. Before a chat is set, `/start` replies with your chat ID.
- **UI:** built for phones, light and dark, main colour Dodger blue `#1E90FF` (`#4DA8FF` in dark mode). Bottom tabs: Home, History, Loans, Stats, Automations. Settings is the gear button at the top right.
- **Phone preview:** `cd web && npm run build:preview` makes a single HTML page that runs without a server. The API runs inside the page and reuses the server's own code. It was published as a private Claude artifact on the **old** account, which the new account can't open.

## 3. Code map

```
server/                Node 22.13+ (uses built-in node:sqlite), Express 4, ESM
  src/index.js         starts everything: database, Telegram bot (polling), scheduler, web server
  src/start.js         Docker entry: if started as root, gives /data to uid 1000, drops root, imports index.js
  src/config.js        reads env vars; checkConfig() requires APP_TOKEN (≥12 chars) in production
  src/db.js            SQLite schema: entries, alerts, recurring, loans, loan_payments, settings
  src/repo.js          all database queries (async API; the preview has the same API in web/src/local/store.js)
  src/model.js         entry validation, rounding (KHR whole numbers, USD 2 decimals). Browser-safe.
  src/bankAlert.js     alert parser (Khmer digits, day-first dates, AM/PM, payee, transaction ID)
  src/categorize.js    categories + keyword rules + learning from past fixes
  src/alerts.js        ingestAlert / acceptAlert: log, send to review, skip duplicates
  src/recurring.js     repeat schedule math + runDueRecurring
  src/loans.js         loans logic (create/update/delete, paybacks, totals, summary lines). Browser-safe.
  src/summary.js       daily report text + reportDay() (before 06:00 = yesterday)
  src/scheduler.js     every minute: add due repeat payments, send the summary once a day
  src/telegram.js      Telegram Bot API client (fetch), commands, chat allowlist
  src/app.js           all HTTP routes (/api/..., /api/ingest, /telegram/webhook), serves web/dist
  test/*.test.js       29 tests with an in-memory database and a fake Telegram: `npm test`
web/                   React 18 + Vite 8, lucide-react icons, plain CSS (src/styles.css)
  src/App.jsx          tabs, sheets (bottom pop-ups), toasts, undo delete
  src/screens.jsx      Home, History, Stats, Automations (alerts / repeat / summary), Settings
  src/loans.jsx        Loans tab, loan form, loan detail, Home loans card
  src/report.jsx       Home "Yesterday's report" card
  src/forms.jsx        entry form, repeat form       src/detail.jsx   payment details
  src/components.jsx   shared pieces                 src/lib.js       formatting, CSV
  src/api.js           fetch to /api with Bearer APP_TOKEN; preview build uses @local instead
  src/local/           preview only: localApi.js (routes), store.js (claude.ai storage or localStorage)
  vite.config.js       alias @server -> ../server/src; @local -> localApi.js (preview) or none.js (normal)
  scripts/build-preview.mjs   inlines everything into dist-preview/money-tracker-preview.html
Dockerfile             2 stages: build web, then run server; SQLite file in /data
railway.json           Railway: Dockerfile build, /api/health check
docker-compose.yml     run locally with Docker (needs only APP_TOKEN in .env)
DEPLOY-RAILWAY.md      step-by-step Railway + Telegram setup from a phone
TESTING.md             ways to test locally      samples/test-alerts.txt   made-up alerts for testing
```

Rules the code follows (keep them):
- Any server logic the preview needs must stay **browser-safe**: no `node:` imports. Use `globalThis.crypto.randomUUID()`.
  Both the server and `web/src/local/localApi.js` call it. A new route goes in **both** `server/src/app.js` and `localApi.js`.
  A new table needs repo methods in **both** `server/src/repo.js` and `web/src/local/store.js` (the preview saves one document per item: `entry-<id>`, `alert-<id>`, `repeat-<id>`, `loan-<id>`, `settings`).
- Dates are local `YYYY-MM-DD` strings in `APP_TZ` (default Asia/Phnom_Penh). Timestamps are ISO UTC strings.
- Money: KHR is rounded to whole numbers, USD to 2 decimals. The two currencies are never added together without the exchange rate.
- No `alert()` or `confirm()`: delete uses a second tap or an Undo toast.

## 4. Run and test

```bash
cd server && npm install && npm test          # 29 tests, all should pass
cp .env.example .env                          # set APP_TOKEN; Telegram is optional
cd ../web && npm install && npm run build     # builds web/dist, which the server serves
cd ../server && npm start                     # http://localhost:4000 (enter APP_TOKEN)
# development with hot reload: `npm run dev` in server/ and `npm run dev` in web/ (port 5173)
cd web && npm run build:preview               # single-file preview page, no server needed
docker compose up --build                     # or run everything with Docker
```

## 5. Where things stand right now

- [x] All features in section 2, tested: 29/29 server tests pass, and the full flows were checked in a browser at phone size, light and dark.
- [x] Docker image checked the way Railway runs it (volume owned by root, Railway's own `PORT`): the app runs as a non-root user and data survives a restart.
- [ ] **Code is not on GitHub yet.** Next step: you create an empty **private** repo `money-tracker` and the code gets pushed (section 7).
- [ ] **Not deployed yet.** Plan: Railway (follow `DEPLOY-RAILWAY.md`). Needs a Telegram bot from @BotFather. Its token goes only into Railway Variables.
- [ ] Data typed into the phone preview does **not** move to the server. The server starts empty.

## 6. Ideas for next (in suggested order)

1. **Back up and Restore buttons** in Settings: one JSON file with everything. This also moves preview data onto the server.
2. **Tune the alert reader with real alerts.** The ABA and ACLEDA formats were guessed from made-up examples. Paste 3–5 real alerts (with account numbers and names changed) and add them to `server/test/bankAlert.test.js`.
3. **Weekly backup to Telegram:** the bot sends the database file every Sunday.
4. **Monthly budgets** per category, with a warning in the daily report.
5. **Month-end report** on the 1st.
6. **Quick add from Telegram:** messages like `coffee 2.5` or `grab 15000r` become entries.
7. **Loan reminders** on the pay-back date.
8. Retake `screenshots/`: they still show the old purple colours and no Loans tab.

## 7. Put the code on GitHub (recommended before switching)

On github.com, make an empty **private** repo (no README). Then, from the unzipped folder:

```bash
cd money-tracker
git init -b main && git add -A && git commit -m "Money tracker: app, bot, loans, midnight report"
git remote add origin https://github.com/<your-username>/money-tracker.git
git push -u origin main
```

Or ask any Claude Code session that has access to your GitHub to push it. Never commit `.env` or `data/`; `.gitignore` already excludes them.
