import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, unlinkSync } from "node:fs";
import { InputFile, InputMediaBuilder } from "grammy";
import type { Message } from "grammy/types";
import { discoverUrls } from "./discover-urls.ts";
import { downloadGallery, GalleryDownloadError } from "./download-gallery.ts";
import { burnSubtitles } from "./subtitles.ts";
import type { BotContext } from "./types/bot-context.ts";
import { childEnv } from "./utils/child-env.ts";
import { config } from "./utils/config.ts";
import { limitConcurrency } from "./utils/limit-concurrency.ts";
import type { Logger } from "./utils/logger.ts";
import { isPublicUrl } from "./utils/public-url.ts";

const DEFAULT_DOWNLOAD_ERROR_MESSAGE =
  "The source site rejected the download request, or the media is private or unavailable. Please try again later.";
const MAX_VIDEO_BYTES = config.KLAID_MAX_FILE_SIZE_MB * 1024 * 1024;
/** Stops a stuck download, which would otherwise hold one of the download slots forever. */
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const MAX_SUBTITLES_DURATION_S = 10 * 60;
const TELEGRAM_MAX_ALBUM_SIZE = 10;
const VIDEO_META_TEMPLATE = "%(.{title,fulltitle,thumbnail,duration,uploader,channel})j";
/** Which English subtitles there are, and the language spoken in the video. */
const SUBTITLES_TEMPLATE = "%(subtitles.en&written|)s,%(automatic_captions.en&automatic|)s,%(language|)s";
/** A link to a video in a playlist means that video, and a live stream never ends. */
const SINGLE_VIDEO_ARGS = ["--no-playlist", "--playlist-items", "1", "--match-filters", "!is_live"];
const limitDownloads = limitConcurrency(config.KLAID_MAX_CONCURRENT_DOWNLOADS);
const TOO_LARGE_MESSAGE = `The video is unavailable or exceeds the ${config.KLAID_MAX_FILE_SIZE_MB} MB download limit.`;

/**
 * Builds a yt-dlp selector for the best video that fits in `maxBytes`. Many sites (X among them) only give an
 * estimated size, which yt-dlp keeps in `filesize_approx`, so both fields have to be checked.
 */
export function buildYtDlpFormat(maxBytes: number): string {
  const share = (fraction: number) => Math.floor(maxBytes * fraction);
  // Skips formats known to be too large, but keeps those with no size at all.
  const maybeFits = (bytes: number) => `[filesize<?${bytes}][filesize_approx<?${bytes}]`;
  const sizeFields = ["filesize", "filesize_approx"];
  // Limiting both sides treats portrait and landscape alike; a height limit alone would shrink portrait videos.
  const within = (side: number) => `[width<=${side}][height<=${side}]`;

  return [
    // Known to fit. The streams are merged, so they share the limit; long videos need a larger share for the audio.
    ...[0.8, 0.5].flatMap((videoShare) =>
      sizeFields.map(
        (field) => `bv*${within(1920)}[${field}<${share(videoShare)}]+ba${maybeFits(share(1 - videoShare))}`,
      ),
    ),
    ...sizeFields.map((field) => `b${within(1920)}[${field}<${share(0.95)}]`),
    // Size unknown: the downloaded file is checked afterwards.
    `bv*${within(1280)}${maybeFits(share(0.8))}+ba${maybeFits(share(0.5))}`,
    `b${maybeFits(share(0.95))}`,
  ].join("/");
}

export class VideoDownloadError extends Error {
  videoUrl: string;
  userMessage: string;

  constructor(videoUrl: string, message: string | null, userMessage = DEFAULT_DOWNLOAD_ERROR_MESSAGE) {
    super(message ?? "Failed to download video");
    this.name = "VideoDownloadError";
    this.videoUrl = videoUrl;
    this.userMessage = userMessage;
  }
}

interface YtDlpRequestAttempt {
  executable: string;
  args: string[];
}

