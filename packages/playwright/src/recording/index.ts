import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, extname } from 'node:path';
import type { Pointer, TargetShift } from '@humanjs/core';
import type { CaptureResult } from './capture';
import {
  generateHumanJS,
  generatePlaywrightTest,
  type HumanJSScriptOptions,
  type PlaywrightTestOptions,
} from './codegen';
import { runFfmpeg } from './ffmpeg';
import { resolveRecordingFormat } from './format';
import type { ImageSize } from './image-size';
import { replaceFile } from './output-file';

export type { HumanJSScriptOptions, PlaywrightTestOptions } from './codegen';
export { generateHumanJS, generatePlaywrightTest } from './codegen';
export { resolveFfmpeg } from './ffmpeg';
export { type RecordingFormat, recordingNeedsFrames, resolveRecordingFormat } from './format';
export type {
  RecordReplayOptions,
  ReplayOptions,
  ReplayResult,
  ReplayStepResult,
  ReplayStepUpdate,
} from './replay';
export { recordReplay, replayTimeline, timelineSecrets } from './replay';

/**
 * Encoding quality preset. Picks the per-frame capture quality + the
 * ffmpeg encode settings used to assemble them into a video.
 *
 * - `'fast'` — JPEG q=85, CRF 23, preset fast (iteration)
 * - `'standard'` — JPEG q=90, CRF 20, preset fast (balanced)
 * - `'high'` (default) — JPEG q=95, CRF 18, preset slow, tune animation (marketing-grade)
 * - `'lossless'` — PNG capture, CRF 12, preset veryslow (archival; huge temp files)
 */
export type RecordingQuality = 'fast' | 'high' | 'lossless' | 'standard';

/** ffmpeg `-preset` values, ordered from fastest to slowest. */
export type FfmpegPreset =
  | 'fast'
  | 'faster'
  | 'medium'
  | 'slow'
  | 'slower'
  | 'superfast'
  | 'ultrafast'
  | 'veryfast'
  | 'veryslow';

/** ffmpeg `-tune` values for libx264. */
export type FfmpegTune =
  | 'animation'
  | 'fastdecode'
  | 'film'
  | 'grain'
  | 'stillimage'
  | 'zerolatency';

interface QualityPreset {
  readonly crf: number;
  readonly preset: FfmpegPreset;
  readonly tune?: FfmpegTune;
  /** Per-frame capture format used to source the frames. */
  readonly captureFormat: 'jpeg' | 'png';
  readonly captureJpegQuality: number;
  /** Target capture FPS — how often to take a screenshot. */
  readonly captureFps: number;
}

/** Quality of a recording that did not ask for one. */
const DEFAULT_QUALITY: RecordingQuality = 'high';

/**
 * How many times as long the list for ffmpeg says that everything takes. It
 * reads still pictures at 25 a second and rounds their times to that, so two
 * of them 33 ms apart could get the same time, and one was lost. This makes a
 * step of the list a millisecond, and the first filter puts the times right.
 */
const LIST_TIME_SCALE = 40;

const QUALITY_PRESETS: Record<RecordingQuality, QualityPreset> = {
  fast: {
    captureFormat: 'jpeg',
    captureJpegQuality: 85,
    captureFps: 24,
    crf: 23,
    preset: 'fast',
  },
  standard: {
    captureFormat: 'jpeg',
    captureJpegQuality: 90,
    captureFps: 30,
    crf: 20,
    preset: 'fast',
  },
  high: {
    captureFormat: 'jpeg',
    captureJpegQuality: 95,
    captureFps: 30,
    crf: 18,
    preset: 'slow',
    // 'animation' suits screen content (large solid regions, sharp edges)
    // better than 'film' which is tuned for live-action grain.
    tune: 'animation',
  },
  lossless: {
    // PNG capture for perceptually lossless source frames. Temp files are
    // 10-20× larger than JPEG; output mp4 still benefits from the extra
    // headroom (no JPEG artifacts to preserve).
    captureFormat: 'png',
    captureJpegQuality: 100,
    captureFps: 30,
    crf: 12,
    preset: 'veryslow',
    tune: 'animation',
  },
};

/** Returns the capture-side settings for a quality preset. */
export function getCaptureSettingsForQuality(quality: RecordingQuality): {
  readonly format: 'jpeg' | 'png';
  readonly quality: number;
  readonly fps: number;
} {
  const preset = QUALITY_PRESETS[quality];
  return {
    format: preset.captureFormat,
    quality: preset.captureJpegQuality,
    fps: preset.captureFps,
  };
}

