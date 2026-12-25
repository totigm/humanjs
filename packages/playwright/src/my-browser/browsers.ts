import { join } from 'node:path';

/**
 * The browsers that can be used where they already are, and where each one keeps
 * its profile. They are Chrome and browsers made from it; Firefox and Safari do
 * not offer the connection.
 */

/** A folder relative to where the system keeps profiles; none where the browser is not offered. */
interface ProfileFolders {
  readonly darwin?: string;
  readonly win32?: string;
  readonly linux?: string;
}

/** A browser that HumanJS knows how to find. Each has an entry in the table below. */
export type MyBrowserName =
  | 'chrome'
  | 'chrome-beta'
  | 'chrome-dev'
  | 'chrome-canary'
  | 'edge'
  | 'brave'
  | 'arc'
  | 'dia'
  | 'vivaldi'
  | 'opera'
  | 'chromium';

interface Browser {
  readonly id: MyBrowserName;
  readonly name: string;
  readonly folders: ProfileFolders;
  /** Whether it counts its versions its own way. The others go by that of Chromium. */
  readonly hasOwnVersions?: boolean;
}

const BROWSERS: readonly Browser[] = [
  {
    id: 'chrome',
    name: 'Google Chrome',
    folders: {
      darwin: 'Google/Chrome',
      win32: 'Google/Chrome/User Data',
      linux: 'google-chrome',
    },
  },
  {
    id: 'chrome-beta',
    name: 'Google Chrome Beta',
    folders: {
      darwin: 'Google/Chrome Beta',
      win32: 'Google/Chrome Beta/User Data',
      linux: 'google-chrome-beta',
    },
  },
  {
    id: 'chrome-dev',
    name: 'Google Chrome Dev',
    folders: {
      darwin: 'Google/Chrome Dev',
      win32: 'Google/Chrome Dev/User Data',
      linux: 'google-chrome-unstable',
    },
  },
  {
    id: 'chrome-canary',
    name: 'Google Chrome Canary',
    folders: { darwin: 'Google/Chrome Canary', win32: 'Google/Chrome SxS/User Data' },
  },
  {
    id: 'edge',
    name: 'Microsoft Edge',
    folders: {
      darwin: 'Microsoft Edge',
      win32: 'Microsoft/Edge/User Data',
      linux: 'microsoft-edge',
    },
  },
  {
    id: 'brave',
    name: 'Brave',
    folders: {
      darwin: 'BraveSoftware/Brave-Browser',
      win32: 'BraveSoftware/Brave-Browser/User Data',
      linux: 'BraveSoftware/Brave-Browser',
    },
  },
  { id: 'arc', name: 'Arc', folders: { darwin: 'Arc/User Data' } },
  { id: 'dia', name: 'Dia', folders: { darwin: 'Dia/User Data' } },
  {
    id: 'vivaldi',
    name: 'Vivaldi',
    folders: { darwin: 'Vivaldi', win32: 'Vivaldi/User Data', linux: 'vivaldi' },
    hasOwnVersions: true,
  },
  {
    id: 'opera',
    name: 'Opera',
    folders: {
      darwin: 'com.operasoftware.Opera',
      win32: 'Opera Software/Opera Stable',
      linux: 'opera',
    },
    hasOwnVersions: true,
  },
  {
    id: 'chromium',
    name: 'Chromium',
    folders: { darwin: 'Chromium', win32: 'Chromium/User Data', linux: 'chromium' },
  },
];

/** The system to look in. */
export interface Machine {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly env: NodeJS.ProcessEnv;
}

/** Every browser, in the order they are listed to people. */
export const MY_BROWSER_NAMES: readonly MyBrowserName[] = BROWSERS.map((browser) => browser.id);

function browserById(id: MyBrowserName): Browser {
  // Every MyBrowserName is the id of an entry.
  return BROWSERS.find((browser) => browser.id === id) as Browser;
}

/** What people call the browser. */
export function displayName(id: MyBrowserName): string {
  return browserById(id).name;
}

/** Whether the version it writes in its profile is that of the Chromium it is made from. */
export function goesByChromiumVersion(id: MyBrowserName): boolean {
  return !browserById(id).hasOwnVersions;
}

/** Where this browser keeps its profile on this system, or null if it is not offered there. */
export function profileFolder(id: MyBrowserName, machine: Machine): string | null {
  const { platform, home, env } = machine;
  if (platform !== 'darwin' && platform !== 'win32' && platform !== 'linux') return null;

  const folder = browserById(id).folders[platform];
  if (folder === undefined) return null;

  if (platform === 'darwin') return join(home, 'Library', 'Application Support', folder);
  if (platform === 'linux') return join(env.XDG_CONFIG_HOME || join(home, '.config'), folder);
  // Opera keeps its profile in the roaming folder, unlike the others.
  const base =
    id === 'opera'
      ? env.APPDATA || join(home, 'AppData', 'Roaming')
      : env.LOCALAPPDATA || join(home, 'AppData', 'Local');
  return join(base, folder);
}

/** Reads a browser name a person typed, ignoring letter case and surrounding spaces. */
export function parseMyBrowserName(value: string): MyBrowserName {
  const typed = value.trim();
  const wanted = typed.toLowerCase();
  const known = MY_BROWSER_NAMES.find((id) => id === wanted);
  if (known) return known;

  const use = `Use one of: ${MY_BROWSER_NAMES.join(', ')}.`;
  if (wanted === 'firefox' || wanted === 'safari') {
    const name = wanted === 'firefox' ? 'Firefox' : 'Safari';
    throw new Error(`${name} does not offer this connection. ${use}`);
  }
  throw new Error(`"${typed}" is not a browser HumanJS knows. ${use}`);
}
