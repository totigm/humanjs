# @humanjs/core

Generated from the built declarations by `pnpm api:update`. Do not edit.

## Exports

- `ActionResult`
- `ActionType`
- `BezierPathOptions`
- `BoundingBox`
- `ComputeReadingDwellOptions`
- `DwellProfile`
- `HumanAction`
- `HumanPlugin`
- `HumanizePathOptions`
- `Keystroke`
- `KnownActionType`
- `MouseProfile`
- `Personality`
- `PersonalityConfig`
- `PersonalityExtension`
- `PlanReadingScanOptions`
- `PlanScrollOptions`
- `PlanTypingOptions`
- `PluginContext`
- `Point`
- `Pointer`
- `PresetName`
- `ReadKind`
- `ReadingProfile`
- `Rng`
- `ScrollProfile`
- `ScrollSegment`
- `TargetShift`
- `TypingProfile`
- `VERSION`
- `applyMicroJitter`
- `applyVelocityProfile`
- `bezierPath`
- `blend`
- `careful`
- `computeReadingDwellMs`
- `countWords`
- `createRng`
- `distracted`
- `fast`
- `humanizePath`
- `isPresetName`
- `planReadingScan`
- `planScroll`
- `planTypeKeystrokes`
- `precise`
- `resolvePersonality`
- `sleep`

## Declarations

Includes types that are not exported themselves and that an export mentions.

