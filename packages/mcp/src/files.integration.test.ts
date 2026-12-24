import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { McpEnv } from './env';
import { connect, serve, type TestServer, type TestSite, temporaryFolder } from './testing';

const HOME = `<title>Home</title>
<button id="b">Go</button>
<input id="one" type="file" onchange="names.textContent = [...this.files].map((f) => f.name)">
<input id="folder" type="file" webkitdirectory
  onchange="names.textContent = [...this.files].map((f) => f.name)">
<output id="names"></output>`;

let site: TestSite;
let server: TestServer;
let folder: string;

beforeAll(async () => {
  site = await serve({ '/': HOME });
});
afterAll(() => site.close());
beforeEach(async () => {
  folder = await temporaryFolder();
});
afterEach(async () => {
  await server.close();
  await rm(folder, { recursive: true, force: true });
});

async function start(env: Partial<McpEnv> = {}): Promise<TestServer> {
  server = await connect(env);
  await server.call('human_goto', { url: site.url });
  return server;
}

describe('human_goto', () => {
  it('opens local files only when the environment says so', async () => {
    const page = join(folder, 'page.html');
    await writeFile(page, '<p>on this disk</p>');
    const { call } = await start();
    const refused = await call('human_goto', { url: pathToFileURL(page).href });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('HUMANJS_ALLOW_FILE_URLS');
    expect((await call('human_page_text')).text).toContain('Go');

    await server.close();
    const allowed = await start({ allowFileUrls: true });
    await allowed.call('human_goto', { url: pathToFileURL(page).href });
    expect((await allowed.call('human_page_text')).text).toContain('on this disk');
  });
});

describe('human_upload', () => {
  it('attaches a file from the folder set aside for uploads', async () => {
    await writeFile(join(folder, 'photo.png'), 'x');
    const { call } = await start({ uploadDir: folder });
    const answer = await call('human_upload', { selector: '#one', files: 'photo.png' });
    expect(answer.isError).toBe(false);
    expect((await call('human_get_text', { selector: '#names' })).text).toContain('photo.png');
  });

  it('is off, and says how to turn it on, when there is no such folder', async () => {
    const { call } = await start();
    const answer = await call('human_upload', { selector: '#one', files: 'package.json' });
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain('HUMANJS_UPLOAD_DIR is not set');
  });

  it('attaches nothing but regular files in it, even to an input that takes folders', async () => {
    const uploads = join(folder, 'uploads');
    await mkdir(join(uploads, 'album'), { recursive: true });
    await writeFile(join(uploads, '.env'), 'x');
    await writeFile(join(uploads, 'album', 'a.png'), 'x');
    const { call } = await start({ uploadDir: uploads });
    for (const files of ['.', '..', '.env', 'album', '../uploads']) {
      const answer = await call('human_upload', { selector: '#folder', files });
      expect(answer.isError, files).toBe(true);
    }
    const names = await server.sessions.run(undefined, async ({ page }) =>
      page.locator('#names').textContent(),
    );
    expect(names.value).toBe('');
  });
});

describe('human_screenshot', () => {
  it('saves in the format its filename says, and never over another file', async () => {
    const { call, outputDir } = await start();
    const png = await call('human_screenshot', { filename: 'home.png' });
    expect(png.text).toContain(`saved screenshot to ${join(outputDir, 'home.png')}`);
    await call('human_screenshot', { filename: 'home.jpg' });
    const magic = async (name: string) =>
      (await readFile(join(outputDir, name))).subarray(0, 3).toString('hex');
    expect(await magic('home.png')).toBe('89504e');
    expect(await magic('home.jpg')).toBe('ffd8ff');

    const again = await call('human_screenshot', { filename: 'home.png' });
    expect(again.isError).toBe(true);
    expect(again.text).toContain('already exists');
    const replaced = await call('human_screenshot', { filename: 'home.png', overwrite: true });
    expect(replaced.isError).toBe(false);
  });

  it('writes images only', async () => {
    const { call, outputDir } = await start();
    for (const filename of ['package.json', 'config.ts', '.png', '../home.png']) {
      const answer = await call('human_screenshot', { filename, overwrite: true });
      expect(answer.isError, filename).toBe(true);
    }
    expect(await readdir(outputDir)).toEqual([]);
  });
});

describe('human_stop_recording', () => {
  async function record(video: boolean): Promise<void> {
    await server.call('human_start_recording', { name: 'demo', video, quality: 'fast' });
    await server.call('human_click', { selector: '#b' });
  }

  it('leaves the recording running when a target is impossible', async () => {
    const { call, outputDir } = await start();
    await writeFile(join(outputDir, 'taken.json'), 'mine');
    await record(false);
    for (const filenames of [
      ['demo.mp4'],
      ['demo.json', 'demo.gif'],
      ['taken.json'],
      ['demo.txt'],
      ['../demo.json'],
      ['.demo.json'],
    ]) {
      const refused = await call('human_stop_recording', { filenames });
      expect(refused.isError, String(filenames)).toBe(true);
    }
    expect(await readdir(outputDir)).toEqual(['taken.json']);

    const answer = await call('human_stop_recording', { filenames: ['demo.json', 'demo.ts'] });
    expect(answer.isError).toBe(false);
    expect((await readdir(outputDir)).sort()).toEqual(['demo.json', 'demo.ts', 'taken.json']);
    expect(await readFile(join(outputDir, 'demo.json'), 'utf8')).toContain('"click"');
  });

  it('writes every format from one take, and can record again', async () => {
    const { call, outputDir } = await start();
    const filenames = ['demo.mp4', 'demo.gif', 'demo.json', 'demo.ts', 'demo.spec.ts'];
    await record(true);
    const answer = await call('human_stop_recording', { filenames });
    expect(answer.text).not.toContain('could not write');
    expect((await readdir(outputDir)).sort()).toEqual([...filenames].sort());
    await record(false);
    const second = await call('human_stop_recording', { filenames: ['second.json'] });
    expect(second.isError).toBe(false);
  });

  it('keeps the take when nothing could be written where it was meant to go', async () => {
    const { call, outputDir } = await start();
    await record(false);
    await chmod(outputDir, 0o500);
    const answer = await call('human_stop_recording', { filenames: ['demo.json'] });
    await chmod(outputDir, 0o700);
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain('could not write demo.json');
    const [, kept] = /timeline was kept at (\S+\.json)/.exec(answer.text) ?? [];
    expect(await readFile(kept as string, 'utf8')).toContain('"click"');
    await rm(kept as string);
    // The take is over either way, and the session can record again.
    await record(false);
    expect((await call('human_stop_recording', { filenames: ['b.json'] })).isError).toBe(false);
  });
});
