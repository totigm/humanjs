import cli from '@humanjs/cli/package.json';

/**
 * Whether `npx @humanjs/cli` reaches anything. The package waits at 0.0.0 until
 * the release pull request gives it its first version, so the page starts to
 * name the command with the deploy of that release, and not before. Import this
 * from server components only: it reads a whole manifest.
 */
export const CLI_PUBLISHED = cli.version !== '0.0.0';
