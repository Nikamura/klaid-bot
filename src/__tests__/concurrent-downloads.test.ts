import "./utils/mock-dns.ts";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { limitConcurrency } from "../utils/limit-concurrency.ts";

const downloadDir = mkdtempSync(join(tmpdir(), "klaid-concurrent-"));
process.env.KLAID_TELEGRAM_BOT_TOKEN = "test-token";
process.env.KLAID_DOWNLOAD_DIR = downloadDir;
process.env.KLAID_MAX_CONCURRENT_DOWNLOADS = "2";
process.env.KLAID_LOG_LEVEL = "silent";
after(() => rmSync(downloadDir, { recursive: true, force: true }));

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

it("frees the slot of a failed task", async () => {
  const limit = limitConcurrency(1);
  const failed = limit(async () => {
    throw new Error("failed");
  });
  const next = limit(async () => "next");

  await assert.rejects(failed, /failed/);
  assert.equal(await next, "next");
  assert.equal(await limit(async () => "later"), "later");
});

it("takes new messages while downloading, up to the limit", async (t) => {
  const downloads: { output: string; finish: () => void }[] = [];
  t.mock.method(childProcess, "execFile", (...args: unknown[]) => {
    const flags = args[1] as string[];
    const callback = args.at(-1) as (error: Error | null, stdout: string, stderr: string) => void;
    if (!flags.includes("-o") || args[0] === "ffprobe") {
      callback(null, "{}", "");
    } else {
      const output = flags[flags.indexOf("-o") + 1].replace("%(ext)s", "mp4");
      downloads.push({
        output,
        finish: () => {
          writeFileSync(output, "video");
          callback(null, "", "");
        },
      });
    }
    return { stdin: { end() {} } };
  });
  // Same millisecond for every download: the file names still have to differ.
  t.mock.method(Date, "now", () => 1_800_000_000_000);
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  const { bot } = await import("../bot.ts");
  const sent: string[] = [];
  bot.botInfo = { id: 1, is_bot: true, first_name: "Klaid", username: "klaid_bot" } as typeof bot.botInfo;
  bot.api.config.use((async (_prev: unknown, method: string) => {
    sent.push(method);
    return { ok: true, result: true };
  }) as never);

  for (const id of [1, 2, 3]) {
    await bot.handleUpdate({
      update_id: id,
      message: {
        message_id: id,
        date: 0,
        chat: { id: 5, type: "private", first_name: "User" },
        from: { id: 5, is_bot: false, first_name: "User" },
        text: `https://example.com/video-${id}`,
      },
    });
  }
  await settle();
  assert.equal(downloads.length, 2);

  downloads[1].finish();
  await settle();
  assert.equal(downloads.length, 3);
  assert.equal(sent.filter((method) => method === "sendVideo").length, 1);

  downloads[0].finish();
  downloads[2].finish();
  await settle();
  assert.equal(sent.filter((method) => method === "sendVideo").length, 3);
  assert.equal(new Set(downloads.map((download) => download.output)).size, 3);
  assert.deepEqual(readdirSync(downloadDir), []);
});