export function isTikTokUrl(url: string): boolean {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return ["tiktok.com", "tiktokv.com"].some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

export function buildYtDlpRequestAttempts(
  videoUrl: string,
  args: string[],
  tiktokExecutable = config.KLAID_TIKTOK_YT_DLP,
): YtDlpRequestAttempt[] {
  if (isTikTokUrl(videoUrl)) {
    return [{ executable: tiktokExecutable, args: [...args] }];
  }
  return [
    { executable: "yt-dlp", args: ["--impersonate", "chrome", ...args] },
    { executable: "yt-dlp", args: [...args] },
  ];
}

export function buildYtDlpDownloadArgs(downloadDir: string, fileName: string, videoUrl: string): string[] {
  return [
    "-f",
    buildYtDlpFormat(MAX_VIDEO_BYTES),
    "--format-sort",
    "vcodec:h264",
    "--merge-output-format",
    "mp4",
    "--embed-thumbnail",
    // Keep the thumbnail next to the video as well, so it can be uploaded as the Telegram cover.
    "--write-thumbnail",
    "--convert-thumbnails",
    "jpg",
    "--embed-metadata",
    "-o",
    `${downloadDir}/${fileName}.%(ext)s`,
    "--max-filesize",
    String(MAX_VIDEO_BYTES),
    ...SINGLE_VIDEO_ARGS,
    // Prints the title and uploader once the file is ready, which saves a second request to the site.
    "--print",
    `after_move:${VIDEO_META_TEMPLATE}`,
    ...(config.KLAID_BURN_SUBTITLES ? ["--print", `after_move:${SUBTITLES_TEMPLATE}`] : []),
    videoUrl,
  ];
}

async function runYtDlp(videoUrl: string, args: string[], options: { timeout: number }): Promise<string> {
  if (!(await isPublicUrl(videoUrl))) throw new VideoDownloadError(videoUrl, "Link to a private network");

  const errors: string[] = [];
  let timedOut = false;

  for (const attempt of buildYtDlpRequestAttempts(videoUrl, args)) {
    try {
      return await new Promise<string>((resolve, reject) => {
        const child = execFile(
          attempt.executable,
          attempt.args,
          { ...options, env: childEnv() },
          (error, stdout, stderr) => {
            if (error) {
              timedOut = error.killed === true;
              reject(new Error(timedOut ? "yt-dlp timed out" : stderr.trim() || error.message));
              return;
            }
            resolve(stdout);
          },
        );
        child.stdin?.end();
      });
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
      if (timedOut) break;
    }
  }

  throw new VideoDownloadError(videoUrl, errors.join("\n\nFallback attempt failed:\n"));
}

function cleanupDownloadFiles(downloadDir: string, fileName: string): void {
  try {
    const files = readdirSync(downloadDir);
    for (const file of files) {
      if (file.startsWith(`${fileName}.`)) {
        try {
          unlinkSync(`${downloadDir}/${file}`);
        } catch {
          // best-effort
        }
      }
    }
  } catch {
    // best-effort
  }
}

function findSubtitleFile(downloadDir: string, fileName: string): string | null {
  let files: string[];
  try {
    files = readdirSync(downloadDir);
  } catch {
    return null;
  }
  const srtMatches = files.filter((f) => f.startsWith(`${fileName}.`) && /\.en[^.]*\.srt$/.test(f));
  if (srtMatches.length > 0) {
    const exact = srtMatches.find((f) => f === `${fileName}.en.srt`);
    return `${downloadDir}/${exact ?? srtMatches.sort()[0]}`;
  }
  // Fallback to .vtt in case --convert-subs failed
  const vttMatches = files.filter((f) => f.startsWith(`${fileName}.`) && /\.en[^.]*\.vtt$/.test(f));
  if (vttMatches.length > 0) {
    return `${downloadDir}/${vttMatches.sort()[0]}`;
  }
  return null;
}

function cleanupSubtitleFiles(downloadDir: string, fileName: string): void {
  try {
    const files = readdirSync(downloadDir);
    for (const f of files) {
      if (f.startsWith(`${fileName}.`) && /\.(srt|vtt|ass)$/.test(f)) {
        try {
          unlinkSync(`${downloadDir}/${f}`);
        } catch {
          // best-effort
        }
      }
    }
  } catch {
    // best-effort
  }
}

interface DownloadedFile {
  videoPath: string;
  meta: VideoMeta | null;
}

async function downloadVideo(fileName: string, videoUrl: string): Promise<DownloadedFile> {
  const downloadDir = config.KLAID_DOWNLOAD_DIR;
  let meta: VideoMeta | null;
  let subtitlesFlag: string | null;

  try {
    const stdout = await runYtDlp(videoUrl, buildYtDlpDownloadArgs(downloadDir, fileName, videoUrl), {
      timeout: DOWNLOAD_TIMEOUT_MS,
    });
    const [metaLine, subtitlesLine = ""] = stdout.split("\n");
    meta = parseVideoMeta(metaLine);
    subtitlesFlag = chooseSubtitles(subtitlesLine);
  } catch (error) {
    cleanupDownloadFiles(downloadDir, fileName);
    if (error instanceof VideoDownloadError && error.message.includes("Requested format is not available")) {
      error.userMessage = TOO_LARGE_MESSAGE;
    }
    throw error;
  }

  const videoPath = `${downloadDir}/${fileName}.mp4`;

  if (!existsSync(videoPath) || statSync(videoPath).size >= MAX_VIDEO_BYTES) {
    // yt-dlp can exit successfully without a file when --max-filesize rejects it. Also verify the final merged file,
    // since reported sizes can be missing or only estimates.
    cleanupDownloadFiles(downloadDir, fileName);
    throw new VideoDownloadError(videoUrl, "Video file too large or unavailable", TOO_LARGE_MESSAGE);
  }

  try {
    const burnedVideoPath = subtitlesFlag && (await addSubtitles(fileName, videoPath, videoUrl, subtitlesFlag));
    return { videoPath: burnedVideoPath || videoPath, meta };
  } finally {
    cleanupSubtitleFiles(downloadDir, fileName);
  }
}

/**
 * Picks the yt-dlp option for the English subtitles worth showing. Automatic ones are only used for English speech:
 * YouTube also offers machine translations of every other language.
 */
function chooseSubtitles(line: string): string | null {
  const [written, automatic, language] = line.trim().split(",");
  if (written) return "--write-subs";
  return automatic && (!language || language.startsWith("en")) ? "--write-auto-subs" : null;
}

/** Returns the path of the video with subtitles, which replaces the original, or null if the original stays. */
async function addSubtitles(
  fileName: string,
  videoPath: string,
  videoUrl: string,
  subtitlesFlag: string,
): Promise<string | null> {
  const { width = 0, height = 0, duration = 0 } = await probeVideo(videoPath);
  // Portrait clips usually have the author's own captions, and long videos take too long to re-encode.
  if (width < height || duration > MAX_SUBTITLES_DURATION_S) return null;

  try {
    // Separate from the video, because yt-dlp gives up on the whole download when a site refuses the subtitles.
    const output = `${config.KLAID_DOWNLOAD_DIR}/${fileName}.%(ext)s`;
    const format = ["--sub-langs", "en", "--convert-subs", "srt"];
    await runYtDlp(
      videoUrl,
      [...SINGLE_VIDEO_ARGS, "--skip-download", subtitlesFlag, ...format, "-o", output, videoUrl],
      { timeout: 60_000 },
    );
    const subtitlePath = findSubtitleFile(config.KLAID_DOWNLOAD_DIR, fileName);
    const burnedVideoPath = subtitlePath && (await burnSubtitles(videoPath, subtitlePath));
    if (!burnedVideoPath) return null;
    if (statSync(burnedVideoPath).size >= MAX_VIDEO_BYTES) throw new Error("Video with subtitles is too large");
    unlinkSync(videoPath);
    return burnedVideoPath;
  } catch {
    // The site refused, ffmpeg failed or its output is too large — fall back to video without subs
    rmSync(videoPath.replace(/\.mp4$/, ".subs.mp4"), { force: true });
    return null;
  }
}

interface VideoProbe {
  width?: number;
  height?: number;
  duration?: number;
}

/** Reads the real dimensions and length of the downloaded file, so Telegram can lay the video out before it loads. */
async function probeVideo(videoPath: string): Promise<VideoProbe> {
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(
        "ffprobe",
        [
          "-v",
          "error",
          "-select_streams",
          "v:0",
          "-show_entries",
          "stream=width,height:stream_side_data=rotation:format=duration",
          "-of",
          "json",
          videoPath,
        ],
        { timeout: 10_000, env: childEnv() },
        (error, out) => (error ? reject(error) : resolve(out)),
      );
    });
    const data = JSON.parse(stdout);
    const stream = data.streams?.[0];
    const rotation = Math.abs(Number(stream?.side_data_list?.[0]?.rotation ?? 0));
    const sideways = rotation === 90 || rotation === 270;
    const duration = Number(data.format?.duration);
    return {
      width: (sideways ? stream?.height : stream?.width) || undefined,
      height: (sideways ? stream?.width : stream?.height) || undefined,
      duration: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : undefined,
    };
  } catch {
    return {};
  }
}

