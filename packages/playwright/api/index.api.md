# @humanjs/playwright

Generated from the built declarations by `pnpm api:update`. Do not edit.

## Exports

- `ActionResult from '@humanjs/core'`
- `ActionType from '@humanjs/core'`
- `BezierPathOptions from '@humanjs/core'`
- `Browser from 'playwright'`
- `BrowserContext from 'playwright'`
- `BrowserContextOptions from 'playwright'`
- `ClickResult`
- `ComputeReadingDwellOptions from '@humanjs/core'`
- `CreateHumanOptions`
- `DwellProfile from '@humanjs/core'`
- `ElementHandle from 'playwright'`
- `FfmpegPreset`
- `FfmpegTune`
- `Human`
- `HumanAction from '@humanjs/core'`
- `HumanJSScriptOptions`
- `HumanPlugin from '@humanjs/core'`
- `HumanRecordOptions`
- `HumanizePathOptions from '@humanjs/core'`
- `InstallMouseHelperOptions`
- `KeyModifier`
- `KeyName`
- `KeyOrChord`
- `Keystroke from '@humanjs/core'`
- `KnownActionType from '@humanjs/core'`
- `LaunchOptions from 'playwright'`
- `Locator from 'playwright'`
- `MouseProfile from '@humanjs/core'`
- `MouseTarget`
- `MyBrowser`
- `MyBrowserName`
- `MyBrowserOptions`
- `MyBrowserWindow`
- `Page from 'playwright'`
- `Personality from '@humanjs/core'`
- `PersonalityConfig from '@humanjs/core'`
- `PersonalityExtension from '@humanjs/core'`
- `PlanTypingOptions from '@humanjs/core'`
- `PlaywrightTestOptions`
- `PluginContext from '@humanjs/core'`
- `Point from '@humanjs/core'`
- `Pointer from '@humanjs/core'`
- `PresetName from '@humanjs/core'`
- `PressResult`
- `ReadKind from '@humanjs/core'`
- `ReadOptions`
- `ReadResult`
- `ReadTarget`
- `ReadingProfile from '@humanjs/core'`
- `RecordReplayOptions`
- `Recording`
- `RecordingFormat`
- `RecordingQuality`
- `ReplayOptions`
- `ReplayResult`
- `ReplayStepResult`
- `ReplayStepUpdate`
- `Rng from '@humanjs/core'`
- `ScrollOptions`
- `ScrollProfile from '@humanjs/core'`
- `ScrollResult`
- `ScrollSegment from '@humanjs/core'`
- `ScrollTarget`
- `SelectOptionValues`
- `SelectTextOptions`
- `Speed`
- `TargetShift from '@humanjs/core'`
- `Timeline`
- `TimelineEvent`
- `ToGifOptions`
- `ToVideoOptions`
- `TypingProfile from '@humanjs/core'`
- `UploadFiles`
- `_SECRET_FIELDS (SECRET_FIELDS)`
- `applyMicroJitter from '@humanjs/core'`
- `applyVelocityProfile from '@humanjs/core'`
- `bezierPath from '@humanjs/core'`
- `blend from '@humanjs/core'`
- `careful from '@humanjs/core'`
- `chromium from 'playwright'`
- `computeReadingDwellMs from '@humanjs/core'`
- `connectToMyBrowser`
- `countWords from '@humanjs/core'`
- `createHuman`
- `createRng from '@humanjs/core'`
- `describeTargetShifts`
- `distracted from '@humanjs/core'`
- `fast from '@humanjs/core'`
- `firefox from 'playwright'`
- `generateHumanJS`
- `generatePlaywrightTest`
- `humanizePath from '@humanjs/core'`
- `installMouseHelper`
- `openInMyBrowser`
- `parseMyBrowserName`
- `parseTimeline`
- `planScroll from '@humanjs/core'`
- `planTypeKeystrokes from '@humanjs/core'`
- `precise from '@humanjs/core'`
- `recordReplay`
- `recordingNeedsFrames`
- `replayTimeline`
- `resolveFfmpeg`
- `resolvePersonality from '@humanjs/core'`
- `resolveRecordingFormat`
- `sleep from '@humanjs/core'`
- `targetShiftReporter`
- `timelineSecrets`
- `webkit from 'playwright'`

## Declarations

Includes types that are not exported themselves and that an export mentions.

