import type { Logger } from "../../utils/logger.ts";

/** A logger that drops everything. */
export const createMockLogger = (): Logger => ({
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: createMockLogger,
});