```ts

interface ActionResult {
    readonly type: ActionType;
    readonly durationMs: number;
    readonly value?: unknown;
    readonly targetShifts?: readonly TargetShift[];
}

type ActionType = KnownActionType | (string & {});

interface BezierPathOptions {
    readonly curvature: number;
    readonly steps?: number;
}

interface BoundingBox {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

interface ComputeReadingDwellOptions {
    readonly kind?: ReadKind;
    readonly wpmMultiplier?: number;
    readonly personalitySpeed?: number;
    readonly speedFactor?: number;
}

interface DwellProfile {
    readonly preClickMs: number;
    readonly preClickJitter: number;
    readonly postActionMs: number;
    readonly postActionJitter: number;
}

interface HumanAction {
    readonly type: ActionType;
    readonly params?: Readonly<Record<string, unknown>>;
}

interface HumanPlugin {
    readonly name: string;
    install?(context: PluginContext): void | Promise<void>;
    beforeAction?(action: HumanAction): void | Promise<void>;
    afterAction?(action: HumanAction, result: ActionResult): void | Promise<void>;
    onError?(action: HumanAction, error: unknown): void | Promise<void>;
}

interface HumanizePathOptions {
    readonly velocityProfile?: number;
    readonly jitterPx?: number;
}

interface Keystroke {
    readonly key: string;
    readonly delayBeforeMs: number;
    readonly isTypo: boolean;
    readonly isCorrection: boolean;
}

type KnownActionType = 'check' | 'clear' | 'click' | 'doubleClick' | 'drag' | 'goBack' | 'goForward' | 'goto' | 'hover' | 'move' | 'paste' | 'read' | 'reload' | 'rightClick' | 'scroll' | 'selectOption' | 'selectText' | 'press' | 'sleep' | 'type' | 'uncheck' | 'upload';

interface MouseProfile {
    readonly curvature: number;
    readonly travelTimeMs: number;
    readonly travelTimeJitter: number;
    readonly overshootProbability: number;
    readonly misclickProbability: number;
    readonly clickSpread: number;
}

interface Personality {
    readonly name: string;
    readonly speed: number;
    readonly mouse: MouseProfile;
    readonly typing: TypingProfile;
    readonly reading: ReadingProfile;
    readonly scroll: ScrollProfile;
    readonly dwell: DwellProfile;
}

type PersonalityConfig = PresetName | PersonalityExtension | Personality;

interface PersonalityExtension {
    readonly extends: PresetName;
    readonly name?: string;
    readonly speed?: number;
    readonly mouse?: Partial<MouseProfile>;
    readonly typing?: Partial<TypingProfile>;
    readonly reading?: Partial<ReadingProfile>;
    readonly scroll?: Partial<ScrollProfile>;
    readonly dwell?: Partial<DwellProfile>;
}

interface PlanReadingScanOptions {
    readonly start: Point;
    readonly lines?: number;
    readonly paddingPx?: number;
    readonly curvature?: number;
    readonly stepsPerSegment?: number;
    readonly lineRects?: readonly BoundingBox[];
}

interface PlanScrollOptions {
    readonly forceOvershoot?: boolean;
    readonly withPauses?: boolean;
    readonly personalitySpeed?: number;
    readonly speedFactor?: number;
    readonly bounds?: {
        readonly min: number;
        readonly max: number;
    };
}

interface PlanTypingOptions {
    readonly personalitySpeed?: number;
    readonly speedFactor?: number;
}

interface PluginContext {
    readonly personality: Personality;
    readonly rng: Rng;
    readonly pointer?: Pointer;
}

interface Point {
    readonly x: number;
    readonly y: number;
}

type Pointer = 'mouse' | 'touch';

type PresetName = 'careful' | 'distracted' | 'fast' | 'precise';

type ReadKind = 'prose' | 'code' | 'scan';

interface ReadingProfile {
    readonly wpm: number;
    readonly jitter: number;
}

interface Rng {
    next(): number;
    nextInt(min: number, max: number): number;
    nextFloat(min: number, max: number): number;
    chance(p: number): boolean;
    nextGaussian(mean?: number, stdDev?: number): number;
}

interface ScrollProfile {
    readonly segmentsPerKpx: number;
    readonly segmentDelayMs: number;
    readonly segmentDelayJitter: number;
    readonly pauseProbability: number;
    readonly pauseMs: number;
    readonly pauseMsJitter: number;
    readonly overshootProbability: number;
    readonly overshootRatio: number;
}

interface ScrollSegment {
    readonly delta: number;
    readonly delayBeforeMs: number;
}

interface TargetShift {
    readonly dx: number;
    readonly dy: number;
}

interface TypingProfile {
    readonly baseDelayMs: number;
    readonly delayJitter: number;
    readonly typoProbability: number;
    readonly typoCorrectionProbability: number;
    readonly thinkPauseProbability: number;
    readonly thinkPauseMeanMs: number;
}

declare const VERSION: string;

declare function applyMicroJitter(path: readonly Point[], rng: Rng, jitterPx: number): Point[];

declare function applyVelocityProfile(path: readonly Point[], strength: number): Point[];

declare function bezierPath(start: Point, end: Point, rng: Rng, options: BezierPathOptions): Point[];

declare function blend(a: PersonalityConfig, b: PersonalityConfig, ratio: number): Personality;

declare const careful: Personality;

declare function computeReadingDwellMs(words: number, profile: ReadingProfile, rng: Rng, options?: ComputeReadingDwellOptions): number;

declare function countWords(text: string): number;

declare function createRng(seed?: string | number): Rng;

declare const distracted: Personality;

declare const fast: Personality;

declare function humanizePath(path: readonly Point[], rng: Rng, options?: HumanizePathOptions): Point[];

declare function isPresetName(name: string): name is PresetName;

declare function planReadingScan(box: BoundingBox, rng: Rng, options: PlanReadingScanOptions): readonly Point[];

declare function planScroll(from: number, to: number, profile: ScrollProfile, rng: Rng, options?: PlanScrollOptions): readonly ScrollSegment[];

declare function planTypeKeystrokes(value: string, profile: TypingProfile, rng: Rng, options?: PlanTypingOptions): readonly Keystroke[];

declare const precise: Personality;

declare function resolvePersonality(config: PersonalityConfig): Personality;

declare function sleep(ms: number): Promise<void>;
```
