/**
 * A stable Camoufox device identity for a persistent profile.
 *
 * Camoufox draws a fresh identity (OS, screen, hardware, fonts, language) on
 * every launch. That suits a throwaway profile, but a persistent one keeps its
 * cookies, so a site sees the same visitor arriving on a different device each
 * run: a Mac yesterday, Windows today. Anti-bot checks bind their clearance
 * cookies to the device, so the drift both looks suspicious and throws away a
 * challenge the user already passed. The identity is therefore drawn once,
 * saved inside the profile directory and reused on every launch after that.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type CamoufoxOs = 'macos' | 'windows' | 'linux';

export interface CamoufoxIdentity {
  readonly version: 1;
  readonly os: CamoufoxOs;
  /** Pinned so a GeoIP lookup cannot redraw the language each launch. */
  readonly locale: string;
  /** The fpgen fingerprint Camoufox takes as its `fingerprint` option. */
  readonly fingerprint: Record<string, unknown>;
}

export interface Viewport {
  readonly width: number;
  readonly height: number;
}

/** Draws an fpgen fingerprint; injectable so tests need no Camoufox install. */
export type FingerprintGenerator = (
  os: CamoufoxOs,
  viewport: Viewport,
) => Promise<Record<string, unknown>>;

/** The file the identity lives in, inside the profile directory. */
export const IDENTITY_FILE = 'humanjs-identity.json';

/**
 * The host's OS in Camoufox's terms. Claiming the host's OS lets canvas and
 * WebGL render unspoofed, so their pixels agree with the identity. Any other
 * OS makes Camoufox randomize canvas readback, which reads as a
 * privacy-hardened Firefox rather than a stock one.
 */
export function hostCamoufoxOs(platform: NodeJS.Platform = process.platform): CamoufoxOs {
  if (platform === 'darwin') return 'macos';
  if (platform === 'win32') return 'windows';
  return 'linux';
}

/**
 * Returns the identity saved in `userDataDir`, drawing and saving one first
 * when there is none. A file that exists but cannot be read is an error rather
 * than a silent redraw: replacing it would change the device the profile's
 * cookies belong to.
 */
export async function loadOrCreateIdentity(
  userDataDir: string,
  viewport: Viewport,
  generate: FingerprintGenerator = generateWithCamoufox,
  os: CamoufoxOs = hostCamoufoxOs(),
): Promise<CamoufoxIdentity> {
  const file = join(userDataDir, IDENTITY_FILE);
  if (existsSync(file)) return readIdentity(file);

  const fingerprint = await generate(os, viewport);
  const identity: CamoufoxIdentity = {
    version: 1,
    os,
    locale: languageOf(fingerprint),
    fingerprint,
  };
  mkdirSync(userDataDir, { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(identity), { mode: 0o600 });
  return identity;
}

function readIdentity(file: string): CamoufoxIdentity {
  const broken = (why: string) =>
    new Error(
      `The saved browser identity at ${file} ${why}. Delete the file to draw a new one; ` +
        'sites will then see this profile on a different device.',
    );
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw broken('is not valid JSON');
  }
  if (!isRecord(parsed) || parsed.version !== 1) throw broken('has an unknown format');
  const { os, locale, fingerprint } = parsed;
  if (os !== 'macos' && os !== 'windows' && os !== 'linux') throw broken('names no known OS');
  if (typeof locale !== 'string' || locale === '') throw broken('has no locale');
  if (!isRecord(fingerprint)) throw broken('has no fingerprint');
  return { version: 1, os, locale, fingerprint };
}

/** The fingerprint's own language, falling back to US English. */
function languageOf(fingerprint: Record<string, unknown>): string {
  const navigator = fingerprint.navigator;
  if (isRecord(navigator) && typeof navigator.language === 'string' && navigator.language) {
    return navigator.language;
  }
  return 'en-US';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface ScreenBounds {
  minWidth?: number;
  minHeight?: number;
  maxWidth?: number;
  maxHeight?: number;
}

/**
 * The screen an identity may claim: no smaller than its window, and no larger
 * than the largest real monitor. The upper bound is what keeps the identity
 * stable. A headed Camoufox shrinks a screen that overflows the monitor, and
 * the screen size feeds the seed behind the identity's fonts, voices, media
 * devices and GPU parameters, so a screen the clamp touches comes out as a
 * different device in headed and headless runs. A screen that already fits is
 * left alone in both. When the window is larger than the monitor, the monitor
 * wins.
 */
export function screenBounds(viewport: Viewport, display: Viewport | null): ScreenBounds {
  if (!display) return { minWidth: viewport.width, minHeight: viewport.height };
  const max = { maxWidth: display.width, maxHeight: display.height };
  const windowFits = viewport.width <= display.width && viewport.height <= display.height;
  return windowFits ? { minWidth: viewport.width, minHeight: viewport.height, ...max } : max;
}

/** Whether a fingerprint's screen fits inside `display`. */
export function screenFits(
  fingerprint: Record<string, unknown>,
  display: Viewport | null,
): boolean {
  if (!display) return true;
  const screen = fingerprint.screen;
  if (!isRecord(screen)) return false;
  const { width, height } = screen;
  return (
    typeof width === 'number' &&
    typeof height === 'number' &&
    width <= display.width &&
    height <= display.height
  );
}

/** fpgen treats a screen bound as best-effort, so draws are retried this often. */
const MAX_DRAWS = 25;

/** Draws with Camoufox's own generator, within {@link screenBounds}. */
async function generateWithCamoufox(
  os: CamoufoxOs,
  viewport: Viewport,
): Promise<Record<string, unknown>> {
  const { generateFingerprint, Screen } = await import('camoufox/dist/fingerprints.js');
  const { largestDisplay } = await import('camoufox/dist/display.js');
  const display = largestDisplay();
  const screen = new Screen(screenBounds(viewport, display));
  let fingerprint = generateFingerprint({ os, screen });
  for (let draw = 1; draw < MAX_DRAWS && !screenFits(fingerprint, display); draw++) {
    fingerprint = generateFingerprint({ os, screen });
  }
  return fingerprint;
}
