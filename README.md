# Money in and out

A personal tracker for daily money in and out, in USD and riel, built for a phone. It adds three automations:

1. **Bank alerts**: forward ABA or ACLEDA payment alerts to your Telegram bot, send SMS alerts from a forwarding app, or paste them in. The app reads the amount, currency, direction, date and time, the other party and the transaction id. Alerts it can't read fully wait in **Automations → Bank alerts** for you to check.
2. **Repeat payments**: rent, phone top-up, salary and so on are added on their dates automatically: daily, weekly, monthly or yearly, every N periods, with an optional end date.
3. **Daily summary**: once a day the bot sends you the day's money in and out, top spending, the month so far, loans that are due and any alerts waiting for review. By default it goes out at 00:00 with the whole day that just ended, so it's waiting for you in the morning. Any time before 06:00 works this way; a later time (for example 21:00) reports that same day so far.

It keeps everything the old version had: in/out entries with amount, USD or riel kept apart unless you set an exchange rate, category, note, edit and delete (with undo), day and month totals, spending by category, and CSV export.

```
web/      React (Vite) app, mobile first, light and dark themes
server/   Node.js (Express) API + Telegram bot + scheduler, SQLite
```

**Continuing the project:** see [CONTINUE.md](CONTINUE.md).

**Put it online:** use Supabase and Vercel for the tracker, or see [DEPLOY-RAILWAY.md](DEPLOY-RAILWAY.md) for the Node server.

## Supabase backend

Apply the migrations in `supabase/migrations/` to a dedicated Supabase project. Set `APP_TOKEN` as an Edge Function secret and deploy `expense-api` using `supabase functions deploy expense-api --project-ref <project-ref> --use-api` from the repository root. The function uses the built-in `SUPABASE_DB_URL` and stores the tracker data in a private PostgreSQL schema. Sign into the web app with `APP_TOKEN`.

### Private accounts

Push the Supabase Auth configuration to turn off public signup. In **Authentication → Users**, manually create users with **Auto Confirm User** enabled. For username `example-user`, use `example-user@expense-login.example.com` as the internal email and set a temporary password of at least 12 characters. Usernames use lowercase letters, digits, hyphens, and underscores, with a letter or digit at each end. Share the username and temporary password privately. The user can set a new password in **Settings → Account**. If they forget it, an administrator can set a new temporary password in Supabase.

After deploying the account-aware frontend and function, run `SELECT expense_accounts.activate('<confirmed-owner-uuid>');` as the database owner. This one-time operation copies the existing shared ledger to the owner account and switches the hosted tracker to username login. Each account then has separate entries, alerts, recurring payments, loans, settings, and JSON backups. Telegram and SMS forwarding are configured for the owner account. The local Node server still uses its access code.

`GET /api/auth/config` reports the current login mode. In account mode the app sends the signed Supabase access token as the bearer credential. Review the tenant-isolation check in [supabase/checks/expense_accounts.sql](supabase/checks/expense_accounts.sql).

For scheduled repeat payments and summaries, set an `EXPENSE_CRON_SECRET` in the function and call `expense_private.configure_automation(function_url, cron_secret)` as the database owner with that same secret. The database stores the URL and secret in Vault. To enable Telegram, also configure the bot and webhook variables from [server/.env.example](server/.env.example). The hosted tracker includes backup and restore. Run the Node server for meeting recording and transcription.

## Vercel frontend

Run the Expense backend with persistent storage first. Set the Vercel project's **Root Directory** to `web` and set `EXPENSE_API_BASE_URL` for Preview and Production. Use the backend's HTTPS URL without `/api` or a trailing slash. For an Edge Function, include its function path in the base URL. Leave `VITE_API_URL` unset on Vercel so the browser uses the same-origin proxy in [web/vercel.ts](web/vercel.ts).

Vercel serves the web app and forwards `/api/*` and `/telegram/webhook` to the backend. For Supabase, use `https://<project-ref>.supabase.co/functions/v1/expense-api` as the base URL.

## Run it locally

You only need **Node.js 22.13 or newer**. The database is SQLite, built into Node, so there's no database server to install. All data is kept in one file, `server/data/money.db`, which is created on first start.

```bash
# 1. API
cd server
cp .env.example .env        # set APP_TOKEN at least
npm install
npm run dev                 # http://localhost:4000

# 2. web app (in another terminal)
cd web
npm install
npm run dev                 # http://localhost:5173, sign in with your APP_TOKEN
```

To run as one process, run `npm run build` in `web/`. The API then serves the built app at http://localhost:4000.

With Docker: copy `server/.env.example` to `.env` in the project root, set `APP_TOKEN`, then run `docker compose up --build`. The database file is kept in a Docker volume called `data`.

Download a JSON backup with **Settings → Back up**. To move data from the preview, download the backup from the preview that can open your saved data, then choose **Settings → Restore backup** in the server app. Select the file and confirm **Replace data**. The restore replaces existing tracker data and user settings, so export a backup from the destination first if you need to keep it. The JSON includes entries, bank alerts, repeat payments, loans and paybacks, and app preferences. Server credentials stay in the server environment.

