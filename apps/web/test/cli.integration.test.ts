import cli from '@humanjs/cli/package.json';
import { describe, expect, inject, it } from 'vitest';

describe('the CLI on the landing page', () => {
  it('is offered only once it is on npm', async () => {
    const html = await (await fetch(inject('siteUrl'))).text();
    // One of each surface: the command, the section, and the links to it.
    const surfaces = ['@humanjs/cli', 'id="cli"', 'href="#cli"'];
    const published = cli.version !== '0.0.0';

    expect(surfaces.map((surface) => [surface, html.includes(surface)])).toEqual(
      surfaces.map((surface) => [surface, published]),
    );
  });
});