/** Options for {@link Recording.toVideo}. */
export interface ToVideoOptions {
  /** Encoding quality preset. Defaults to the one the recording was made with. */
  readonly quality?: RecordingQuality;
  /** Override CRF (0–51, lower = better). Defaults to the quality preset's CRF. */
  readonly crf?: number;
  /** Override ffmpeg `-preset`. Defaults to the quality preset's preset. */
  readonly preset?: FfmpegPreset;
  /** Override ffmpeg `-tune`. Defaults to the quality preset's tune (if any). */
  readonly tune?: FfmpegTune;
}

/** Options for {@link Recording.toGif}. */
export interface ToGifOptions {
  /**
   * Frames per second of the output GIF. Defaults to `15` — high enough for
   * smooth motion in most renderers, low enough to keep file size sane.
   * Renderers cap GIF playback around 50fps anyway.
   */
  readonly fps?: number;
  /**
   * Scale the GIF to this width (pixels). Height is computed to preserve
   * aspect ratio. Omit to keep the source viewport size — but most embedded
   * GIFs (README, PR, Slack) look fine at 640–960px and weigh a fraction.
   */
  readonly width?: number;
}

/** One action captured during a recording, as emitted in {@link Timeline.events}. */
export interface TimelineEvent {
  readonly type: string;
  readonly params: Readonly<Record<string, unknown>>;
  /** Offset (ms) from the recording start when the action began. */
  readonly tMs: number;
  readonly durationMs: number;
  /** Error message, present only if the action threw. */
  readonly error?: string;
  /**
   * For `type` / `paste` into an empty field: what it held once the action was
   * done, which is not always the text that went in — a page may reformat it.
   * Exported tests assert it. Kept under the same rules as `inputValue`, and
   * absent when the element has no value (contenteditable) or already had one,
   * because where the new text lands then varies between runs.
   */
  readonly fieldValue?: string;
  /**
   * For `type` / `paste`: the actual text written, captured when
   * `captureInputs` is on (the default). Omitted when capture is off or the
   * target is a password field (always masked). Flows into exported code.
   */
  readonly inputValue?: string;
  /**
   * Present only when the action's target moved while the cursor was on its
   * way to it — one entry per re-aim. The action still landed on the right
   * element; a person making the same reach would not have.
   */
  readonly targetShifts?: readonly TargetShift[];
}

/** Structured action timeline of a recording. */
export interface Timeline {
  readonly version: 1;
  /** Optional label for the recording (used as the generated test's title). */
  readonly name?: string;
  /** The personality's name. On its own, it only identifies a built-in preset. */
  readonly personality: string;
  /** The whole personality, present when it is anything but an unmodified preset. */
  readonly personalityProfile?: import('@humanjs/core').Personality;
  readonly seed: number | string | null;
  readonly speed: string;
  /**
   * Present, as `'touch'`, when the session was pointing with a finger;
   * absent for a mouse. Informational: a replay uses whatever pointer the
   * page it runs on supports, so a timeline recorded on a phone context
   * replays with a mouse on a desktop one, and the other way round.
   */
  readonly pointer?: Pointer;

  /**
   * The size of the page, when it had one of its own. Absent for a page that is
   * as big as its window (`viewport: null`), and in timelines written before it
   * was recorded.
   */
  readonly viewport?: { readonly width: number; readonly height: number };
  readonly durationMs: number;
  readonly events: readonly TimelineEvent[];
}

/** Metadata passed from `human.record()` into the Recording constructor. */
export interface RecordingTimelineSource {
  readonly name?: string;
  readonly personality: string;
  readonly personalityProfile?: Timeline['personalityProfile'];
  readonly seed: number | string | null;
  readonly speed: string;
  readonly pointer?: Pointer;
  readonly viewport?: Timeline['viewport'];
  readonly events: readonly TimelineEvent[];
}