function findCoverFile(fileName: string): string | null {
  const coverPath = `${config.KLAID_DOWNLOAD_DIR}/${fileName}.jpg`;
  return existsSync(coverPath) ? coverPath : null;
}

/**
 * Crops the cover to the shape of the video. Sites like YouTube give a portrait video a landscape thumbnail with the
 * picture in the middle, which Telegram would show as a small strip.
 */
async function fitCover(coverPath: string | null, { width, height }: VideoProbe): Promise<void> {
  if (!coverPath || !width || !height) return;
  const croppedPath = coverPath.replace(/\.jpg$/, ".cover.jpg");
  const crop = `crop='min(iw,ih*${width}/${height})':'min(ih,iw*${height}/${width})'`;
  try {
    await new Promise<void>((resolve, reject) => {
      execFile(
        "ffmpeg",
        ["-v", "error", "-i", coverPath, "-vf", crop, "-q:v", "2", "-y", croppedPath],
        { timeout: 10_000, env: childEnv() },
        (error) => (error ? reject(error) : resolve()),
      );
    });
    renameSync(croppedPath, coverPath);
  } catch {
    // Keep the original cover.
    rmSync(croppedPath, { force: true });
  }
}

/**
 * Reads the start time a video link points at (`?t=90`, `?t=1m30s`, `?start=90`, `#t=90`), in seconds.
 */
