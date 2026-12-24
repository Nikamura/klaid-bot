import "./utils/mock-dns.ts";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it, type TestContext } from "node:test";
import { InputFile } from "grammy";
import { createMockContext } from "./utils/mock-context.ts";
import { createMockLogger } from "./utils/mock-logger.ts";

const downloadDir = mkdtempSync(join(tmpdir(), "klaid-status-"));
process.env.KLAID_TELEGRAM_BOT_TOKEN = "test-token";
process.env.KLAID_DOWNLOAD_DIR = downloadDir;
after(() => rmSync(downloadDir, { recursive: true, force: true }));

async function setup(
  t: TestContext,
  mode: "video" | "gallery" | "photo" | "failure" = "video",
  messageText = "https://example.com/video",
) {
  const events: string[] = [];
  const edits: unknown[][] = [];
  const videos: unknown[][] = [];
  const deletions: unknown[][] = [];
  const covers: string[] = [];
  const { ctx, mocks } = createMockContext({ messageText });
  const message = ctx.message;
  assert.ok(message);
  const reply = t.mock.method(ctx, "reply", async (...args: Parameters<typeof ctx.reply>) => {
    const ephemeral = args[1]?.ephemeral_message_parameters !== undefined;
    events.push(ephemeral ? "status" : "public");
    return { ...message, message_id: ephemeral ? 0 : 1000, ephemeral_message_id: ephemeral ? 999 : undefined };
  });
  t.mock.method(ctx, "deleteMessage", async () => {
    events.push("delete");
    return true;
  });
  t.mock.method(ctx, "replyWithMediaGroup", async (...args: Parameters<typeof ctx.replyWithMediaGroup>) => {
    events.push("media");
    assert.equal(args[1]?.reply_parameters?.message_id, events.includes("delete") ? undefined : message.message_id);
    return [];
  });
  Object.assign(ctx, {
    replyWithVideo: async (...args: unknown[]) => {
      events.push("media");
      videos.push(args);
      return message;
    },
    replyWithPhoto: async () => {
      events.push("media");
      return message;
    },
    api: {
      deleteMessage: async () => {
        events.push("delete-public");
        return true;
      },
      deleteEphemeralMessage: async (...args: unknown[]) => {
        events.push("delete-status");
        deletions.push(args);
        return true;
      },
      editEphemeralMessageText: async (...args: unknown[]) => {
        events.push("edit");
        edits.push(args);
        return true;
      },
    },
  });
  t.mock.method(childProcess, "execFile", (...args: unknown[]) => {
    events.push("download");
    const executable = args[0];
    const flags = args[1] as string[];
    const callback = args.at(-1) as (error: Error | null, stdout: string, stderr: string) => void;
    if (mode === "failure" || ((mode === "gallery" || mode === "photo") && executable !== "gallery-dl")) {
      callback(new Error("Source rejected download"), "", "Source rejected download");
    } else if (executable === "ffmpeg") {
      covers.push(flags[flags.indexOf("-vf") + 1]);
      writeFileSync(flags.at(-1) ?? "", "cropped cover");
      callback(null, "", "");
    } else if (executable === "ffprobe") {
      callback(null, JSON.stringify({ streams: [{ width: 720, height: 1280 }], format: { duration: "600.2" } }), "");
    } else if (flags.at(-1)?.includes("broken")) {
      callback(new Error("Source rejected download"), "", "Source rejected download");
    } else if (executable === "gallery-dl") {
      const directory = flags[flags.indexOf("-d") + 1];
      writeFileSync(join(directory, "1.jpg"), "photo");
      if (mode === "gallery") for (const n of [10, 2]) writeFileSync(join(directory, `${n}.jpg`), "photo");
      callback(null, "", "");
    } else if (!flags.includes("-o")) {
      callback(null, JSON.stringify({ title: "Test video", duration: 600 }), "");
    } else {
      const output = flags[flags.indexOf("-o") + 1];
      writeFileSync(output.replace("%(ext)s", "mp4"), "video");
      if (flags.includes("--write-thumbnail")) writeFileSync(output.replace("%(ext)s", "jpg"), "cover");
      callback(null, JSON.stringify({ title: "Test video", duration: 600 }), "");
    }
    return { stdin: { end() {} } };
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const { downloadMediaFromMessage } = await import("../download-video.ts");
  const run = (autoDelete = true) =>
    downloadMediaFromMessage(message, message.text ?? "", createMockLogger(), ctx, undefined, autoDelete);
  return { covers, ctx, mocks, message, events, edits, videos, deletions, reply, run };
}

type VideoOptions = {
  caption?: string;
  parse_mode?: string;
  cover?: unknown;
  start_timestamp?: number;
  reply_parameters?: unknown;
  width?: number;
  height?: number;
  duration?: number;
  supports_streaming?: boolean;
};

it("shows the status only to the author and removes it once the video is delivered", async (t) => {
  const { run, events, videos, deletions, reply } = await setup(t);
  await run();
  assert.deepEqual(events.slice(0, 2), ["status", "download"]);
  assert.deepEqual(events.slice(-3), ["delete", "media", "delete-status"]);
  assert.equal(events.includes("public"), false);
  assert.equal(reply.mock.calls[0].arguments[0], "Downloading… Your media will appear shortly.");
  assert.deepEqual(reply.mock.calls[0].arguments[1]?.ephemeral_message_parameters, { receiver_user_id: 789 });
  assert.equal(reply.mock.calls[0].arguments[1]?.disable_notification, true);
  const options = videos[0][1] as VideoOptions;
  assert.equal(options.caption, '@testuser:\n\n<a href="https://example.com/video"><b>Test video</b></a>');
  assert.equal(options.reply_parameters, undefined);
  assert.deepEqual(deletions, [[456, 789, 999]]);
  assert.deepEqual(readdirSync(downloadDir), []);
});

it("removes the status after gallery delivery", async (t) => {
  const { run, events, edits, deletions } = await setup(t, "gallery");
  await run();
  assert.deepEqual(events.slice(-3), ["delete", "media", "delete-status"]);
  assert.deepEqual(deletions, [[456, 789, 999]]);
  assert.deepEqual(edits, []);
  assert.deepEqual(readdirSync(downloadDir), []);
});

it("tells only the author about a failed download and keeps their message", async (t) => {
  const { run, events, edits, reply } = await setup(t, "failure");
  await run();
  assert.equal(events.includes("media"), false);
  assert.equal(events.includes("delete"), false);
  assert.equal(events.includes("public"), false);
  assert.equal(reply.mock.callCount(), 1);
  assert.deepEqual(edits[0].slice(0, 3), [456, 789, 999]);
  assert.match(String(edits[0][3]), /^Couldn't download media/);
  assert.deepEqual(edits[0][4], { link_preview_options: { is_disabled: true } });
  assert.doesNotMatch(String(edits[0][3]), /@testuser/);
});

it("reports an upload failure with the deleted link and still removes downloaded files", async (t) => {
  const { run, ctx, events, edits, deletions } = await setup(t, "gallery");
  t.mock.method(ctx, "replyWithMediaGroup", async () => {
    throw new Error("Upload failed");
  });
  await run();
  assert.match(String(edits[0][3]), /Couldn't send all media/);
  assert.match(String(edits[0][3]), /@testuser: https:\/\/example.com\/video/);
  assert.deepEqual(edits[0][4], { link_preview_options: { url: "https://example.com/video" } });
  assert.equal(events.includes("public"), false);
  assert.deepEqual(deletions, []);
  assert.deepEqual(readdirSync(downloadDir), []);
});

it("sends a failure privately without a status when keeping the original message", async (t) => {
  const { run, events, reply } = await setup(t, "failure");
  await run(false);
  assert.deepEqual(
    events.filter((event) => event !== "download"),
    ["status"],
  );
  assert.match(String(reply.mock.calls[0].arguments[0]), /Couldn't download media/);
});

it("does not add a status when keeping the original message", async (t) => {
  const { run, events, videos } = await setup(t);
  await run(false);
  assert.equal(events.includes("delete"), false);
  assert.equal(events.includes("status"), false);
  assert.notEqual((videos[0][1] as VideoOptions).reply_parameters, undefined);
});

it("replies to the original message when it cannot be deleted", async (t) => {
  const { run, ctx, events, videos } = await setup(t);
  t.mock.method(ctx, "deleteMessage", async () => {
    throw new Error("Missing permission");
  });
  await run();
  assert.ok(events.includes("media"));
  const options = videos[0][1] as VideoOptions;
  assert.notEqual(options.reply_parameters, undefined);
  assert.doesNotMatch(String(options.caption), /@testuser/);
});

it("falls back to a public failure reply when ephemeral messages are refused", async (t) => {
  const { run, ctx, message, events } = await setup(t, "failure");
  const reply = t.mock.method(ctx, "reply", async (...args: Parameters<typeof ctx.reply>) => {
    if (args[1]?.ephemeral_message_parameters) throw new Error("Not enough rights");
    events.push("public");
    return message;
  });
  await run();
  // The refused status is not retried for the failure notice.
  assert.equal(reply.mock.callCount(), 2);
  assert.match(String(reply.mock.calls[1].arguments[0]), /Couldn't download media/);
  assert.equal(reply.mock.calls[1].arguments[1]?.reply_parameters?.message_id, message.message_id);
  assert.equal(events.includes("delete"), false);
});

it("still delivers media when ephemeral messages are refused", async (t) => {
  const { run, ctx, events } = await setup(t);
  t.mock.method(ctx, "reply", async () => {
    throw new Error("Not enough rights");
  });
  await run();
  assert.deepEqual(events.slice(-2), ["delete", "media"]);
});

it("takes back a status that an old Bot API server posted publicly", async (t) => {
  const { run, ctx, message, events } = await setup(t);
  t.mock.method(ctx, "reply", async () => ({ ...message, message_id: 1000 }));
  await run();
  assert.deepEqual(
    events.filter((event) => event !== "download"),
    ["delete-public", "delete", "media"],
  );
});

it("sends a new private notice if the status can no longer be edited", async (t) => {
  const { run, ctx, events, reply } = await setup(t, "failure");
  t.mock.method(ctx.api, "editEphemeralMessageText", async () => {
    throw new Error("Message expired");
  });
  await run();
  assert.equal(reply.mock.callCount(), 2);
  assert.match(String(reply.mock.calls[1].arguments[0]), /Couldn't download media/);
  assert.equal(events.includes("public"), false);
});

it("uses ordinary replies in private chats and for anonymous admins", async (t) => {
  const { run, message, events, reply } = await setup(t, "failure");
  assert.ok(message.from);
  message.from.is_bot = true;
  await run();
  assert.deepEqual(
    events.filter((event) => event !== "download"),
    ["public"],
  );
  assert.equal(reply.mock.calls[0].arguments[1]?.ephemeral_message_parameters, undefined);
});

it("keeps the status in the original topic", async (t) => {
  const { run, message, reply } = await setup(t);
  message.message_thread_id = 42;
  await run();
  assert.equal(reply.mock.calls[0].arguments[1]?.message_thread_id, 42);
});

it("keeps a failure notice that carries the deleted link within Telegram's text limit", async (t) => {
  const { run, ctx, message, edits } = await setup(t);
  message.text = `https://example.com/video ${"x".repeat(4050)}`;
  Object.assign(ctx, {
    replyWithVideo: async () => {
      throw new Error("Upload failed");
    },
  });
  await run();
  assert.ok(String(edits[0][3]).length <= 4096);
  assert.match(String(edits[0][3]), /@testuser: https/);
});

it("sends a single photo as its own message", async (t) => {
  const { run, events } = await setup(t, "photo");
  await run();
  assert.deepEqual(events.slice(-3), ["delete", "media", "delete-status"]);
});

it("delivers media even if the status cannot be removed", async (t) => {
  const { run, ctx, events, edits } = await setup(t, "gallery");
  t.mock.method(ctx.api, "deleteEphemeralMessage", async () => {
    throw new Error("Cannot delete message");
  });
  await run();
  assert.equal(events.at(-1), "media");
  assert.deepEqual(edits, []);
});

it("sends the yt-dlp thumbnail as the cover and starts at the linked time", async (t) => {
  const { run, videos } = await setup(t, "video", "https://example.com/video?t=1m30s");
  await run();
  const media = videos[0][1] as VideoOptions;
  assert.ok(media.cover instanceof InputFile);
  assert.equal(media.start_timestamp, 90);
  assert.deepEqual(readdirSync(downloadDir), []);
});

it("ignores a linked time beyond the end of the video", async (t) => {
  const { run, videos } = await setup(t, "video", "https://example.com/video?t=601");
  await run();
  assert.equal((videos[0][1] as VideoOptions).start_timestamp, undefined);
});

it("sends the real dimensions and a linked title with the video", async (t) => {
  const { run, videos } = await setup(t);
  await run();
  const options = videos[0][1] as VideoOptions;
  assert.deepEqual(
    [options.width, options.height, options.duration, options.supports_streaming],
    [720, 1280, 600, true],
  );
  assert.equal(options.parse_mode, "HTML");
  assert.match(String(options.caption), /<a href="https:\/\/example.com\/video"><b>Test video<\/b><\/a>/);
});

it("shows a chat action while working and stops afterwards", async (t) => {
  const { run, ctx } = await setup(t);
  const action = t.mock.method(ctx, "replyWithChatAction", async () => true as const);
  await run(false);
  assert.equal(action.mock.calls[0].arguments[0], "upload_video");
  const calls = action.mock.callCount();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(action.mock.callCount(), calls);
});

it("delivers the links that work and names the one that failed", async (t) => {
  const { run, events, videos, edits, deletions } = await setup(
    t,
    "video",
    "https://example.com/video https://example.com/broken",
  );
  await run();
  assert.equal(videos.length, 1);
  assert.match(String(edits[0][3]), /^Couldn't download media:\n\nhttps:\/\/example.com\/broken\n/);
  // The author's message and the notice both stay, so the failed link is not lost.
  assert.equal(events.includes("delete"), false);
  assert.deepEqual(deletions, []);
  assert.deepEqual(readdirSync(downloadDir), []);
});

it("splits more than ten videos into albums Telegram accepts", async (t) => {
  const links = Array.from({ length: 12 }, (_, i) => `https://example.com/${i}`).join(" ");
  const { run, ctx } = await setup(t, "video", links);
  const sizes: number[] = [];
  t.mock.method(ctx, "replyWithMediaGroup", async (media: readonly unknown[]) => {
    sizes.push(media.length);
    return [];
  });
  await run();
  assert.deepEqual(sizes, [10, 2]);
});

it("sends gallery photos in their numbered order", async (t) => {
  const { downloadGallery } = await import("../download-gallery.ts");
  await setup(t, "gallery");
  const directory = mkdtempSync(join(tmpdir(), "klaid-order-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const files = await downloadGallery(directory, "https://example.com/gallery");
  assert.deepEqual(
    files.map((file) => file.slice(directory.length + 1)),
    ["1.jpg", "2.jpg", "10.jpg"],
  );
});

it("keeps the author's comment and drops the link the title already has", async (t) => {
  const { run, videos } = await setup(t, "video", "look at https://example.com/video?utm_source=x <3 this");
  await run();
  assert.match(String((videos[0][1] as VideoOptions).caption), /^@testuser: look at\s+&lt;3 this\n\n<a href=/);
});

it("crops the cover to the shape of the video", async (t) => {
  const { run, covers } = await setup(t);
  await run();
  assert.deepEqual(covers, ["crop='min(iw,ih*720/1280)':'min(ih,iw*1280/720)'"]);
  assert.deepEqual(readdirSync(downloadDir), []);
});

it("does not run a downloader for a link into the home network", async (t) => {
  const { run, events, edits } = await setup(t, "video", "https://nas.private.test/video http://192.168.1.1/video");
  await run();
  assert.equal(events.includes("download"), false);
  assert.match(String(edits[0][3]), /^Couldn't download media/);
});