/**
 * A recorded window of a humanized session. Returned by `human.record(cb)`.
 *
 * A Recording can hold a frame capture (`hasVideo === true`) OR be
 * timeline-only (`hasVideo === false`). `toVideo()` / `toGif()` require a
 * capture; `toTimeline()` and `.timeline` work either way.
 *
 * The video exporters are repeatable and interleavable — they read the
 * captured frames without consuming them. Calling `dispose()` is OPTIONAL:
 * the frames are also deleted when the process exits, so casual scripts can
 * skip it entirely. Call `dispose()` (or use `await using`) when you want to
 * release them sooner — long-running services, batch jobs, etc.
 */
export class Recording {
  readonly #capture: CaptureResult | null;
  readonly #windowStartMs: number;
  readonly #windowEndMs: number;
  readonly #timelineSource: RecordingTimelineSource;
  // Frames live on disk until `dispose()` is called. Exporters
  // (`toVideo`, `toGif`) are repeatable and interleavable — they read the
  // same frame source, they don't consume it.
  #disposed = false;
  /** How many exports have started, to give each its own working files. */
  #exports = 0;

  constructor(
    capture: CaptureResult | null,
    windowStartMs: number,
    windowEndMs: number,
    timelineSource: RecordingTimelineSource,
  ) {
    this.#capture = capture;
    this.#windowStartMs = windowStartMs;
    this.#windowEndMs = windowEndMs;
    this.#timelineSource = timelineSource;
  }

  /** Wall-clock duration of the recorded window. */
  get durationMs(): number {
    return this.#windowEndMs - this.#windowStartMs;
  }

  /** True if frames were captured during this recording. */
  get hasVideo(): boolean {
    return this.#capture !== null;
  }