export function parseStartTimestamp(url: string): number | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const query = parsed.searchParams;
  const raw =
    query.get("t") ??
    query.get("start") ??
    query.get("time_continue") ??
    new URLSearchParams(parsed.hash.slice(1)).get("t");
  const match = raw ? /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(raw) : null;
  if (!match) return undefined;
  const [hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0));
  const total = hours * 3600 + minutes * 60 + seconds;
  return total > 0 ? total : undefined;
}

export interface VideoMeta {
  title: string;
  thumbnail: string | null;
  duration: number | null;
  uploader: string | null;
}

export async function fetchVideoMeta(videoUrl: string, timeoutMs = 10_000): Promise<VideoMeta> {
  const stdout = await runYtDlp(videoUrl, [...SINGLE_VIDEO_ARGS, "--print", VIDEO_META_TEMPLATE, videoUrl], {
    timeout: timeoutMs,
  });
  return parseVideoMeta(stdout) ?? { title: "Video", thumbnail: null, duration: null, uploader: null };
}

function parseVideoMeta(json: string): VideoMeta | null {
  try {
    const data = JSON.parse(json);
    return {
      title: data.title || data.fulltitle || "Video",
      thumbnail: data.thumbnail || null,
      duration: data.duration ? Math.round(data.duration) : null,
      uploader: data.uploader || data.channel || null,
    };
  } catch {
    return null;
  }
}

export interface VideoDownload extends VideoProbe {
  type: "video";
  url: string;
  videoPath: string;
  /** JPEG thumbnail saved by yt-dlp, sent as the video cover. */
  coverPath: string | null;
  /** Where playback starts, taken from the source URL. */
  startTimestamp?: number;
  meta: VideoMeta | null;
}

export function cleanupDownload(download: MediaDownload): void {
  if (download.type === "video") {
    for (const filePath of [download.videoPath, download.coverPath]) {
      if (filePath) rmSync(filePath, { force: true });
    }
  } else {
    rmSync(download.galleryDir, { recursive: true, force: true });
  }
}

