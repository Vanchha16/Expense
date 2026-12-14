# Put it on Railway (from your phone)

About 15 minutes. You need: this code in a GitHub repository, a Railway account, and Telegram.
Secrets (the bot token and your access code) go only into Railway's **Variables**. Never put them in the code or send them in a chat.

## 1. Make the Telegram bot

1. In Telegram, open **@BotFather** and send `/newbot`.
2. Give it a name (for example *My Money*) and a username that ends in `bot` (for example `mymoney_kh_bot`).
3. BotFather replies with a **token** that looks like `123456789:AAE...`. Keep that message; you paste the token into Railway in step 3.
   Anyone with the token can control the bot. If it ever leaks, send `/revoke` to BotFather to get a new one.

## 2. Create the Railway project

1. Go to **railway.com** and sign in with GitHub.
2. **New Project → Deploy from GitHub repo**, and pick `money-tracker`. If it isn't listed, tap *Configure GitHub App* and give Railway access to that repository.
3. Railway finds the `Dockerfile` and `railway.json` and starts building. The first build fails or keeps restarting until step 3 is done. That's expected.

## 3. Add the variables

Open the service, go to **Variables**, and add:

| Name | Value |
|---|---|
| `APP_TOKEN` | Your access code for the app: at least 12 characters and hard to guess, for example four random words. You type it once on each phone. |
| `TELEGRAM_BOT_TOKEN` | The token from BotFather |
| `APP_TZ` | `Asia/Phnom_Penh` (this is already the default) |

Leave `TELEGRAM_CHAT_ID` out for now. You get it in step 6.

## 4. Add a volume, so your data is kept

The database is one file. Without a volume it's wiped on every deploy.

1. On the project canvas tap **+ (Create) → Volume** and attach it to the money-tracker service. (You can also right-click or long-press the service and choose *Attach volume*.)
2. Set the **mount path** to `/data`.

## 5. Give it a web address

Service → **Settings → Networking → Generate Domain**. You get an address like `money-tracker-production.up.railway.app`.
Open it on your phone and enter your `APP_TOKEN`. To use it like an app, open your browser's share menu and choose **Add to Home Screen**.

## 6. Connect your Telegram chat

1. Open your new bot in Telegram and send `/start`.
2. It replies with your chat id, something like `Put TELEGRAM_CHAT_ID=123456789 ...`. Only the number matters.
3. In Railway **Variables**, add `TELEGRAM_CHAT_ID` with that number. Railway restarts the app.
4. Send `/start` again. You should now get the help message. Try `/today` and `/loans`.

From now on the bot only answers your chat. Messages from anyone else are ignored.

## 7. Check the midnight report

In the app: **Automations → Summary**. The Telegram line should say connected, and the time should be **Midnight · 00:00**.
Tap **Send it now** to get a test report right away. After that it comes by itself every night at 00:00 (Phnom Penh time) with the whole day that just ended.

## Good to know

- **Forward bank alerts** from ABA or ACLEDA to your bot and they're logged automatically. Anything it can't read waits under *Automations → Bank alerts*.
- **Updates:** when new code is pushed to the GitHub repository, Railway rebuilds and redeploys by itself. Your data on the volume stays.
- **Backups:** the whole database is `/data/money.db` on the volume. You can also export CSV from Settings in the app.
- **Cost:** Railway runs this on its paid usage plan after the trial. A small app like this is usually around the plan's minimum; check Railway's pricing page for the current numbers.
- **Data from the phone preview** inside Claude does not move over automatically. The server starts empty.
- **If something is wrong:** Railway → service → **Deployments → View logs**. The first lines say whether the database and Telegram started. `/api/health` on your address should show `{"ok":true}`.