  /**
   * The structured action timeline of this recording — same data that
   * `toTimeline()` writes to disk.
   */
  get timeline(): Timeline {
    return {
      version: 1,
      ...(this.#timelineSource.name !== undefined ? { name: this.#timelineSource.name } : {}),
      personality: this.#timelineSource.personality,
      ...(this.#timelineSource.personalityProfile
        ? { personalityProfile: this.#timelineSource.personalityProfile }
        : {}),
      seed: this.#timelineSource.seed,
      speed: this.#timelineSource.speed,
      ...(this.#timelineSource.pointer === 'touch' ? { pointer: 'touch' as const } : {}),
      ...(this.#timelineSource.viewport ? { viewport: this.#timelineSource.viewport } : {}),
      durationMs: this.durationMs,
      events: this.#timelineSource.events,
    };
  }

  /**
   * Writes the recording to `outputPath` in the format its extension asks for:
   *
   * - `.mp4`, `.webm` — video, as {@link toVideo}
   * - `.gif` — animated GIF, as {@link toGif}
   * - `.json` — the timeline, as {@link toTimeline}
   * - `.spec.ts`, `.test.ts` — a Playwright test, as {@link toPlaywright}
   * - `.ts` — a HumanJS script, as {@link toHumanJS}
   *
   * An unsupported extension is refused before anything is written. Call the
   * exporter itself when you need its options.
   *
   * @returns the resolved output path.
   */
  async save(outputPath: string): Promise<string> {
    switch (resolveRecordingFormat(outputPath)) {
      case 'video':
        return this.toVideo(outputPath);
      case 'gif':
        return this.toGif(outputPath);
      case 'timeline':
        return this.toTimeline(outputPath);
      case 'playwright':
        return this.toPlaywright(outputPath);
      case 'humanjs':
        return this.toHumanJS(outputPath);
    }
  }

  /**
   * Assembles the captured frames into a video at `outputPath`. The output
   * format is inferred from the extension — `.mp4` (H.264, re-encoded
   * with the configured quality) or `.webm` (VP9).
   *
   * Encodes at the quality the recording was made with unless `options` says
   * otherwise. An `.mp4` needs even sides, so an odd viewport loses its last
   * column or row of pixels.
   *
   * Repeatable and interleavable with `toGif()` — the frame source is read,
   * not consumed. Frames live until you call `dispose()` (or `await using`
   * goes out of scope, or the process exits).
   *
   * @returns the resolved output path.
   */
  async toVideo(outputPath: string, options: ToVideoOptions = {}): Promise<string> {
    const capture = this.#requireFrames('toVideo');
    const ext = extname(outputPath).toLowerCase();
    if (ext !== '.mp4' && ext !== '.webm') {
      throw new Error(`Unsupported output extension: ${ext || '(none)'}. Use .mp4 or .webm.`);
    }

    const preset = QUALITY_PRESETS[options.quality ?? capture.preset ?? DEFAULT_QUALITY];
    const crf = options.crf ?? preset.crf;
    const ffmpegPreset = options.preset ?? preset.preset;
    const tune = options.tune ?? preset.tune;

    const source = await this.#exportSource(capture, capture.fps);

    // Frames arrive unevenly: a busy page is shot less often, and a still one
    // is stored once however long it stays still. `fps` turns that into a
    // constant rate by repeating the frame on screen, which costs the encoder
    // next to nothing and is what makes the file last as long as the session.
    // With a variable rate, the final still picture of a recording is cut off
    // in players that trust the header.
    const filters = [...source.filters, `fps=${capture.fps}`];
    const args: string[] = ['-y', ...source.input];

    if (ext === '.mp4') {
      // yuv420p stores colour for every second pixel, so h264 refuses an odd
      // side. Cropping the spare pixel keeps the rest exactly as it was;
      // scaling to fit would resample, and blur, the whole picture.
      filters.push('crop=trunc(iw/2)*2:trunc(ih/2)*2:0:0');
      args.push('-vf', filters.join(','));
      args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p');
      args.push('-crf', String(crf), '-preset', ffmpegPreset);
      if (tune) args.push('-tune', tune);
      args.push('-movflags', '+faststart');
    } else {
      // .webm via libvpx-vp9 — lossless friendly, good gradient handling.
      args.push('-vf', filters.join(','));
      args.push('-c:v', 'libvpx-vp9', '-pix_fmt', 'yuv420p');
      args.push('-crf', String(crf), '-b:v', '0');
      args.push(
        '-deadline',
        ffmpegPreset === 'fast' || ffmpegPreset === 'veryfast' ? 'realtime' : 'good',
      );
    }

    await replaceFile(outputPath, (path) =>
      runFfmpeg([...args, '-t', source.seconds, '-f', ext.slice(1), path]),
    );
    return outputPath;
  }

  /**
   * Assembles the captured frames into an animated GIF at `outputPath`.
   * Optimized for embedding in READMEs, PRs, Slack, and docs — uses a
   * per-recording palette (`palettegen` + `paletteuse`) with Bayer dithering
   * so gradients stay smooth without exploding the file size.
   *
   * Repeatable and interleavable with `toVideo()` — call them in any order,
   * any number of times. Frames live until you call `dispose()`.
   *
   * @returns the resolved output path.
   */
  async toGif(outputPath: string, options: ToGifOptions = {}): Promise<string> {
    const capture = this.#requireFrames('toGif');
    const ext = extname(outputPath).toLowerCase();
    if (ext !== '.gif') {
      throw new Error(`Unsupported output extension: ${ext || '(none)'}. Use .gif.`);
    }

    const { fps = 15, width } = options;
    const source = await this.#exportSource(capture, fps);

    const filterSteps: string[] = [...source.filters, `fps=${fps}`];
    if (width !== undefined) {
      filterSteps.push(`scale=${width}:-1:flags=lanczos`);
    }
    const preFilter = filterSteps.join(',');

    // Two passes over the frames rather than one graph that splits them. The
    // palette is only known once every frame has been seen, so a single graph
    // has to hold all of them, uncompressed, until then: several gigabytes
    // for a minute at 1080p.
    //
    // `stats_mode=diff` weights changing pixels more heavily so the palette
    // favors regions that actually move. It does so by counting the colour a
    // pixel changes *from*, which misses whatever is on screen at the end: a
    // dialog that opens and stays would be painted in somebody else's colours.
    // One extra frame that differs everywhere (it is transparent) makes the
    // last picture count too. Bayer dither at scale 5 is the usual sweet spot
    // for screen content (sharp edges, large flat regions).
    const palettePath = `${source.name}-palette.png`;
    await runFfmpeg([
      '-y',
      ...source.input,
      '-vf',
      `${preFilter},trim=duration=${source.seconds},format=rgba,tpad=stop=1:color=black@0,` +
        'palettegen=stats_mode=diff',
      '-frames:v',
      '1',
      palettePath,
    ]);
    await replaceFile(outputPath, (path) =>
      runFfmpeg([
        '-y',
        ...source.input,
        '-i',
        palettePath,
        '-filter_complex',
        `[0:v]${preFilter}[frames];[frames][1:v]paletteuse=dither=bayer:bayer_scale=5`,
        '-loop',
        '0',
        '-t',
        source.seconds,
        '-f',
        'gif',
        path,
      ]),
    );

    return outputPath;
  }

  /** The captured frames, or the reason this recording has none to export. */
  #requireFrames(exporter: 'toGif' | 'toVideo'): CaptureResult {
    if (this.#disposed) {
      throw new Error(
        `Recording.${exporter}() called after dispose() — the source frames are gone.`,
      );
    }
    if (this.#capture === null) {
      throw new Error(
        `Recording.${exporter}() requires video capture, which was disabled for this recording. ` +
          'Call `human.record(cb)` (default captures video) or pass a video or GIF `output` to ' +
          "@humanjs/recorder's `record()`. `toTimeline()` and `.timeline` work without capture.",
      );
    }
    if (this.#capture.frames.length === 0) {
      throw new Error(
        'No frames were captured. The recording window may have been too short, ' +
          'or the page may not have rendered any frames before the callback completed.',
      );
    }
    return this.#capture;
  }

  /**
   * Describes the frames to ffmpeg: a list of files with how long each one
   * stays on screen. Written once per export, under a name of its own, so two
   * exports of one recording can run at the same time.
   *
   * @param fps The frame rate of the export.
   */
  async #exportSource(
    capture: CaptureResult,
    fps: number,
  ): Promise<{
    /** Where this export can put its own working files; add an extension. */
    readonly name: string;
    readonly input: readonly string[];
    /** Filters that put every frame at its size and its time. They go before any other. */
    readonly filters: readonly string[];
    /**
     * How long the recording is, in seconds, for ffmpeg to stop there. The list
     * alone does not settle it: how long the final picture stays is something
     * ffmpeg versions disagree on. Recent ones hold it twice, and one from
     * 2018 for all the time that the list says.
     */
    readonly seconds: string;
  }> {
    this.#exports += 1;
    const name = `${capture.dir}/export-${this.#exports}`;
    const list = `${name}.txt`;
    // ffmpeg moves a picture to the nearest frame of the export. For one that
    // came just before the end that can be the end itself, where the file is
    // cut. With a frame to itself the last picture is always in the file.
    const lastTMs = capture.frames.at(-1)?.tMs ?? 0;
    const totalMs = Math.max(capture.stoppedAtMs - capture.startedAtMs, lastTMs + 1000 / fps);
    await writeFile(list, buildConcatFile(capture.frames, totalMs), 'utf8');
    const canvas = canvasFor(capture.frames);
    return {
      name,
      // ffmpeg starts its filters over when the size of the frames changes, and
      // `fps` with them, which then forgets what it was in the middle of. The
      // one filter that gets the frames as they come is told to expect that.
      //
      // And it takes a step of more than 30 hours for a mistake in the times,
      // and drops what follows. In the list, 45 minutes are that long.
      input: [
        ...(canvas === null ? [] : ['-reinit_filter', '0']),
        ...['-dts_error_threshold', '1000000000'],
        ...['-f', 'concat', '-safe', '0', '-i', list],
      ],
      filters: [
        ...(canvas === null
          ? []
          : [`pad=${canvas.width}:${canvas.height}:(ow-iw)/2:(oh-ih)/2:eval=frame`]),
        ...['settb=1/1000000', `setpts=PTS/${LIST_TIME_SCALE}`],
      ],
      seconds: (totalMs / 1000).toFixed(3),
    };
  }

  /**
   * Writes the structured action timeline to `outputPath` as JSON.
   * Independent of `toVideo()` / `toGif()` — call before, after, in between,
   * or instead. Safe to call multiple times. Unaffected by `dispose()`
   * (the timeline lives in memory, not in the captured-frames temp dir).
   *
   * @returns the resolved output path.
   */
  async toTimeline(outputPath: string): Promise<string> {
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, `${JSON.stringify(this.timeline, null, 2)}\n`, 'utf8');
    return outputPath;
  }

  /**
   * Generates a standalone, runnable HumanJS script from the timeline and
   * writes it to `outputPath`. String selectors round-trip verbatim; typed
   * values are included when `captureInputs` was on (passwords masked).
   *
   * `{ flow: true }` writes a flow for `npx @humanjs/cli run` instead, which
   * opens the browser itself.
   *
   * Independent of frame capture — works on timeline-only recordings and is
   * unaffected by `dispose()`.
   *
   * @returns the resolved output path.
   */
  async toHumanJS(outputPath: string, options?: HumanJSScriptOptions): Promise<string> {
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, generateHumanJS(this.timeline, options), 'utf8');
    return outputPath;
  }