export interface GalleryDownload {
  type: "gallery";
  filePaths: string[];
  galleryDir: string;
}

export type MediaDownload = VideoDownload | GalleryDownload;

/** Downloads one link, waiting first if too many downloads are already running. */
export async function downloadMedia(
  logger: Logger,
  url: string,
  index: number,
  metaPromise?: Promise<VideoMeta | null>,
): Promise<MediaDownload> {
  return await limitDownloads(() => downloadMediaNow(logger, url, index, metaPromise));
}

async function downloadMediaNow(
  logger: Logger,
  url: string,
  index: number,
  metaPromise: Promise<VideoMeta | null> | undefined,
): Promise<MediaDownload> {
  const fileName = `${Date.now()}-${index}-${randomUUID()}`;

  try {
    logger.debug("Trying video download", { url });
    const { videoPath, meta: downloadedMeta } = await downloadVideo(fileName, url);
    const meta = downloadedMeta ?? (await metaPromise) ?? null;
    const probe = await probeVideo(videoPath);
    const coverPath = findCoverFile(fileName);
    await fitCover(coverPath, probe);
    // `t` is not a start time on every site, so only trust it when it falls inside the known duration.
    const start = parseStartTimestamp(url);
    const duration = probe.duration ?? meta?.duration;
    const startTimestamp = start && duration && start < duration ? start : undefined;
    return { type: "video", url, videoPath, coverPath, startTimestamp, meta, ...probe };
  } catch (videoErr) {
    if (!(videoErr instanceof VideoDownloadError)) throw videoErr;

    if (!(await isPublicUrl(url))) throw videoErr;

    logger.debug("Video download failed, trying gallery download", { url, videoError: videoErr.message });
    const galleryDir = `${config.KLAID_DOWNLOAD_DIR}/gallery-${fileName}`;
    mkdirSync(galleryDir, { recursive: true });

    try {
      const filePaths = await downloadGallery(galleryDir, url);
      return { type: "gallery", filePaths, galleryDir };
    } catch (galleryErr) {
      // Clean up empty gallery dir on failure
      rmSync(galleryDir, { recursive: true, force: true });
      if (galleryErr instanceof GalleryDownloadError) {
        logger.warn("Video and gallery download failed", {
          url,
          videoError: videoErr.message,
          galleryError: galleryErr.message,
        });
        throw new VideoDownloadError(
          url,
          `Video download failed: ${videoErr.message}\nGallery download failed: ${galleryErr.message}`,
          videoErr.userMessage,
        );
      }
      throw galleryErr;
    }
  }
}

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const TELEGRAM_CAPTION_LIMIT = 1024;

/** Some sites (X among them) title videos "Uploader - text", which would name the uploader twice. */
function titleWithoutUploader({ title, uploader }: VideoMeta): string {
  const prefix = `${uploader} - `;
  return (uploader && title.startsWith(prefix) && title.slice(prefix.length).trim()) || title;
}

/**
 * Builds an HTML caption: an optional plain-text prefix, then the title linked to the source and the uploader. The
 * length is only for messages without the video: Telegram shows it on the video itself, and turns a time in its
 * caption into a link. Everything is cut before escaping, so the result stays within Telegram's limit without breaking a tag.
 */
export function formatVideoCaption(
  prefix: string | null,
  meta: VideoMeta | null,
  url: string,
  showDuration = false,
): string {
  const title = meta ? titleWithoutUploader(meta).slice(0, 200) : "Source";
  const details = meta
    ? [meta.uploader, showDuration && meta.duration ? formatDuration(meta.duration) : null]
        .filter(Boolean)
        .join(" \u2022 ")
        .slice(0, 100)
    : "";
  const label = meta ? `<b>${escapeHtml(title)}</b>` : title;
  const metaLines = [`<a href="${escapeHtml(url)}">${label}</a>`, escapeHtml(details)].filter(Boolean).join("\n");
  const prefixBudget = TELEGRAM_CAPTION_LIMIT - title.length - details.length - 3;
  return [prefix ? escapeHtml(prefix.slice(0, prefixBudget)) : null, metaLines].filter(Boolean).join("\n\n");
}

