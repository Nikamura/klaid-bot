# Klaid - Media Download Telegram Bot 🎥🤖

Telegram bot written in Node.js for downloading videos and image galleries from the internet and serving them as native media in Telegram. Uses yt-dlp for videos and gallery-dl for image galleries. Ensures privacy as users do not need to visit websites to download content.

![klaid logo](klaid.png)

## Features 🌟

- Supports Telegram groups. (**/dl [URL]** command)
- Original message deletion.
- Converts videos to MP4 automatically.
- Image gallery downloads (Instagram carousels, Reddit galleries, etc.) via gallery-dl.
- Automatic detection — tries video first, falls back to gallery.
- Whitelisting domains for automatic downloading in groups.
- Multiple media downloads from single message.
- Several downloads at once (`KLAID_MAX_CONCURRENT_DOWNLOADS`, 4 by default). On shutdown the bot finishes running downloads first, so give it time, for example `stop_grace_period: 2m` in Docker Compose.

## Installation 🛠️

1. Clone the repository:

   ```bash
   git clone https://github.com/Nikamura/klaid-bot.git
   ```

1. Navigate to the project directory:

   ```bash
   cd klaid-bot/
   ```

1. Install dependencies:

   ```bash
   pnpm install
   ```

1. Set up your environment variables (refer to **.env.example** for required keys).

1. Start the bot:

   ```bash
   pnpm run start
   ```

## Usage 🚀

1. Start chat with Telegram bot.
1. Send bot a video or gallery link.
1. Receive the media!

or

1. Add Telegram bot to your group chat.
1. Send a command **/dl** (or **/download**) [URL] [URL] or a message with whitelisted domains.
1. Receive the video or gallery!
1. **optional** Set `KLAID_STORAGE_CHAT_ID` to a private channel or group the bot can post in. Inline downloads are uploaded there briefly, so inline mode also works for people who never started the bot.
1. **optional** Set `KLAID_BURN_SUBTITLES=true` to draw English subtitles into landscape videos of up to 10 minutes. Automatic captions are used for English speech only, never machine translations. This re-encodes the video, which can take longer than the download.
1. **optional** Make Bot user an _admin_ in your group chat for request message cleanup and for download status and failure notices that only the person who posted the link can see.

## Videos larger than 50 MB 📦

Telegram's own Bot API server accepts uploads of up to 50 MB, so by default Klaid picks the best quality that fits. To send files of up to 2000 MB, run a [local Bot API server](https://core.telegram.org/bots/api#using-a-local-bot-api-server):

1. Get an `api_id` and `api_hash` from <https://my.telegram.org/apps>.

1. Run the server next to the bot, for example with Docker Compose. Don't publish its port to the internet.

   ```yaml
   services:
     telegram-bot-api:
       image: aiogram/telegram-bot-api:10.4
       environment:
         - TELEGRAM_API_ID=${TELEGRAM_API_ID}
         - TELEGRAM_API_HASH=${TELEGRAM_API_HASH}
         - TELEGRAM_LOCAL=1
       volumes:
         - ./telegram-bot-api-data:/var/lib/telegram-bot-api
       restart: unless-stopped
     klaid-bot:
       build: .
       environment:
         - KLAID_TELEGRAM_BOT_TOKEN=${KLAID_TELEGRAM_BOT_TOKEN}
         - KLAID_TELEGRAM_API_ROOT=http://telegram-bot-api:8081
         - KLAID_MAX_FILE_SIZE_MB=500
       stop_grace_period: 2m
       depends_on:
         - telegram-bot-api
       restart: unless-stopped
   ```

1. Stop the bot and log it out of Telegram's server once, then start both services. After logging out, the bot can't return to Telegram's server for 10 minutes.

   ```bash
   curl "https://api.telegram.org/bot<token>/logOut"
   ```

## Security 🔒

Anyone who finds the bot can send it links. It refuses links to private networks, but a website can still redirect there, so run it in its own Docker network. The image runs as an unprivileged user; you can lock it down further in Docker Compose:

```yaml
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
```

Rebuild the image regularly (`docker compose build --pull`): sites change often, and a rebuild fetches the newest yt-dlp.

## Contributing 🤝

Pull requests are welcome. For major changes, please open an issue first to discuss what you would like to change.

## License 📝

This project is open-source and available under the MIT License.

## Credits ❤️

Built with passion by [Karolis Mazukna](https://github.com/nikamura).