  /**
   * Generates a `@playwright/test` spec from the timeline — a humanized test
   * (uses `createHuman` + `human.*`), not raw Playwright — and writes it to
   * `outputPath`. Runs instant in CI / recorded speed locally, drops timing
   * `sleep()`s (pass `{ keepSleeps: true }` to keep them), and derives the
   * assertions it safely can.
   *
   * Independent of frame capture — works on timeline-only recordings and is
   * unaffected by `dispose()`.
   *
   * @returns the resolved output path.
   */
  async toPlaywright(outputPath: string, options?: PlaywrightTestOptions): Promise<string> {
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, generatePlaywrightTest(this.timeline, options), 'utf8');
    return outputPath;
  }

  /**
   * Releases the captured-frames temp directory. After this call, `toVideo()`
   * and `toGif()` throw — but `toTimeline()` and the in-memory `timeline`
   * still work because those don't depend on the frames.
   *
   * **Optional.** Frames that were not disposed are deleted when the process
   * exits, so casual scripts can skip this entirely. Call it explicitly when
   * you want to release frames proactively (long-running services, batch
   * jobs, or anywhere you want predictable disk usage).
   *
   * Idempotent. Safe to call on a Recording that never had a capture
   * (timeline-only mode) — no-op there.
   *
   * Also wired to `Symbol.asyncDispose`, so the explicit-resource-management
   * `await using` syntax (TypeScript ≥ 5.2 / Node ≥ 20.4) works:
   *
   * ```ts
   * await using rec = await human.record(fn);
   * await rec.toVideo('demo.mp4');
   * await rec.toGif('demo.gif');
   * // frames cleaned up automatically when `rec` goes out of scope
   * ```
   */
  async dispose(): Promise<void> {
    if (this.#disposed) return;
    await this.#capture?.cleanup();
    this.#disposed = true;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.dispose();
  }
}