/** Leaves out the given links: the video's title already links to its source. */
function withoutLinks(logger: Logger, text: string, urls: string[]): string {
  return text
    .split(/(\s+)/)
    .filter((part) => !part.trim() || !discoverUrls(logger, part, undefined).some((url) => urls.includes(url)))
    .join("")
    .trim();
}

/** Shows "sending a video…" under the chat title until stopped; Telegram clears the action after five seconds. */
function startChatAction(ctx: BotContext, messageThreadId: number | undefined): () => void {
  const send = () => {
    Promise.resolve()
      .then(() => ctx.replyWithChatAction("upload_video", { message_thread_id: messageThreadId }))
      .catch(() => {});
  };
  send();
  const timer = setInterval(send, 4500);
  timer.unref();
  return () => clearInterval(timer);
}

export async function downloadMediaFromMessage(
  message: Message,
  text: string,
  logger: Logger,
  ctx: BotContext,
  whitelist: undefined | string[],
  autoDeleteMessage: boolean,
) {
  const username = message.from?.username;
  const firstLastName = [message.from?.first_name, message.from?.last_name].filter(Boolean).join(" ");
  const user = username ? `@${username}` : firstLastName;

  const urls = discoverUrls(logger, text, whitelist);
  if (!urls.length) return;

  logger.debug("Received message", { urls, user, chat: message.chat });

  const chatId = message.chat.id;
  const isGroup = message.chat.type === "group" || message.chat.type === "supergroup";
  // Ephemeral messages are shown only to this user and the bot. Sending one unprompted requires the bot to be a
  // chat administrator, so this is cleared again as soon as Telegram refuses one.
  let ephemeralReceiverId = isGroup && message.from && !message.from.is_bot ? message.from.id : undefined;
  let statusMessageId: number | undefined;
  // Set once the author's message is deleted, so that the media and any later notice still carry the link.
  let caption: string | null = null;
  const statusText = (status: string) =>
    [status, caption?.slice(0, 4096 - status.length - 2)].filter(Boolean).join("\n\n");
  // Once the author's message is deleted, the notice shows the preview instead.
  const linkPreview = () => (caption ? { url: urls[0] } : { is_disabled: true });
  const noticeOptions = {
    disable_notification: true,
    message_thread_id: message.message_thread_id,
  };

  const sendEphemeral = async (status: string): Promise<number | undefined> => {
    if (ephemeralReceiverId === undefined) return undefined;
    try {
      const sent = await ctx.reply(statusText(status), {
        ...noticeOptions,
        link_preview_options: linkPreview(),
        ephemeral_message_parameters: { receiver_user_id: ephemeralReceiverId },
      });
      if (sent.ephemeral_message_id === undefined) {
        // A Bot API server older than 10.3 ignores the parameter and posts publicly; take that back.
        ephemeralReceiverId = undefined;
        await ctx.api.deleteMessage(chatId, sent.message_id).catch(() => {});
        return undefined;
      }
      return sent.ephemeral_message_id;
    } catch (err) {
      logger.warn("Could not send an ephemeral message; the bot may not be a chat administrator", err);
      ephemeralReceiverId = undefined;
      return undefined;
    }
  };

  // The author's message stays in place until the media is ready, so a failed download never loses the link.
  if (autoDeleteMessage) {
    statusMessageId = await sendEphemeral("Downloading… Your media will appear shortly.");
  }

  const reportFailure = async (status: string) => {
    if (ephemeralReceiverId !== undefined && statusMessageId !== undefined) {
      try {
        await ctx.api.editEphemeralMessageText(chatId, ephemeralReceiverId, statusMessageId, statusText(status), {
          link_preview_options: linkPreview(),
        });
        return;
      } catch (err) {
        logger.error("Error updating download status", err);
      }
    }
    if ((await sendEphemeral(status)) !== undefined) return;
    // Private chats, and groups where the bot cannot send ephemeral messages, get an ordinary reply.
    try {
      await ctx.reply(statusText(status), {
        ...noticeOptions,
        link_preview_options: linkPreview(),
        reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
      });
    } catch (err) {
      logger.error("Error sending download failure notice", err);
    }
  };

  const stopChatAction = startChatAction(ctx, message.message_thread_id);
  try {
    const results = await Promise.allSettled(urls.map((url, index) => downloadMedia(logger, url, index)));
    const downloads = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
    const failures = results.flatMap((result, i) => {
      if (result.status === "fulfilled") return [];
      logger.error("Error downloading media", result.reason);
      const reason =
        result.reason instanceof VideoDownloadError ? result.reason.userMessage : "Please try again later.";
      return [urls.length > 1 ? `${urls[i]}\n${reason}` : reason];
    });
    if (failures.length) {
      await reportFailure(`Couldn't download media:\n\n${failures.join("\n\n")}`.slice(0, 4096));
    }

    if (downloads.length) {
      let authorsMessageDeleted = false;
      // With a failed link in it, the author's message stays.
      if (autoDeleteMessage && !failures.length) {
        await ctx
          .deleteMessage()
          .then(() => {
            authorsMessageDeleted = true;
            caption = `${user}: ${text}`;
          })
          .catch((err) => {
            logger.error("Error deleting message", err);
          });
      }

      const videos = downloads.filter((d): d is VideoDownload => d.type === "video");
      const galleries = downloads.filter((d): d is GalleryDownload => d.type === "gallery");

      const comment = withoutLinks(
        logger,
        text,
        videos.map((video) => video.url),
      );
      const videoCaption = caption && [`${user}:`, comment].filter(Boolean).join(" ");

      const videoMedia = videos.map((download, i) =>
        InputMediaBuilder.video(new InputFile(download.videoPath), {
          cover: download.coverPath ? new InputFile(download.coverPath) : undefined,
          start_timestamp: download.startTimestamp,
          caption: formatVideoCaption(i === 0 ? videoCaption : null, download.meta, download.url),
          parse_mode: "HTML",
          width: download.width,
          height: download.height,
          duration: download.duration,
          supports_streaming: true,
        }),
      );
      const galleryMedia = galleries.map((gallery, galleryIndex) =>
        gallery.filePaths.map((filePath, i) =>
          InputMediaBuilder.photo(new InputFile(filePath), {
            caption: !videos.length && galleryIndex === 0 && i === 0 ? caption?.slice(0, 1024) : undefined,
          }),
        ),
      );
      const albums = [videoMedia, ...galleryMedia];
      const batches = albums.flatMap((album) =>
        Array.from({ length: Math.ceil(album.length / TELEGRAM_MAX_ALBUM_SIZE) }, (_, i) =>
          album.slice(i * TELEGRAM_MAX_ALBUM_SIZE, (i + 1) * TELEGRAM_MAX_ALBUM_SIZE),
        ),
      );
      const mediaOptions = {
        message_thread_id: message.message_thread_id,
        reply_parameters: authorsMessageDeleted
          ? undefined
          : { message_id: message.message_id, allow_sending_without_reply: true },
      };

      try {
        for (const batch of batches) {
          if (batch.length === 1) {
            const media = batch[0];
            if (media.type === "video") {
              await ctx.replyWithVideo(media.media, {
                ...mediaOptions,
                caption: media.caption,
                parse_mode: media.parse_mode,
                cover: media.cover,
                start_timestamp: media.start_timestamp,
                width: media.width,
                height: media.height,
                duration: media.duration,
                supports_streaming: media.supports_streaming,
              });
            } else {
              await ctx.replyWithPhoto(media.media, { ...mediaOptions, caption: media.caption });
            }
          } else {
            await ctx.replyWithMediaGroup(batch, mediaOptions);
          }
        }
        if (ephemeralReceiverId !== undefined && statusMessageId !== undefined && !failures.length) {
          try {
            await ctx.api.deleteEphemeralMessage(chatId, ephemeralReceiverId, statusMessageId);
          } catch (err) {
            logger.error("Error deleting download status", err);
          }
        }
      } catch (err) {
        logger.error("Error sending media group", err);
        await reportFailure("Couldn't send all media. Please try again later.");
      } finally {
        // Clean up downloaded files even if reporting a delivery error fails.
        for (const download of downloads) cleanupDownload(download);
      }
    }
  } finally {
    stopChatAction();
  }

  logger.debug("Finished downloading media", {
    urls,
    user,
    chat: message.chat,
  });
}