For a database-level backup, use `sqlite3 data/money.db ".backup backup.db"` with the app running, or stop the app and copy `money.db`.

## Meeting transcriber (Khmer and English)

**Meetings** (the mic button in the top bar) records a meeting and shows every phrase in Khmer and English side by side. You can also upload a recording afterwards.

- Live recording uses Azure AI Speech (km-KH and en-US, switching language mid-meeting). The browser streams audio straight to Azure with a 10-minute token from your server, so the key never reaches the browser.
- Each final phrase is posted to the server, translated to the other language (Azure Translator by default, Google Cloud Translation with `TRANSLATOR=google`), and saved with speaker, time, spoken language, Khmer and English text. Failed translations are retried 3 times, then marked with a **Retry** button.
- Click any cell to edit it. Editing the spoken side translates the other side again.
- The raw audio is kept in `AUDIO_DIR/<meeting id>/`. Deleting a meeting deletes its folder.
- Export a meeting as TXT, DOCX or SRT (Khmer line, then English line).
- Uploads need `ffmpeg` on the server (already in the Docker image).

Setup: create an Azure AI Speech resource (Southeast Asia region keeps audio close) and set `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION` and, if separate, `AZURE_TRANSLATOR_KEY`. See `server/.env.example`. The browser needs HTTPS (or localhost) to use the microphone.

Notes: this app has one shared access code, so meetings are not per-user. Meetings are not part of the JSON backup, so back up `money.db` and the audio folder together. Tell people before you press Record: it records their voices and sends them to Azure.

## Configuration

All secrets live in environment variables (`.env`, which git ignores). None are in the code.

| Variable | What it is |
|---|---|
| `APP_TOKEN` | Access code for the web app. Required in production. Generate one: `node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"` |
| `INGEST_TOKEN` | Optional, separate token for SMS-forwarder apps posting to `/api/ingest` |
| `DB_PATH` | Where the SQLite file lives. Default `data/money.db` in the server folder |
| `APP_TZ` | Time zone for dates, the schedule and the summary. Default `Asia/Phnom_Penh` |
| `TELEGRAM_BOT_TOKEN` | Your bot's token from @BotFather |
| `TELEGRAM_CHAT_ID` | Your chat id. Only these chats are served (comma-separate several) |
| `TELEGRAM_MODE` | `polling` (default, needs no public URL), `webhook`, or `off` |
| `TELEGRAM_WEBHOOK_SECRET` | Webhook mode only |
| `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION` | Meeting transcriber speech-to-text (region default `southeastasia`) |
| `TRANSLATOR`, `AZURE_TRANSLATOR_KEY`, `AZURE_TRANSLATOR_REGION`, `GOOGLE_TRANSLATE_API_KEY` | Khmer and English translation: `azure` (default) or `google` |
| `AUDIO_DIR` | Where meeting audio is stored. Default `data/audio` in the server folder |
| `CORS_ORIGIN` | Only if the web app is hosted on a different domain from the API (then build the web app with `VITE_API_URL=https://your-api`) |

Exchange rate, default currency, auto-logging alerts, and the summary time and on/off switch are set in the app.

## Connecting Telegram

1. In Telegram, ask **@BotFather** for a new bot (`/newbot`) and put its token in `TELEGRAM_BOT_TOKEN`.
2. Start the server, open your bot and send `/start`. While no chat id is set, the bot replies with your chat id. Put it in `TELEGRAM_CHAT_ID` and restart.
3. Forward any ABA or ACLEDA alert to the bot. It replies with what it logged, or says the alert is waiting for review.
   Send `/start` (or `/menu`) for a summary message with buttons: Today, This week, This month, Earlier month, Review, Loans. Tapping a button updates that same message, and a new `/start` deletes the previous menu, so the chat stays tidy. Typed `/today`, `/month`, `/review`, `/loans` open the menu on that view.

**Quick add**: type a payment to the bot, like `2.5 coffee`, `15000 lunch` (whole numbers from 1,000 up are riel; add `$` or `៛` to be explicit) or `+300 salary` (a leading `+` means money in). It picks a category from the words, adds the entry for today, and replies with an **Undo** button.

**Receipt PDFs** work too: in the Wing, ABA or ACLEDA app tap **Share** on a transfer receipt, choose Telegram, then your bot. It reads the PDF's text and logs it like a forwarded alert. Scanned or picture-only receipts can't be read.

**Wing account statements:** send the original PDF to the bot. When the rows match the statement's debit and credit totals, Expense saves them under **Automations → Alerts → Needs a check**. Select rows and choose **Approve selected**, or use **Approve all ready** to add every fully read row across all pages. Open any alert that needs a correction to review it individually. Resending a statement skips rows already processed from a Wing statement.

The bot can't read your bank's own Telegram chat directly, because Telegram doesn't let bots see other chats or other bots' messages. **Forwarding** is the reliable way in. On a phone: long-press the alert, then Forward.

