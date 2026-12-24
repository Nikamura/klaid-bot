import { bot } from "./bot.ts";
import { logger } from "./utils/logger.ts";

// Stop taking updates; the process exits by itself once the running downloads are delivered.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    logger.info("Stopping after the running downloads finish");
    bot.stop().catch((err) => logger.error("Error stopping the bot", err));
  });
}

await bot.start({
  onStart: (botInfo) => {
    logger.info(`Bot @${botInfo.username} started!`);
  },
});
