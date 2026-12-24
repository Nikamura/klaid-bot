import type { Context } from "grammy";
import type { Logger } from "../utils/logger.ts";

export type BotContext = Context & {
  logger: Logger;
  isPrivateChat: boolean;
};
