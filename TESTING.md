# Testing on your own computer

These steps need no bank account and no Telegram. Everything stays on your computer.

## 1. Start it

**Option A: Docker (easiest).** Install Docker Desktop, then open a terminal in this folder:

```bash
cp server/.env.example .env
```

Open `.env` and set:

```
APP_TOKEN=pick-any-long-code-123
```

Then start it:

```bash
docker compose up --build
```

The first start takes a few minutes. Then open **http://localhost:4000** and sign in with your `APP_TOKEN`.

To stop it, press Ctrl+C. Your data is kept in a Docker volume; `docker compose down -v` deletes it.

**Option B: just Node.js** (22.13 or newer, no Docker or database needed):

```bash
cd server
cp .env.example .env              # set APP_TOKEN
npm install
cd ../web && npm install && npm run build
cd ../server && npm start         # open http://localhost:4000
```

Your data is saved in `server/data/money.db`. Delete that file to start again from empty.

**On your phone:** while it runs on your computer, open `http://<your computer's local IP>:4000` on a phone connected to the same Wi-Fi.

## 2. Try each part

| What | How |
|---|---|
| Add, edit, delete | Tap **+**, add a payment. Tap it to see its details, then Edit or Delete, and use Undo on the message that appears. |
| USD and riel | Add one payment in each. They stay separate until you set an exchange rate in **Settings**; then **Stats** also shows a USD total. |
| Bank alerts | **Automations → Bank alerts → Paste an alert.** Use the examples in `samples/test-alerts.txt`. Numbers 1–5 log straight away; 6 and 7 go to **Needs a check**, where you fix them and tap **Log it**. Paste the same alert twice: it is logged only once. |
| Review everything | Turn off **Log readable alerts straight away**. Every alert then waits for you. |
| Repeat payments | **Automations → Repeat → Add.** Set the first payment to today: it appears under **Today** on Home straight away. A future date shows under **Coming up**. |
| Daily summary | **Automations → Summary** shows a preview of today's message. Sending needs Telegram (step 3). |
| Stats | **Stats** shows month totals, the daily chart (tap a bar), the comparison with last month, and categories. |
| Export | **Settings → Download CSV**, then open it in Excel or Google Sheets. |

**SMS forwarding test** (set `INGEST_TOKEN=some-code` in `.env` and restart first):

```bash
curl -X POST http://localhost:4000/api/ingest -H "X-Ingest-Token: some-code" \
  -H "Content-Type: application/json" \
  -d '{"text":"ACLEDA Bank: Your account 0001-xxxx-1234 has been debited USD 15.00 on 13/12/2026 14:22. Ref: FT2634712345"}'
```

## 3. Optional: test with your own Telegram bot

This uses your real Telegram account, so do it only when you're ready. The token stays in your `.env` file.

1. In Telegram, message **@BotFather** and send `/newbot`. Copy the token it gives you into `.env` as `TELEGRAM_BOT_TOKEN`.
2. Restart. Open your bot, send `/start`, and it replies with your chat id. Put that in `.env` as `TELEGRAM_CHAT_ID` and restart again.
3. Forward an ABA or ACLEDA alert to the bot, or send it one of the sample texts. It replies with what it logged.
4. Try `/today`, `/month` and `/review`. In **Automations → Summary**, tap **Send it now**.

Polling mode works on your own computer with no public address needed. The bot only works while the app is running, though, so for the midnight summary every day it needs to run on a server that's always on.

## 4. Automated tests (for developers)

```bash
cd server && npm install && npm test
```

These use a throwaway in-memory database, so there's nothing to set up.
