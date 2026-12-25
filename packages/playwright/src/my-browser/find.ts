import { access, readFile, readlink } from 'node:fs/promises';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  displayName,
  goesByChromiumVersion,
  type Machine,
  MY_BROWSER_NAMES,
  type MyBrowserName,
  profileFolder,
} from './browsers';

/**
 * Which of the browsers are open right now, and which of them to use.
 *
 * Everything is read from the profile folder, without connecting to the browser:
 * connecting makes it ask the person for permission.
 */

/** The first version with the switch that lets programs connect to a running browser. */
const MINIMUM_VERSION = 144;

const PORT_TIMEOUT_MS = 500;

export interface FoundBrowser {
  readonly id: MyBrowserName;
  /** What people call it: 'Google Chrome', 'Dia'. */
  readonly name: string;
  /** Of the Chromium it is made from. Null when it does not say. */
  readonly majorVersion: number | null;
  /** The `ws://` address when it accepts connections. */
  readonly endpoint: string | null;
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0); // Signal 0 only asks; nothing is sent.
    return true;
  } catch (error) {
    // Not allowed to signal it means it is there.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Whether a running browser holds this profile folder. A crash can leave the lock behind. */
async function isOpen(folder: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    if (platform === 'win32') {
      await access(join(folder, 'lockfile'));
      return true;
    }
    // A link to "<host>-<process id>".
    const owner = await readlink(join(folder, 'SingletonLock'));
    const pid = Number(/-(\d+)$/.exec(owner)?.[1]);
    return pid > 0 && processExists(pid);
  } catch {
    return false;
  }
}

function portAnswers(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    const finish = (answers: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(answers);
    };
    const timer = setTimeout(() => finish(false), PORT_TIMEOUT_MS);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

/**
 * The address in `DevToolsActivePort` (a port, then a path), if something answers
 * on that port: the file outlives a browser that did not close cleanly.
 */
async function endpointOf(folder: string): Promise<string | null> {
  const content = await readText(join(folder, 'DevToolsActivePort'));
  const [portLine = '', path = ''] = (content ?? '').split('\n').map((line) => line.trim());
  const port = Number(portLine);
  if (!/^\d+$/.test(portLine) || port < 1 || port > 65535) return null;
  if (!/^\/devtools\/browser\/./.test(path)) return null;
  return (await portAnswers(port)) ? `ws://127.0.0.1:${port}${path}` : null;
}

async function majorVersionOf(folder: string): Promise<number | null> {
  const version = await readText(join(folder, 'Last Version'));
  const major = /^(\d+)\./.exec(version ?? '')?.[1];
  return major === undefined ? null : Number(major);
}

async function lookFor(id: MyBrowserName, machine: Machine): Promise<FoundBrowser | null> {
  const folder = profileFolder(id, machine);
  if (folder === null || !(await isOpen(folder, machine.platform))) return null;
  const [majorVersion, endpoint] = await Promise.all([
    goesByChromiumVersion(id) ? majorVersionOf(folder) : null,
    endpointOf(folder),
  ]);
  return { id, name: displayName(id), majorVersion, endpoint };
}

/** The browsers that are open on this machine, in a fixed order. */
export async function findOpenBrowsers(
  machine: Machine = { platform: process.platform, home: homedir(), env: process.env },
): Promise<FoundBrowser[]> {
  const found = await Promise.all(MY_BROWSER_NAMES.map((id) => lookFor(id, machine)));
  return found.filter((browser) => browser !== null);
}

/** "a", "a and b", "a, b and c". */
function inWords(words: readonly string[], conjunction: 'and' | 'or'): string {
  const last = words.at(-1) ?? '';
  return words.length < 2 ? last : `${words.slice(0, -1).join(', ')} ${conjunction} ${last}`;
}

function pick(open: readonly FoundBrowser[], name: MyBrowserName | undefined): FoundBrowser {
  if (name !== undefined) {
    const named = open.find((browser) => browser.id === name);
    if (!named) throw new Error(`${displayName(name)} is not open. Open it and try again.`);
    return named;
  }

  const accepting = open.filter((browser) => browser.endpoint !== null);
  const [onlyAccepting] = accepting;
  if (onlyAccepting && accepting.length === 1) return onlyAccepting;

  const [first] = open;
  if (!first) throw new Error('No browser that HumanJS can use is open.');
  if (open.length === 1) return first;

  const candidates = (accepting.length > 1 ? accepting : [...open]).sort(
    (a, b) => MY_BROWSER_NAMES.indexOf(a.id) - MY_BROWSER_NAMES.indexOf(b.id),
  );
  const names = inWords(
    candidates.map((browser) => browser.name),
    'and',
  );
  const ids = inWords(
    candidates.map((browser) => browser.id),
    'or',
  );
  throw new Error(`${names} are open. Say which one to use: ${ids}.`);
}

/**
 * The browser to use: the one asked for, or else the only one that accepts
 * connections, or else the only one open. Throws with what the person has to do
 * when there is no such browser, or it is too old to have the setting that makes
 * it accept connections.
 */
export function chooseBrowser(open: readonly FoundBrowser[], name?: MyBrowserName): FoundBrowser {
  const chosen = pick(open, name);
  const { endpoint, majorVersion } = chosen;
  if (endpoint === null && majorVersion !== null && majorVersion < MINIMUM_VERSION) {
    throw new Error(
      `${chosen.name} is version ${majorVersion}. ` +
        `This needs ${MINIMUM_VERSION} or later: update it and try again.`,
    );
  }
  return chosen;
}
