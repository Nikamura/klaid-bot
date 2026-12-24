import assert from "node:assert/strict";
import { it } from "node:test";

process.env.KLAID_TELEGRAM_BOT_TOKEN = "test-token";
const { createLogger } = await import("../utils/logger.ts");

it("logs the message, context and details up to the level", () => {
  const lines: string[] = [];
  const logger = createLogger("info", "12:secret", (line) => lines.push(line)).child({ updateId: 5 });
  logger.debug("hidden");
  logger.info("shown", { url: "https://example.com" });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^info: shown \{"updateId":5,"url":"https:\/\/example.com","timestamp":"20.*Z"\}$/);
});

it("describes errors and never prints the token", () => {
  const lines: string[] = [];
  const logger = createLogger("info", "12:secret", (line) => lines.push(line));
  logger.error("Failed", new Error("bad request to /bot12:secret/getMe"));
  logger.error(new Error("alone"));
  assert.match(lines[0], /"message":"bad request to \/bot<token>\/getMe"/);
  assert.match(lines[0], /"stack":"Error: bad/);
  assert.doesNotMatch(lines[0], /secret/);
  assert.match(lines[1], /^error: alone \{"error":\{"name":"Error"/);
});

it("logs nothing at an unknown level", () => {
  const lines: string[] = [];
  createLogger("silent", "12:secret", (line) => lines.push(line)).error("Failed");
  assert.deepEqual(lines, []);
});
