---
name: pr-video
description: "PR video: record a demo of the real built extension with `bun run verify record` and attach it to the pull request. Use when the user asks for a video, demo or screen recording of a change, or when a commit changes UI that a PR's existing video shows."
---

# PR video

A PR video is a **film of the built extension**, driven by a **story**: a short TypeScript file that clicks through the change the way a user would. `bun run verify record` handles the browser, seed data, cursor, captions, sharp 2560×1712 output and encoding, so the story is the only thing you write. It films on a frozen clock, one frame at a time, so motion stays smooth however slow the machine is; a take therefore runs longer than the video.

One PR gets one video. In a stack, each PR's video shows only that PR's change.

## 1. Settle the UI

If the user has not yet seen new or restyled UI, show them a screenshot and get their answer first; every later UI change means another recording. Commit the UI, then build (`bun run build`).

Done when the build is newer than the last UI commit and no UI question is open.

## 2. Write the story

Save it as `.verify-evidence/<task>/story.ts` (gitignored) and keep it: re-recording is then one command. The recorder holds no stories of its own, so anything specific to your change belongs in this file.

```ts
export default async ({ page, goto, caption, hover, click, type, hold }) => {
    await goto("settings"); // a `verify goto` target
    caption("Turn on advanced view");
    await hold(1200);
    await click(page.getByRole("switch").last()); // any Playwright locator
    await page.getByRole("switch", { checked: true }).last().waitFor();
    await hold(2500);
};
```

- **Route:** start where a user starts (usually `daily`) and reach each screen by clicking. Read the page components for what is clickable; many table rows are plain text.
- **Hover-only controls:** `await hover(row)`, hold about 0.7s, then click. Otherwise the video shows a click on empty space.
- **Order:** go from the smallest effect to the largest, so one step's result does not empty the next step's screen.
- **Proof:** after each action that changes data, `waitFor` the visible result, then hold on it. Finish on a screen that shows the total effect.
- **Values:** seed data moves with today's date. Read counts, totals and dates from the page (`await rows.count()`), and keep them out of captions.
- **Pacing:** 20–45s in total. Hold about 1.2s on a new screen, 1.8s on a dialog, 2.5s on a result.
- **Captions:** one per part, saying what the viewer is about to see. Call it before the click that opens that part. They replace title cards and intros.

Done when every user-visible change in the PR has a step, or you can say why it is left out.

## 3. Record

```bash
bun run verify record .verify-evidence/<task>/story.ts
```

The story is rehearsed first, so a wrong locator fails within seconds and writes the page to `failure.aria.txt`: take the right locator from there. Seed data, language and output are options (`--help`). For a branch in another worktree that lacks this command, run it from a checkout that has it and pass `--project <worktree>`.

Done when it exits 0 without warnings.

## 4. Inspect

Open **every** still in `demo-steps/` at full size. Each shows the frame before the action on the left and the outcome on the right. Check that:

- the right side shows what the caption promises, and the numbers agree with the earlier stills;
- the labels, buttons and icons match the current code;
- nothing is loading, cut off, or hidden behind a tooltip or overlay.

Then check **motion**, which stills hide. For at least one click and every hover or animation the PR adds, extract a second of frames (`ffmpeg -ss <s> -t 1 -i demo.mp4 -vf "fps=10,scale=800:-2,tile=4x3" -frames:v 1 motion.png`) and confirm the order: the cursor travels, arrives, the ripple starts, and only then the page reacts. Fix the story and record again on any mismatch.

Done when every still and motion strip has been opened and passes.

## 5. Attach

Show the user the video in your reply. When the video is meant for the PR, upload it as a GitHub attachment, which plays inline:

```bash
cd <dir with demo.mp4> && gh pr edit <n> --attach ./demo.mp4
```

This appends to the existing body. When replacing an older video, remove its URL from the body in the same edit.

Done when `gh pr view <n> --json body` shows the old text intact plus exactly one video URL.