/**
 * The size of a video of these frames: room for the widest and for the tallest,
 * so that a page that changed size on the way is shown whole and at its own
 * scale. Null when they are all alike and there is nothing to do.
 */
function canvasFor(frames: CaptureResult['frames']): ImageSize | null {
  const sizes = frames.flatMap(({ size }) => size ?? []);
  const canvas = sizes.reduce(
    (room, { width, height }) => ({
      width: Math.max(room.width, width),
      height: Math.max(room.height, height),
    }),
    { width: 0, height: 0 },
  );
  const fills = ({ width, height }: ImageSize): boolean =>
    width === canvas.width && height === canvas.height;
  if (sizes.every(fills)) return null;
  // Colour is stored for every second pixel, and `pad` would round an odd side
  // down, to less than the frame it has to hold.
  const even = (side: number): number => side + (side % 2);
  return { width: even(canvas.width), height: even(canvas.height) };
}

/**
 * Builds an ffmpeg concat-demuxer file describing each captured frame and
 * its duration in seconds, `LIST_TIME_SCALE` times as long as it is. The last
 * frame's duration is the gap to the stop timestamp, and the first one is on
 * screen from the very start: if it came late there is nothing else to show
 * before it, and leaving the gap out would make the file shorter than the
 * recording.
 *
 * Exported for its tests, not part of the package's API.
 */
export function buildConcatFile(
  frames: readonly { readonly path: string; readonly tMs: number }[],
  totalMs: number,
): string {
  const lines: string[] = [];
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i] as { readonly path: string; readonly tMs: number };
    const next = frames[i + 1];
    const nextTMs = next ? next.tMs : totalMs;
    const fromMs = i === 0 ? 0 : frame.tMs;
    const durationS = (LIST_TIME_SCALE * Math.max(1, nextTMs - fromMs)) / 1000;
    lines.push(`file '${frame.path.replaceAll("'", "'\\''")}'`);
    lines.push(`duration ${durationS.toFixed(6)}`);
  }
  // ffmpeg's concat demuxer requires the final entry repeated without
  // duration so the encoder doesn't drop the last frame.
  const last = frames[frames.length - 1];
  if (last) {
    lines.push(`file '${last.path.replaceAll("'", "'\\''")}'`);
  }
  return `${lines.join('\n')}\n`;
}
