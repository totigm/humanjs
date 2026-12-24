import { ArrowRight } from 'lucide-react';
import type { CSSProperties } from 'react';
import { PLAYWRIGHT_VERSION } from '../../lib/version';
import { CommandLine } from '../code';
import { GithubMark } from '../icons';
import { MiniCursorDemo } from '../motion';
import { Button } from '../primitives';

/**
 * Entrance for everything above the fold, as a CSS animation (`rise` in
 * globals.css) so it plays with the first paint. Driven from JavaScript, the
 * headline is in the HTML but stays invisible until the bundle has loaded and
 * hydrated.
 */
function rise(delay: number, distance = 16): CSSProperties {
  return { '--rise-delay': `${delay}s`, '--rise-from': `${distance}px` } as CSSProperties;
}

interface HeroProps {
  /** Offer the CLI command under the demo, once the CLI is on npm. */
  showCli: boolean;
}

export function Hero({ showCli }: HeroProps) {
  return (
    <section id="top" className="relative overflow-hidden pt-28 pb-20 md:pt-36 md:pb-28">
      {/* Editorial background grid */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 opacity-[0.025]"
        style={{
          backgroundImage:
            'linear-gradient(to right, #f5ede0 1px, transparent 1px), linear-gradient(to bottom, #f5ede0 1px, transparent 1px)',
          backgroundSize: '80px 80px',
        }}
      />
      {/* Amber halo */}
      <div
        aria-hidden
        className="pointer-events-none absolute -top-32 left-1/4 -z-10 h-[600px] w-[600px] rounded-full opacity-50 blur-3xl"
        style={{
          background: 'radial-gradient(circle, rgba(245,165,92,0.10), transparent 60%)',
        }}
      />

      <div className="mx-auto max-w-7xl px-6 md:px-10">
        <p
          className="rise mb-8 font-mono text-[11px] uppercase tracking-[0.32em] text-muted"
          style={rise(0, 8)}
        >
          <span className="text-accent">{PLAYWRIGHT_VERSION}</span>
          <span aria-hidden className="mx-3 text-muted/40">
            /
          </span>
          MIT licensed
          <span aria-hidden className="mx-3 text-muted/40">
            /
          </span>
          Built on Playwright
        </p>

        <div className="grid grid-cols-1 gap-12 lg:grid-cols-12 lg:gap-8">
          <div className="lg:col-span-7">
            <h1 className="font-sans text-[clamp(2.75rem,7.5vw,7rem)] font-medium leading-[0.95] tracking-[-0.025em] text-foreground">
              <span className="rise block" style={rise(0.05, 30)}>
                <span className="font-display italic text-accent" data-ghost-cursor="true">
                  Humanize
                </span>{' '}
                <span>the cursor.</span>
              </span>
              <span
                className="rise block text-muted-strong"
                style={{ ...rise(0.13, 30), color: 'var(--color-muted-strong)' }}
              >
                The typing.
              </span>
              <span
                className="rise block"
                style={{ ...rise(0.21, 30), color: 'var(--color-muted)' }}
              >
                The pace.
              </span>
            </h1>

            <p
              className="rise mt-10 max-w-[34rem] text-pretty text-lg leading-relaxed text-muted-strong md:text-xl"
              style={rise(0.35)}
            >
              The Playwright wrapper that gives browser automation a heartbeat. Real Bezier paths,
              real typing rhythm, real pre-click dwell — driven by four personalities you can
              extend, compose, or replace.
            </p>

            <div
              className="rise mt-10 flex flex-col items-start gap-3 sm:flex-row sm:items-center"
              style={rise(0.45)}
            >
              <Button size="lg" href="#install">
                Read the install
                <ArrowRight className="h-4 w-4" />
              </Button>
              <Button size="lg" variant="secondary" href="https://github.com/totigm/humanjs">
                <GithubMark size={16} />
                <span>totigm/humanjs</span>
              </Button>
            </div>

            <div
              className="rise mt-12 flex flex-wrap items-center gap-x-6 gap-y-2 font-mono text-[11px] uppercase tracking-[0.18em] text-muted/70"
              style={rise(0.55)}
            >
              <span>Bezier · jitter · dwell</span>
              <span aria-hidden className="text-muted/40">
                ·
              </span>
              <span>4 personalities</span>
              <span aria-hidden className="text-muted/40">
                ·
              </span>
              <span>Deterministic by seed</span>
            </div>
          </div>

          <div className="rise relative lg:col-span-5 lg:pt-12" style={rise(0.4)}>
            <div className="relative">
              <div
                aria-hidden
                className="pointer-events-none absolute -inset-6 -z-10 rounded-[2rem] opacity-50 blur-2xl"
                style={{
                  background:
                    'radial-gradient(60% 50% at 50% 50%, rgba(245,165,92,0.18), transparent 70%)',
                }}
              />
              <MiniCursorDemo />
              <p className="mt-4 font-mono text-[10px] uppercase tracking-[0.2em] text-muted/60">
                Live. Powered by <span className="text-accent">@humanjs/core</span>{' '}
                <span aria-hidden className="text-muted/40">
                  ·
                </span>{' '}
                rerolls every cycle
              </p>
            </div>

            {/*
             * Directly under the live demo on purpose: the demo shows the
             * motion on our buttons, and this is the same thing on the
             * visitor's own page. It also keeps the command above the fold
             * on a laptop, where the left column's buttons already sit at
             * the edge.
             */}
            {showCli && (
              <div className="mt-8">
                <p className="mb-2.5 font-mono text-[11px] uppercase tracking-[0.18em] text-muted">
                  <span className="text-accent">No project needed</span>
                  <span aria-hidden className="mx-2 text-muted/40">
                    /
                  </span>
                  try it on your app
                </p>
                <CommandLine
                  command="npx @humanjs/cli demo https://your-app.com"
                  highlight="@humanjs/cli"
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
