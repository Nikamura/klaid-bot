# AGENTS.md

This file provides guidance to Codex (Codex.ai/code) when working with code in this repository.

## Project Overview

Klaid is a Telegram bot that automatically downloads videos from URLs shared in chat messages. It uses yt-dlp for video downloading and grammY as the Telegram bot framework.

**Bot commands**: `/dl [URL]` or `/download [URL]` - downloads video from URL. In private chats, any message with a URL triggers auto-download.

## Commands

```bash
# Development (with hot reload, uses .env file)
pnpm start

# Build
pnpm build

# Lint and format check
pnpm lint

# Auto-fix formatting
pnpm format

# Run tests with coverage
pnpm test

# Run a single test file
node --test src/__tests__/bot.test.ts
```

## Architecture

- **Entry point**: `src/index.ts` - starts the bot
- **Bot setup**: `src/bot.ts` - grammY bot configuration and message handlers
- **Video downloading**: `src/download-video.ts` - uses yt-dlp CLI to download videos
- **Subtitles**: `src/subtitles.ts` - cleans up SRT files and draws them into the video with ffmpeg
- **Gallery downloading**: `src/download-gallery.ts` - gallery-dl fallback when yt-dlp finds no video
- **Inline mode**: `src/handle-inline-query.ts` - placeholder result, then the media is edited in
- **URL discovery**: `src/discover-urls.ts` - extracts URLs from message text
- **Configuration**: `src/utils/config.ts` - environment variable parsing and validation
- **Custom context**: `src/types/bot-context.ts` - extends grammY Context with logger and isPrivateChat

## Key Patterns

- Node runs the TypeScript directly, so imports end in `.ts` and only erasable syntax is allowed (no enums or parameter properties)
- grammY is the only runtime dependency; prefer a few lines of code over a new package
- Links come from strangers: check them with `isPublicUrl` before a downloader gets them, and start programs with `childEnv()` so they never see the bot token
- Tests use Node.js built-in test runner (`node:test`); import `utils/mock-dns.ts` first in tests that download
- Biome for linting/formatting (120 char line width, spaces for indentation)
- `src/utils/logger.ts` for logging, with child loggers per message; it removes the bot token from every line
- In groups the download status and failure notices are ephemeral messages (only the link's author sees them); this needs the bot to be a chat admin, otherwise failures fall back to a public reply
- Download handlers run in the background (`inBackground` in `src/bot.ts`), so they must not rely on `bot.catch`; on SIGTERM the bot stops taking updates and exits once running downloads are delivered
- The author's message is deleted only after the download succeeds; media is sent with the yt-dlp thumbnail as `cover`

## Environment Variables

- `KLAID_TELEGRAM_BOT_TOKEN` (required) - Telegram bot token
- `KLAID_LOG_LEVEL` - defaults to "info"
- `KLAID_DOWNLOAD_DIR` - defaults to "/tmp"
- `KLAID_AUTO_DL_URLS` - JSON array of URL patterns for auto-download (defaults: tiktok.com, youtube.com/shorts/, instagram.com/reel/)
- `KLAID_AUTO_DL_DELETE_MESSAGE` - whether to delete original message after download (default: true)
- `KLAID_TELEGRAM_API_ROOT` - optional custom Telegram API server
- `KLAID_MAX_FILE_SIZE_MB` - largest video to send (default: 50, which is also the most Telegram's own server accepts); up to 2000 with `KLAID_TELEGRAM_API_ROOT` set
- `KLAID_MAX_CONCURRENT_DOWNLOADS` - how many downloads run at once (default: 4); the rest wait their turn
- `KLAID_BURN_SUBTITLES` - draw English subtitles into landscape videos of up to 10 minutes (default: false); this re-encodes them, which is slow. Machine translations are left out
- `KLAID_STORAGE_CHAT_ID` - optional chat the bot can post in; inline downloads are uploaded there to get a file_id instead of to the user's private chat

## Docker

The Dockerfile includes yt-dlp, gallery-dl and ffmpeg. The build runs lint and tests; the final image has no build tools or tests and runs as the `node` user. A rebuild fetches new downloaders whenever yt-dlp has a new nightly release.
