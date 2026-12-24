import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { childEnv } from "./utils/child-env.ts";

const BURN_TIMEOUT_MS = 10 * 60_000;
/** YouTube's automatic captions have 10 ms cues between the real ones. */
const SHORTEST_CUE_MS = 50;
/** "[Music]", "(applause)", "♪" */
const SOUND_ONLY = /^(?:\[[^\]]*\]|\([^)]*\)|[♪♫\s]+)$/;
/** Sizes are for libass' default 288 px high canvas, so this is about 6% of the picture. */
const STYLE = "FontName=DejaVu Sans,FontSize=16,Bold=1,Outline=1.2,Shadow=0,MarginV=16";

interface Cue {
  start: string;
  end: string;
  lines: string[];
}

function toMs(time: string): number {
  const [hours, minutes, seconds, ms] = time.split(/[:,]/).map(Number);
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + ms;
}

/**
 * Tidies an SRT file: automatic captions scroll, so each cue repeats the line before it, and sound descriptions on
 * their own are not worth showing. Returns an empty string if nothing is left.
 */
export function cleanSubtitles(srt: string): string {
  const cues: Cue[] = [];
  let previousLine: string | undefined;

  // split() with groups gives: text before, start, end, text, start, end, text…
  const parts = srt.replace(/\r/g, "").split(/^(?:\d+\n)?(\d+:\d\d:\d\d,\d{3}) --> (\d+:\d\d:\d\d,\d{3}).*$/m);
  for (let i = 1; i < parts.length; i += 3) {
    const [start, end, text] = parts.slice(i, i + 3);
    if (toMs(end) - toMs(start) < SHORTEST_CUE_MS) continue;

    const rawLines = text.replace(/^\n|\n\n$|\n$/g, "").split("\n");
    let lines = rawLines.map((line) => line.trim()).filter(Boolean);
    if (rawLines.length > 1 && lines[0] === previousLine) lines = lines.slice(1);
    if (!lines.length) {
      // The same line stays on screen.
      const last = cues.at(-1);
      if (last && last.lines.at(-1) === previousLine) last.end = end;
      continue;
    }
    previousLine = lines.at(-1);
    if (!lines.every((line) => SOUND_ONLY.test(line))) cues.push({ start, end, lines });
  }

  return cues.map(({ start, end, lines }, i) => `${i + 1}\n${start} --> ${end}\n${lines.join("\n")}\n`).join("\n");
}

function escapeFilterPath(filePath: string): string {
  return filePath.replace(/([:\\[\]'])/g, "\\$1");
}

/** Draws the subtitles into a copy of the video. Returns its path, or null if there is nothing to draw. */
export async function burnSubtitles(videoPath: string, subtitlePath: string): Promise<string | null> {
  const subtitles = cleanSubtitles(readFileSync(subtitlePath, "utf8"));
  if (!subtitles) return null;
  writeFileSync(subtitlePath, subtitles);

  const outputPath = videoPath.replace(/\.mp4$/, ".subs.mp4");
  await new Promise<void>((resolve, reject) => {
    execFile(
      "ffmpeg",
      [
        "-v",
        "error",
        "-i",
        videoPath,
        "-vf",
        `subtitles=${escapeFilterPath(subtitlePath)}:force_style='${STYLE}'`,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "23",
        "-c:a",
        "copy",
        "-movflags",
        "+faststart",
        "-y",
        outputPath,
      ],
      { timeout: BURN_TIMEOUT_MS, env: childEnv() },
      (error) => (error ? reject(error) : resolve()),
    );
  });
  return outputPath;
}
