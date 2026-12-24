import assert from "node:assert/strict";
import { it } from "node:test";
import { cleanSubtitles } from "../subtitles.ts";

it("removes the repeated lines of scrolling automatic captions", () => {
  const srt = `1
00:00:00,180 --> 00:00:03,569
 
We've got Wouber.

2
00:00:03,569 --> 00:00:03,579
We've got Wouber.
 

3
00:00:03,579 --> 00:00:07,490
We've got Wouber.
Here we go. [laughter]

4
00:00:07,490 --> 00:00:07,500
Here we go. [laughter]
 

5
00:00:07,500 --> 00:00:09,250
Here we go. [laughter]
 
`;
  assert.equal(
    cleanSubtitles(srt),
    `1
00:00:00,180 --> 00:00:03,569
We've got Wouber.

2
00:00:03,579 --> 00:00:09,250
Here we go. [laughter]
`,
  );
});

it("keeps written subtitles as they are, also when a line is said twice", () => {
  const srt = `1
00:00:01,000 --> 00:00:02,000
No.

2
00:00:02,000 --> 00:00:03,000
No.

3
00:00:24,736 --> 00:00:28,381
Which is what I, as a speaker
at today's conference,

4
00:01:00,000 --> 00:01:01,000
2014
`;
  assert.equal(cleanSubtitles(srt), srt);
  assert.equal(cleanSubtitles(srt.replaceAll("\n", "\r\n")), srt);
});

it("leaves out cues that only describe sounds", () => {
  assert.equal(
    cleanSubtitles(
      "1\n00:00:01,000 --> 00:00:02,000\n[Music]\n\n2\n00:00:02,000 --> 00:00:03,000\n♪♪\n\n3\n00:00:03,000 --> 00:00:04,000\n(applause)\n",
    ),
    "",
  );
  assert.equal(cleanSubtitles(""), "");
});
