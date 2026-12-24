import "./utils/mock-dns.ts";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it, type TestContext } from "node:test";
import { createMockLogger } from "./utils/mock-logger.ts";

const downloadDir = mkdtempSync(join(tmpdir(), "klaid-subtitles-"));
process.env.KLAID_TELEGRAM_BOT_TOKEN = "test-token";
process.env.KLAID_DOWNLOAD_DIR = downloadDir;
process.env.KLAID_BURN_SUBTITLES = "true";
after(() => rmSync(downloadDir, { recursive: true, force: true }));

const srt = "1\n00:00:01,000 --> 00:00:02,000\nHello\n";

async function download(
  t: TestContext,
  {
    info = ",automatic,en",
    size = [1920, 1080],
    duration = 60,
    subtitles = srt,
    ffmpegFails = false,
    refused = false,
  } = {},
) {
  const requested: string[] = [];
  t.mock.method(childProcess, "execFile", (...args: unknown[]) => {
    const flags = args[1] as string[];
    const callback = args.at(-1) as (error: Error | null, stdout: string, stderr: string) => void;
    if (args[0] === "ffprobe") {
      callback(null, JSON.stringify({ streams: [{ width: size[0], height: size[1] }], format: { duration } }), "");
    } else if (args[0] === "ffmpeg") {
      writeFileSync(flags.at(-1) ?? "", "with subtitles");
      callback(ffmpegFails ? new Error("ffmpeg failed") : null, "", "");
    } else if (flags.includes("--skip-download")) {
      requested.push(flags.find((flag) => /^--write.*subs$/.test(flag)) ?? "");
      if (!refused) writeFileSync(flags[flags.indexOf("-o") + 1].replace("%(ext)s", "en.srt"), subtitles);
      callback(refused ? new Error("HTTP Error 429") : null, "", "");
    } else {
      assert.ok(!flags.some((flag) => flag.includes("-subs")));
      writeFileSync(flags[flags.indexOf("-o") + 1].replace("%(ext)s", "mp4"), "original");
      callback(null, `{"title":"Test"}\n${info}\n`, "");
    }
    return { stdin: { end() {} } };
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const { cleanupDownload, downloadMedia } = await import("../download-video.ts");
  const media = await downloadMedia(createMockLogger(), "https://example.com/video", 0);
  assert.ok(media.type === "video" && existsSync(media.videoPath));
  assert.equal(media.meta?.title, "Test");
  const content = readFileSync(media.videoPath, "utf8");
  cleanupDownload(media);
  assert.deepEqual(readdirSync(downloadDir), []);
  return { content, requested };
}

it("draws automatic captions of English speech", async (t) => {
  assert.deepEqual(await download(t), { content: "with subtitles", requested: ["--write-auto-subs"] });
});

it("draws written subtitles for a video in another language", async (t) => {
  assert.deepEqual(await download(t, { info: "written,automatic,ko" }), {
    content: "with subtitles",
    requested: ["--write-subs"],
  });
});

for (const [name, options] of Object.entries({
  "machine translations": { info: ",automatic,lt" },
  "videos without subtitles": { info: ",," },
  "portrait videos": { size: [1080, 1920] },
  "long videos": { duration: 601 },
})) {
  it(`does not ask the site for subtitles of ${name}`, async (t) => {
    assert.deepEqual(await download(t, options), { content: "original", requested: [] });
  });
}

for (const [name, options] of Object.entries({
  "refused subtitles": { refused: true },
  "subtitles without speech": { subtitles: "1\n00:00:01,000 --> 00:00:02,000\n[Music]\n" },
  "a failing ffmpeg": { ffmpegFails: true },
})) {
  it(`keeps the original video for ${name}`, async (t) => {
    assert.equal((await download(t, options)).content, "original");
  });
}
