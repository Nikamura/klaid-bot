import { config } from "./config.ts";

const LEVELS = ["error", "warn", "info", "debug"] as const;
type Level = (typeof LEVELS)[number];

export interface Logger extends Record<Level, (message: unknown, details?: unknown) => void> {
  child(context: Record<string, unknown>): Logger;
}

/** JSON.stringify turns errors into "{}", so spell out what they hold. */
function describeError(_key: string, value: unknown): unknown {
  if (!(value instanceof Error)) return value;
  return { ...value, name: value.name, message: value.message, stack: value.stack };
}

export function createLogger(
  level: string,
  secret: string,
  write: (line: string) => void = console.log,
  context: Record<string, unknown> = {},
): Logger {
  const log = (messageLevel: Level) => (message: unknown, details?: unknown) => {
    // An unknown level, such as "silent", logs nothing.
    if (LEVELS.indexOf(messageLevel) > LEVELS.indexOf(level as Level)) return;
    const text = message instanceof Error ? message.message : String(message);
    const error = [message, details].find((value) => value instanceof Error);
    const fields = {
      ...context,
      ...(error ? { error } : (details as object | undefined)),
      timestamp: new Date().toISOString(),
    };
    write(`${messageLevel}: ${text} ${JSON.stringify(fields, describeError)}`.replaceAll(secret, "<token>"));
  };

  return {
    error: log("error"),
    warn: log("warn"),
    info: log("info"),
    debug: log("debug"),
    child: (extra) => createLogger(level, secret, write, { ...context, ...extra }),
  };
}

export const logger = createLogger(config.KLAID_LOG_LEVEL, config.KLAID_TELEGRAM_BOT_TOKEN);