```ts
import { ActionResult, ActionType, BezierPathOptions, ComputeReadingDwellOptions, DwellProfile, HumanAction, HumanPlugin, HumanizePathOptions, Keystroke, KnownActionType, MouseProfile, Personality, PersonalityConfig, PersonalityExtension, PlanTypingOptions, PluginContext, Point, Pointer, PresetName, ReadKind, ReadingProfile, Rng, ScrollProfile, ScrollSegment, TargetShift, TypingProfile, applyMicroJitter, applyVelocityProfile, bezierPath, blend, careful, computeReadingDwellMs, countWords, createRng, distracted, fast, humanizePath, planScroll, planTypeKeystrokes, precise, resolvePersonality, sleep } from '@humanjs/core';
import { Browser, BrowserContext, BrowserContextOptions, ElementHandle, LaunchOptions, Locator, Page, chromium, firefox, webkit } from 'playwright';

interface CaptureResult {
    readonly dir: string;
    readonly frames: readonly CapturedFrame[];
    readonly startedAtMs: number;
    readonly stoppedAtMs: number;
    readonly format: 'jpeg' | 'png';
    readonly fps: number;
    readonly preset?: RecordingQuality;
    readonly droppedFrames: number;
    cleanup(): Promise<void>;
}

interface CapturedFrame {
    readonly path: string;
    readonly tMs: number;
    readonly size?: ImageSize;
}

interface ClickResult {
    readonly target: Point;
}

interface CreateHumanOptions {
    readonly personality?: PersonalityConfig;
    readonly seed?: number | string;
    readonly speed?: Speed;
    readonly plugins?: readonly HumanPlugin[];
    readonly cursor?: boolean | InstallMouseHelperOptions;
    readonly pointer?: 'auto' | Pointer;
    readonly initialMousePosition?: Point;
}

type FfmpegPreset = 'fast' | 'faster' | 'medium' | 'slow' | 'slower' | 'superfast' | 'ultrafast' | 'veryfast' | 'veryslow';

type FfmpegTune = 'animation' | 'fastdecode' | 'film' | 'grain' | 'stillimage' | 'zerolatency';

interface Human {
    readonly personality: Personality;
    readonly speed: Speed;
    readonly pointer: Pointer;
    readonly cursorPosition: Point;
    goto(url: string): Promise<void>;
    click(target: MouseTarget): Promise<void>;
    rightClick(target: MouseTarget): Promise<void>;
    doubleClick(target: MouseTarget): Promise<void>;
    hover(target: Locator | string): Promise<void>;
    move(target: MouseTarget): Promise<void>;
    drag(from: MouseTarget, to: MouseTarget): Promise<void>;
    type(target: Locator | string, value: string): Promise<void>;
    paste(target: Locator | string, value: string): Promise<void>;
    clear(target: Locator | string): Promise<void>;
    check(target: Locator | string): Promise<void>;
    uncheck(target: Locator | string): Promise<void>;
    selectOption(target: Locator | string, values: SelectOptionValues): Promise<string[]>;
    selectText(target: Locator | string, options?: SelectTextOptions): Promise<void>;
    upload(target: Locator | string, files: UploadFiles): Promise<void>;
    press(key: KeyOrChord): Promise<void>;
    read(target: ReadTarget, options?: ReadOptions): Promise<ReadResult>;
    scroll(target?: ScrollTarget, options?: ScrollOptions): Promise<ScrollResult>;
    sleep(ms: number): Promise<void>;
    record(fn: () => Promise<void>): Promise<Recording>;
    record(options: HumanRecordOptions, fn: () => Promise<void>): Promise<Recording>;
    screenshot(options?: Parameters<Page['screenshot']>[0]): Promise<Buffer>;
    pageText(): Promise<string>;
    content(): Promise<string>;
    outline(target?: Locator | string): Promise<string>;
    url(): string;
    title(): Promise<string>;
    reload(options?: Parameters<Page['reload']>[0]): Promise<void>;
    goBack(options?: Parameters<Page['goBack']>[0]): Promise<void>;
    goForward(options?: Parameters<Page['goForward']>[0]): Promise<void>;
    waitForLoadState(state?: Parameters<Page['waitForLoadState']>[0], options?: Parameters<Page['waitForLoadState']>[1]): Promise<void>;
    waitForURL(url: Parameters<Page['waitForURL']>[0], options?: Parameters<Page['waitForURL']>[1]): Promise<void>;
    setViewportSize(size: {
        width: number;
        height: number;
    }): Promise<void>;
    emulateMedia(options: Parameters<Page['emulateMedia']>[0]): Promise<void>;
    pdf(options?: Parameters<Page['pdf']>[0]): Promise<Buffer>;
}

interface HumanJSScriptOptions {
    readonly flow?: boolean;
}

interface HumanRecordOptions {
    readonly name?: string;
    readonly url?: string;
    readonly video?: boolean;
    readonly quality?: RecordingQuality;
    readonly captureInputs?: boolean;
}

interface ImageSize {
    readonly width: number;
    readonly height: number;
}

interface InstallMouseHelperOptions {
    readonly color?: string;
    readonly size?: number;
    readonly showClicks?: boolean;
    readonly haloOpacity?: number;
    readonly pointer?: 'auto' | 'mouse' | 'touch';
}

type KeyModifier = 'Mod' | 'CmdOrCtrl' | 'CommandOrControl' | 'Cmd' | 'Command' | 'Meta' | 'Win' | 'Super' | 'Ctrl' | 'Control' | 'Alt' | 'Option' | 'Opt' | 'Shift';

type KeyName = Letter | '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '+' | 'F1' | 'F2' | 'F3' | 'F4' | 'F5' | 'F6' | 'F7' | 'F8' | 'F9' | 'F10' | 'F11' | 'F12' | 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'PageUp' | 'PageDown' | 'Home' | 'End' | 'Enter' | 'Tab' | 'Escape' | 'Space' | 'Backspace' | 'Delete' | 'Insert' | 'CapsLock' | 'NumLock' | 'ScrollLock' | 'PrintScreen' | 'Pause';

type KeyOrChord = KeyName | Lowercase<Letter> | `${KeyModifier}+${KeyName}` | `${KeyModifier}+${KeyModifier}+${KeyName}`;

type Letter = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'I' | 'J' | 'K' | 'L' | 'M' | 'N' | 'O' | 'P' | 'Q' | 'R' | 'S' | 'T' | 'U' | 'V' | 'W' | 'X' | 'Y' | 'Z';

type MouseTarget = Locator | string | Point;

interface MyBrowser {
    readonly name: string;
    readonly browser: Browser;
    openWindow(): Promise<MyBrowserWindow>;
    disconnect(): Promise<void>;
}

type MyBrowserName = 'chrome' | 'chrome-beta' | 'chrome-dev' | 'chrome-canary' | 'edge' | 'brave' | 'arc' | 'dia' | 'vivaldi' | 'opera' | 'chromium';

interface MyBrowserOptions {
    readonly browser?: MyBrowserName;
    readonly cdpUrl?: string;
    readonly timeoutMs?: number;
    readonly onWaiting?: (instruction: string) => void;
    readonly cursor?: boolean | InstallMouseHelperOptions;
}

interface MyBrowserWindow {
    readonly page: Page;
    close(): Promise<void>;
}

interface PlaywrightTestOptions {
    readonly keepSleeps?: boolean;
    readonly title?: string;
    readonly steps?: boolean;
    readonly baseUrl?: boolean;
}

interface PressResult {
    readonly dispatched: string;
}

interface ReadOptions {
    readonly kind?: ReadKind;
    readonly wpmMultiplier?: number;
    readonly scrollIntoView?: boolean;
    readonly withMotion?: boolean;
}

interface ReadResult {
    readonly words: number;
    readonly durationMs: number;
    readonly kind: ReadKind;
}

type ReadTarget = string | Locator | {
    readonly text: string;
} | {
    readonly words: number;
};

interface RecordReplayOptions extends ReplayOptions {
    readonly fps?: number;
    readonly quality?: number;
}

declare class Recording {
    #private;
    constructor(capture: CaptureResult | null, windowStartMs: number, windowEndMs: number, timelineSource: RecordingTimelineSource);
    get durationMs(): number;
    get hasVideo(): boolean;
    get timeline(): Timeline;
    save(outputPath: string): Promise<string>;
    toVideo(outputPath: string, options?: ToVideoOptions): Promise<string>;
    toGif(outputPath: string, options?: ToGifOptions): Promise<string>;
    toTimeline(outputPath: string): Promise<string>;
    toHumanJS(outputPath: string, options?: HumanJSScriptOptions): Promise<string>;
    toPlaywright(outputPath: string, options?: PlaywrightTestOptions): Promise<string>;
    dispose(): Promise<void>;
    [Symbol.asyncDispose](): Promise<void>;
}

type RecordingFormat = 'gif' | 'humanjs' | 'playwright' | 'timeline' | 'video';

type RecordingQuality = 'fast' | 'high' | 'lossless' | 'standard';

interface RecordingTimelineSource {
    readonly name?: string;
    readonly personality: string;
    readonly personalityProfile?: Timeline['personalityProfile'];
    readonly seed: number | string | null;
    readonly speed: string;
    readonly pointer?: Pointer;
    readonly viewport?: Timeline['viewport'];
    readonly events: readonly TimelineEvent[];
}

interface ReplayOptions {
    readonly personality?: PersonalityConfig;
    readonly speed?: Speed;
    readonly seed?: number | string;
    readonly secrets?: readonly string[];
    readonly cursor?: boolean | InstallMouseHelperOptions;
    readonly onStep?: (update: ReplayStepUpdate) => void;
    readonly signal?: AbortSignal;
}

interface ReplayResult {
    readonly status: 'pass' | 'fail';
    readonly steps: readonly ReplayStepResult[];
    readonly skipped: number;
    readonly failedIndex?: number;
    readonly durationMs: number;
}

interface ReplayStepResult {
    readonly index: number;
    readonly type: string;
    readonly status: 'pass' | 'fail' | 'skipped';
    readonly error?: string;
    readonly reason?: string;
}

interface ReplayStepUpdate {
    readonly index: number;
    readonly type: string;
    readonly status: 'running' | 'pass' | 'fail' | 'skipped';
    readonly error?: string;
    readonly reason?: string;
}

declare const SECRET_FIELDS: string;

interface ScrollOptions {
    readonly overshoot?: boolean;
    readonly withPauses?: boolean;
    readonly block?: 'start' | 'center' | 'end' | 'nearest';
    readonly within?: string | Locator;
    readonly axis?: 'x' | 'y';
}

interface ScrollResult {
    readonly from: number;
    readonly to: number;
    readonly distance: number;
    readonly durationMs: number;
}

type ScrollTarget = 'natural' | 'end' | 'top' | string | Locator | {
    readonly by: number;
} | {
    readonly to: number;
};

type SelectOptionValues = Parameters<Locator['selectOption']>[0];

interface SelectTextOptions {
    text?: string;
}

type Speed = 'fast' | 'human' | 'instant';

interface Timeline {
    readonly version: 1;
    readonly name?: string;
    readonly personality: string;
    readonly personalityProfile?: import('@humanjs/core').Personality;
    readonly seed: number | string | null;
    readonly speed: string;
    readonly pointer?: Pointer;
    readonly viewport?: {
        readonly width: number;
        readonly height: number;
    };
    readonly durationMs: number;
    readonly events: readonly TimelineEvent[];
}

interface TimelineEvent {
    readonly type: string;
    readonly params: Readonly<Record<string, unknown>>;
    readonly tMs: number;
    readonly durationMs: number;
    readonly error?: string;
    readonly fieldValue?: string;
    readonly inputValue?: string;
    readonly targetShifts?: readonly TargetShift[];
}

interface ToGifOptions {
    readonly fps?: number;
    readonly width?: number;
}

interface ToVideoOptions {
    readonly quality?: RecordingQuality;
    readonly crf?: number;
    readonly preset?: FfmpegPreset;
    readonly tune?: FfmpegTune;
}

type UploadFiles = Parameters<Locator['setInputFiles']>[0];

declare function connectToMyBrowser(options?: MyBrowserOptions): Promise<MyBrowser>;

declare function createHuman(page: Page, options?: CreateHumanOptions): Promise<Human>;

declare function describeTargetShifts(shifts: readonly TargetShift[]): string;

declare function generateHumanJS(timeline: Timeline, options?: HumanJSScriptOptions): string;

declare function generatePlaywrightTest(timeline: Timeline, options?: PlaywrightTestOptions): string;

declare function installMouseHelper(target: BrowserContext | Page, options?: InstallMouseHelperOptions): Promise<void>;

declare function openInMyBrowser(options?: MyBrowserOptions): Promise<MyBrowserWindow & {
    readonly name: string;
}>;

declare function parseMyBrowserName(value: string): MyBrowserName;

declare function parseTimeline(value: unknown): Timeline;

declare function recordReplay(page: Page, timeline: Timeline | readonly TimelineEvent[], options?: RecordReplayOptions): Promise<Recording>;

declare function recordingNeedsFrames(format: RecordingFormat): boolean;

declare function replayTimeline(page: Page, timeline: Timeline | readonly TimelineEvent[], options?: ReplayOptions): Promise<ReplayResult>;

declare function resolveFfmpeg(): Promise<string>;

declare function resolveRecordingFormat(path: string): RecordingFormat;

declare function targetShiftReporter(report: (message: string) => void): HumanPlugin;

declare function timelineSecrets(timeline: Timeline | readonly TimelineEvent[]): string[];
```
