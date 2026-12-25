/**
 * The side-by-side video: one script on one page, recorded twice. The only
 * difference between the two recordings is `speed`, and nothing in them is
 * retimed, so the clocks on screen are the real ones.
 *
 * Run from the repo root with:
 *   pnpm demo:video
 *
 * It writes the video and its poster where the landing serves them from.
 *
 * `app.html` is the page both lanes drive. `stage.html` puts the recordings
 * next to each other; it can draw any moment of the video on its own, so the
 * frames are rendered one by one and none is lost on a busy machine. The
 * recordings are made in real time, and do lose some: run it on an idle one.
 */

import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, type Human, resolveFfmpeg } from '@humanjs/playwright';
import { record } from '@humanjs/recorder';
import type { Page } from 'playwright';

const OUTPUT_DIR = fileURLToPath(new URL('../../apps/web/public/video/', import.meta.url));
const VIDEO = join(OUTPUT_DIR, 'playwright-and-humanjs.mp4');
const POSTER = join(OUTPUT_DIR, 'playwright-and-humanjs.jpg');

const FPS = 30;
/** Seconds of title before the lanes start. */
const OPENING = 2.6;
/** Seconds both lanes stay on screen once they are done. */
const HOLD = 1.4;
/** Seconds of closing card, its entrance included. */
const CLOSING = 4;

/** Pinned: the same paths and the same typo every time. */
const SEED = 'side-by-side-29';

/** The script. Each step is shown under the lanes while it runs. */
const STEPS: readonly (readonly [
  code: string,
  run: (human: Human, page: Page) => Promise<unknown>,
])[] = [
  ["human.read('#intro')", (human) => human.read('#intro')],
  [
    "human.click(button('Invite someone'))",
    (human, page) => human.click(page.getByRole('button', { name: 'Invite someone' })),
  ],
  [
    "human.type(label('Name'), 'Ada Lovelace')",
    (human, page) => human.type(page.getByLabel('Name'), 'Ada Lovelace'),
  ],
  [
    "human.type(label('Email'), 'ada@notebook.example')",
    (human, page) => human.type(page.getByLabel('Email'), 'ada@notebook.example'),
  ],
  ["human.check(label('Can edit'))", (human, page) => human.check(page.getByLabel('Can edit'))],
  [
    "human.check(label('Send a welcome note'))",
    (human, page) => human.check(page.getByLabel('Send a welcome note')),
  ],
  [
    "human.click(button('Send invite'))",
    (human, page) => human.click(page.getByRole('button', { name: 'Send invite' })),
  ],
  ["human.scroll('#invited')", (human) => human.scroll('#invited')],
];

/** One recording, as `stage.html` takes it. */
interface Lane {
  readonly frames: readonly string[];
  /** When its last step ended. The frames go on a little longer. */
  readonly seconds: number;
  readonly steps: readonly { readonly code: string; readonly from: number; readonly to: number }[];
}

async function ffmpeg(...args: string[]): Promise<void> {
  const child = spawn(await resolveFfmpeg(), ['-v', 'error', '-y', ...args], { stdio: 'inherit' });
  const code = await new Promise((done, fail) => child.on('error', fail).on('close', done));
  if (code !== 0) throw new Error(`ffmpeg ended with code ${code}`);
}

async function recordLane(speed: 'human' | 'instant', dir: string): Promise<Lane> {
  const recording = await record(
    {
      url: new URL('app.html', import.meta.url).href,
      output: join(dir, `${speed}.mp4`),
      quality: 'lossless',
      speed,
      personality: 'careful',
      seed: SEED,
      viewport: { width: 880, height: 760 },
      cursor: { size: 34 },
      headless: true,
    },
    async (human, page) => {
      for (const [, run] of STEPS) await run(human, page);
      // The last step is over; let the page finish showing it.
      await page.waitForTimeout(700);
    },
  );
  const events = recording.timeline.events.filter((event) => event.type !== 'goto');
  if (events.length !== STEPS.length)
    throw new Error(`${events.length} events for ${STEPS.length} steps`);

  const frames = join(dir, speed);
  await mkdir(frames);
  await ffmpeg('-i', join(dir, `${speed}.mp4`), '-r', String(FPS), join(frames, '%05d.png'));
  const steps = events.map(({ tMs, durationMs }, i) => ({
    code: STEPS[i]?.[0] ?? '',
    from: tMs / 1000,
    to: (tMs + durationMs) / 1000,
  }));
  return {
    frames: (await readdir(frames)).sort().map((name) => pathToFileURL(join(frames, name)).href),
    seconds: Math.max(...steps.map(({ to }) => to)),
    steps,
  };
}

/** Draws every frame of the video into `dir`, a few pages at a time. */
async function renderStage(left: Lane, right: Lane, dir: string): Promise<void> {
  const total = Math.round((OPENING + right.seconds + HOLD + CLOSING) * FPS);
  let next = 0;
  const browser = await chromium.launch();
  try {
    const draw = async (): Promise<void> => {
      const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
      await page.goto(new URL('stage.html', import.meta.url).href);
      const stage = JSON.stringify({ left, right, opening: OPENING, hold: HOLD });
      await page.evaluate(`setUp(${stage})`);
      while (next < total) {
        const index = next++;
        await page.evaluate(`render(${index / FPS})`);
        const path = join(dir, `${String(index).padStart(5, '0')}.jpg`);
        await page.screenshot({ path, type: 'jpeg', quality: 97 });
      }
    };
    await Promise.all([draw(), draw(), draw(), draw()]);
  } finally {
    await browser.close();
  }
}

const dir = await mkdtemp(join(tmpdir(), 'humanjs-video-'));
try {
  console.log('Recording both lanes…');
  const left = await recordLane('instant', dir);
  const right = await recordLane('human', dir);
  console.log(
    `Playwright ${left.seconds.toFixed(1)} s, HumanJS ${right.seconds.toFixed(1)} s. Drawing…`,
  );

  const frames = join(dir, 'video');
  await mkdir(frames);
  await renderStage(left, right, frames);
  await mkdir(OUTPUT_DIR, { recursive: true });
  const video = ['-framerate', String(FPS), '-i', join(frames, '%05d.jpg'), '-c:v', 'libx264'];
  const quality = [
    '-preset',
    'veryslow',
    '-crf',
    '21',
    '-tune',
    'animation',
    '-pix_fmt',
    'yuv420p',
  ];
  await ffmpeg(...video, ...quality, '-movflags', '+faststart', VIDEO);
  // Halfway through the typing: both lanes on screen, and one long done.
  const at = String(OPENING + (right.steps[3]?.from ?? 0));
  await ffmpeg('-ss', at, '-i', VIDEO, '-frames:v', '1', '-q:v', '3', POSTER);
  console.log(`Wrote ${relative(process.cwd(), VIDEO)} and its poster.`);
} finally {
  await rm(dir, { recursive: true, force: true });
}