**Webhook mode** (optional, when the server has a public HTTPS URL): set `TELEGRAM_MODE=webhook` and `TELEGRAM_WEBHOOK_SECRET`, then register the webhook once:
`curl "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" -d url=https://YOUR-DOMAIN/telegram/webhook -d secret_token=$TELEGRAM_WEBHOOK_SECRET`

## Forwarding SMS alerts

Any SMS-forwarder app (Android) or iOS Shortcut that can make an HTTP POST works:

```
POST https://YOUR-DOMAIN/api/ingest
X-Ingest-Token: <INGEST_TOKEN>        (or ?token=<INGEST_TOKEN> if the app can't set headers)
Content-Type: application/json
{"text": "<the SMS text>"}
```

Plain-text bodies and the `message`, `body` and `msg` field names are accepted too.

For a bank app notification in iPhone Shortcuts, add a JSON Text field named `bank` with `Wing`, `ABA`, or `ACLEDA` as its value. Set `text` to the notification title and body, and set `channel` to `paste` to skip Telegram confirmations. Expense uses `bank` to identify the source and reads the amount and direction from `text`. Shortcuts that already put the source bank on the first line can keep sending that format.

For alerts without a bank reference, insert **Format Date** before **Get Contents of URL**. Use **Notification → Date** as the input and the custom format `yyyy-MM-dd'T'HH:mm:ss.SSSXXXXX`. Add a JSON Text field `notificationAt` whose value is the **Formatted Date** output. For example, `2026-12-15T14:25:01.123+07:00` identifies the original notification. Expense uses this time with the bank and alert text to recognize retries, and accepts later notifications with identical wording. A bank transaction reference takes precedence when present. Requests without `notificationAt` use the existing text-based duplicate check when there is no bank reference.

Imports using the default SMS channel send a confirmation if the Telegram bot is connected. Duplicates stay quiet.

## How alerts are read

`server/src/bankAlert.js` doesn't depend on one exact message template. It looks for:

- **One amount with a currency** (`$`, `USD`, `KHR`, `៛`, riel). Balances, fees and limits are ignored. Two different amounts → review.
- **Direction words**: *received, credited, paid by, from … to your account* → in; *paid to, you paid, debited, transferred to, withdrawal, purchase, top up* → out. A few Khmer words are included, and Khmer digits are converted. No direction, or conflicting words → review.
- **Date and time** in the usual formats (`13/12/2026`, `13-Dec-2026`, `Dec 13, 09:41 AM`, `2026-12-13 14:22`). If the alert has none, the time the message was originally sent is used.
- **The other party** (*paid by X*, *to X*, *from X*), which is used for the category and saved as the note.
- **Transaction id** (*Trx. ID*, *Ref*). The same alert sent twice is logged only once.

Categories: an alert from a payee you've categorized before gets the same category, so correcting one teaches it. Otherwise simple keyword rules apply (Grab → Transport, Cellcard/Smart/Metfone → Phone and internet, and so on), and anything else is set to **Transfer**.

**Important:** the sample alerts in `server/test/bankAlert.test.js` were written to *resemble* ABA and ACLEDA alerts. They are not copies of real ones. Paste a few of your real alerts into **Automations → Paste an alert** first, with **Log readable alerts straight away** switched off, to check how they're read. Then add redacted copies as test cases if any wording needs tuning.

## Repeat payments

- A new repeat payment starts from today. Earlier dates are not filled in.
- If the server was off for a while, missed dates are added with their own dates when it comes back. Each date is added only once.
- Monthly payments on the 29th–31st fall on the last day in shorter months.
- Pausing stops new entries. Deleting a repeat payment keeps the entries it already added.

## Loans (who borrowed)

The Loans tab keeps track of money you lent (they owe you) and money you borrowed (you owe them).
Add the person, amount, date and an optional pay-back date. Record paybacks as they come, in parts or all at once.
Lending and paybacks can also be logged as money in or out (category "Loan"), so your daily totals stay right;
deleting a loan removes those payments too. Loans past their pay-back date are flagged in the app and listed in the
daily summary, and the Telegram bot answers `/loans` with who owes who.

## Phone preview (no server)

`cd web && npm run build:preview` makes one self-contained file, `web/dist-preview/money-tracker-preview.html`.
It runs the same parser, repeat and summary code inside the page, so you can try the app without the server.
Telegram, SMS forwarding and sending the summary need the real server.

## Tests

```bash
cd server
npm test        # uses a throwaway in-memory database; nothing to set up
```

The tests cover the alert parser, the API (auth, entries, alerts, review, SMS ingest), the repeat-payment schedule, the summary, the scheduler, and the Telegram bot with a fake Telegram API.

## Security notes

- Every API call needs `APP_TOKEN`. The server refuses to start in production without it.
- The bot ignores every chat not listed in `TELEGRAM_CHAT_ID`.
- Run it behind HTTPS when it's on the internet (any reverse proxy, such as Nginx or Caddy).
- The app never asks for or stores bank login details. It only reads the alert text you send it.
