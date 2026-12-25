import { resolveFfmpeg } from '@humanjs/playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SetupError } from './browser';
import { requireFfmpeg } from './session';

vi.mock('@humanjs/playwright', async (original) => ({
  ...(await original<typeof import('@humanjs/playwright')>()),
  resolveFfmpeg: vi.fn(),
}));

describe('requireFfmpeg', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('says what helps where there is no project to install a package in', async () => {
    vi.stubEnv('FFMPEG_PATH', undefined);
    vi.mocked(resolveFfmpeg).mockRejectedValue(new Error('run `pnpm approve-builds`'));
    const error = await requireFfmpeg('tour.gif').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SetupError);
    const { message } = error as SetupError;
    expect(message).toContain('"tour.gif" needs ffmpeg');
    expect(message).toContain('package manager');
    expect(message).toContain('FFMPEG_PATH');
    expect(message).not.toContain('approve-builds');
  });

  it('leaves a wrong FFMPEG_PATH to the message that names it', async () => {
    vi.stubEnv('FFMPEG_PATH', '/nowhere');
    vi.mocked(resolveFfmpeg).mockRejectedValue(new Error('FFMPEG_PATH is set to "/nowhere"'));
    await expect(requireFfmpeg('tour.gif')).rejects.toThrow('FFMPEG_PATH is set to "/nowhere"');
  });
});
