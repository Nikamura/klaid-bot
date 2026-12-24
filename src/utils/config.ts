/** Upload limits in MB: Telegram's own Bot API server, and a self-hosted one. */
const CLOUD_MAX_FILE_SIZE_MB = 50;
const LOCAL_MAX_FILE_SIZE_MB = 2000;

type ConfigFormat = "production" | "development" | "test";

interface ConfigSchema {
  NODE_ENV: ConfigFormat;
  KLAID_TELEGRAM_BOT_TOKEN: string;
  KLAID_LOG_LEVEL: string;
  KLAID_DOWNLOAD_DIR: string;
  KLAID_AUTO_DL_URLS: string[];
  KLAID_AUTO_DL_DELETE_MESSAGE: boolean;
  KLAID_TELEGRAM_API_ROOT: string;
  KLAID_MAX_FILE_SIZE_MB: number;
  KLAID_MAX_CONCURRENT_DOWNLOADS: number;
  KLAID_BURN_SUBTITLES: boolean;
  KLAID_TIKTOK_YT_DLP: string;
  KLAID_STORAGE_CHAT_ID: number | undefined;
}

class Config {
  private config: ConfigSchema;

  constructor() {
    this.config = {
      NODE_ENV: this.validateEnumValue((process.env.NODE_ENV as ConfigFormat) || "development", [
        "production",
        "development",
        "test",
      ]),
      KLAID_TELEGRAM_BOT_TOKEN:
        process.env.KLAID_TELEGRAM_BOT_TOKEN ||
        (() => {
          throw new Error("KLAID_TELEGRAM_BOT_TOKEN is required");
        })(),
      KLAID_LOG_LEVEL: process.env.KLAID_LOG_LEVEL || "info",
      KLAID_DOWNLOAD_DIR: process.env.KLAID_DOWNLOAD_DIR || "/tmp",
      KLAID_AUTO_DL_URLS: this.parseArrayValue(process.env.KLAID_AUTO_DL_URLS, [
        "tiktok.com",
        "youtube.com/shorts/",
        "instagram.com/reel/",
      ]),
      KLAID_AUTO_DL_DELETE_MESSAGE: this.parseBooleanValue(process.env.KLAID_AUTO_DL_DELETE_MESSAGE, true),
      KLAID_TELEGRAM_API_ROOT: process.env.KLAID_TELEGRAM_API_ROOT || "",
      KLAID_MAX_FILE_SIZE_MB: this.parseMaxFileSize(
        process.env.KLAID_MAX_FILE_SIZE_MB,
        process.env.KLAID_TELEGRAM_API_ROOT ? LOCAL_MAX_FILE_SIZE_MB : CLOUD_MAX_FILE_SIZE_MB,
      ),
      KLAID_MAX_CONCURRENT_DOWNLOADS: this.parseConcurrency(process.env.KLAID_MAX_CONCURRENT_DOWNLOADS),
      KLAID_BURN_SUBTITLES: this.parseBooleanValue(process.env.KLAID_BURN_SUBTITLES, false),
      KLAID_TIKTOK_YT_DLP: process.env.KLAID_TIKTOK_YT_DLP || "yt-dlp",
      KLAID_STORAGE_CHAT_ID: this.parseIntegerValue(process.env.KLAID_STORAGE_CHAT_ID),
    };
  }

  private validateEnumValue<T extends string>(value: T, allowedValues: T[]): T {
    if (!value || !allowedValues.includes(value)) {
      throw new Error(`Invalid value: ${value}. Allowed values: ${allowedValues.join(", ")}`);
    }
    return value;
  }

  private parseArrayValue(value: string | undefined, defaultValue: string[]): string[] {
    if (!value) return defaultValue;
    try {
      return JSON.parse(value);
    } catch {
      return defaultValue;
    }
  }

  private parseIntegerValue(value: string | undefined): number | undefined {
    const parsed = Number(value);
    return value && Number.isSafeInteger(parsed) ? parsed : undefined;
  }

  private parseMaxFileSize(value: string | undefined, allowedMax: number): number {
    if (!value) return CLOUD_MAX_FILE_SIZE_MB;
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > allowedMax) {
      throw new Error(
        `Invalid KLAID_MAX_FILE_SIZE_MB: ${value}. Use a whole number from 1 to ${allowedMax}${
          allowedMax === CLOUD_MAX_FILE_SIZE_MB
            ? "; larger files need a local Bot API server (KLAID_TELEGRAM_API_ROOT)"
            : ""
        }.`,
      );
    }
    return parsed;
  }

  private parseConcurrency(value: string | undefined): number {
    if (!value) return 4;
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      throw new Error(`Invalid KLAID_MAX_CONCURRENT_DOWNLOADS: ${value}. Use a whole number of at least 1.`);
    }
    return parsed;
  }

  private parseBooleanValue(value: string | undefined, defaultValue: boolean): boolean {
    if (value === undefined) return defaultValue;
    return value.toLowerCase() === "true";
  }

  public get(): ConfigSchema {
    return this.config;
  }
}

export const config = new Config().get();
