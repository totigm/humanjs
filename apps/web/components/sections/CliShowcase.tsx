'use client';

import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from 'react';
import { cn } from '../../lib/cn';
import { CommandText, CopyCommandButton } from '../code';
import { Container, ScrollReveal, Section, SectionEyebrow, SectionHeadline } from '../primitives';

const PACKAGE = '@humanjs/cli';
const SITE = 'https://your-app.com';

function Code({ children }: { children: ReactNode }) {
  return <code className="font-mono text-[0.8125rem] text-foreground/90">{children}</code>;
}

interface CliCommand {
  name: string;
  command: string;
  /**
   * What the terminal shows after the command, copied from real runs with
   * only the address changed. If a message changes in `packages/cli`, run it
   * again and copy it here. `demo` and `compare` ran against this landing
   * page (without the note `compare` adds when a busy machine drops a frame),
   * `check` against a page with only a light theme, and `replay` against a
   * page whose link was removed after the recording.
   */
  transcript: readonly string[];
  /**
   * True when the output is column-aligned or source code, where wrapping
   * a line would scramble it. Those scroll sideways on a narrow screen;
   * everything else wraps, so a flag at the end of a line is never hidden.
   */
  columns?: boolean;
  about: ReactNode;
}

const commands: readonly CliCommand[] = [
  {
    name: 'demo',
    command: `npx ${PACKAGE} demo ${SITE}`,
    transcript: [
      `toured ${SITE} at 1280×800 in 13.4s`,
      '',
      `$ npx ${PACKAGE} demo ${SITE} --record tour.gif`,
      'Recorded 12 actions to tour.gif',
      '',
      `$ npx ${PACKAGE} demo ${SITE} --personality fast`,
      `toured ${SITE} at 1280×800 in 8.6s`,
    ],
    about: (
      <>
        A real browser lands on your page, reads the heading, scrolls in stages, and drifts the
        cursor over a link — the way a person skims. It never clicks, so nothing on your site
        navigates, submits, or fires.
      </>
    ),
  },
  {
    name: 'compare',
    command: `npx ${PACKAGE} compare ${SITE}`,
    transcript: [
      'recording the Playwright lane (speed: instant)…',
      'recording the HumanJS lane (careful)…',
      'combining…',
      '',
      '  humanjs-compare.mp4',
      '  Playwright 3.5s · HumanJS 11.4s (3.3× longer, and that is the point)',
    ],
    about: (
      <>
        The same tour, twice — straight Playwright, then humanized — stacked side by side into one
        video. The robotic lane finishes early and holds on its last frame while the other is still
        moving. That gap is the point.
      </>
    ),
  },
  {
    name: 'check',
    columns: true,
    command: `npx ${PACKAGE} check ${SITE}`,
    transcript: [
      `checked ${SITE} at 1280×800`,
      '',
      '  baseline       humanjs-check/baseline.png',
      '  dark           humanjs-check/dark.png',
      '                 identical to baseline — the page may have no branch for it',
      '  forced-colors  humanjs-check/forced-colors.png',
      '                 renders differently from baseline',
      '  reduced-motion humanjs-check/reduced-motion.png',
      '                 a still cannot show this — record under it instead:',
      '                 humanjs demo <url> --reduced-motion --record motion.mp4',
    ],
    about: (
      <>
        Renders the page under dark, forced-colors, and reduced-motion, screenshots each, and
        reports which ones it responds to, against a light baseline. A still cannot prove reduced
        motion, and the command says so instead of guessing.
      </>
    ),
  },
  {
    name: 'replay',
    columns: true,
    command: `npx ${PACKAGE} replay flow.json --timeout 3000`,
    transcript: [
      'replaying flow.json — 6 steps (careful, human)',
      '',
      '  ✓  1  goto',
      '  ✓  2  sleep',
      '  ✓  3  read',
      '  ✓  4  sleep',
      '  ✗  5  hover',
      '        locator.waitFor: Timeout 3000ms exceeded.',
      '',
      '  FAIL  step 5 of 6 (hover) · 4.7s',
    ],
    about: (
      <>
        Re-runs a recorded session and exits 1 on the first failed step — a regression check that
        drops into CI with no test framework and no code. Capture the flow once with{' '}
        <Code>--record flow.json</Code>.
      </>
    ),
  },
  {
    name: 'run',
    columns: true,
    command: `npx ${PACKAGE} run flow.ts`,
    transcript: [
      '// flow.ts — the whole file',
      'export default async (human) => {',
      `  await human.goto('${SITE}');`,
      "  await human.click('text=Sign in');",
      '};',
    ],
    about: (
      <>
        Runs a HumanJS flow with the browser and the <Code>human</Code> already wired. Your file is
        only the flow, and <Code>.ts</Code> runs directly — no build step, no tsconfig.
      </>
    ),
  },
];

const facts: { title: string; body: ReactNode }[] = [
  {
    title: 'It never clicks',
    body: (
      <>
        <Code>demo</Code> and <Code>compare</Code> read, scroll, and hover. Point them at production
        without wondering what they will submit.
      </>
    ),
  },
  {
    title: 'It keeps what it saw',
    body: (
      <>
        <Code>--record</Code> picks the format from the extension: a video or GIF, a JSON timeline,
        a HumanJS script, or a Playwright spec.
      </>
    ),
  },
  {
    title: 'Same engine, no project',
    body: (
      <>
        It is <Code>@humanjs/playwright</Code> underneath — same personalities, same seed. What you
        watch is what your tests and agents will do.
      </>
    ),
  },
];

/**
 * Makes a wrapped line continue under its own text instead of under
 * column zero — two characters in for a command or a plain line, and
 * level with the text for one that is already indented.
 */
function hangingIndent(line: string): CSSProperties {
  const leading = line.length - line.trimStart().length;
  const hang = leading > 0 ? leading : 2;
  return { paddingLeft: `${hang}ch`, textIndent: `-${hang}ch` };
}

/** One line of terminal output, with pass / fail marks and follow-up commands picked out. */
function TranscriptLine({ line }: { line: string }) {
  if (line.startsWith('$ ')) {
    return (
      <span className="text-foreground/90">
        <span className="select-none text-muted">$ </span>
        <CommandText command={line.slice(2)} highlight={PACKAGE} />
      </span>
    );
  }
  const mark = /^(\s*)([✓✗])(.*)$/.exec(line);
  if (mark) {
    const [, indent, symbol, rest] = mark;
    return (
      <>
        {indent}
        <span className={symbol === '✓' ? 'text-emerald-400' : 'text-red-400'}>{symbol}</span>
        {rest}
      </>
    );
  }
  if (line.trimStart().startsWith('FAIL')) return <span className="text-red-400">{line}</span>;
  if (line.startsWith('//')) return <span className="text-muted/70">{line}</span>;
  return <>{line}</>;
}

export function CliShowcase() {
  const [active, setActive] = useState(0);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const baseId = useId();

  const select = (index: number) => {
    const next = (index + commands.length) % commands.length;
    setActive(next);
    tabRefs.current[next]?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowRight') select(active + 1);
    else if (event.key === 'ArrowLeft') select(active - 1);
    else if (event.key === 'Home') select(0);
    else if (event.key === 'End') select(commands.length - 1);
    else return;
    event.preventDefault();
  };

  return (
    <Section id="cli" density="default">
      <Container width="lg">
        <ScrollReveal>
          <div className="mb-10 max-w-3xl md:mb-12">
            <SectionEyebrow>No project required</SectionEyebrow>
            <SectionHeadline data-ghost-cursor="true">
              Point it at your app.{' '}
              <span className="font-display italic text-accent">Watch it move.</span>
            </SectionHeadline>
            <p className="mt-6 max-w-xl text-balance text-base text-muted-strong md:text-lg">
              One command opens a real browser on any URL and drives it the way a person would. No
              project, no config, no code — the fastest way to find out whether the motion convinces
              you, on the page you actually care about.
            </p>
          </div>
        </ScrollReveal>

        <div className="grid gap-10 lg:grid-cols-12 lg:gap-12">
          <div className="min-w-0 lg:col-span-8">
            <ScrollReveal delay={0.08}>
              <div className="max-w-3xl overflow-hidden rounded-card-lg border border-accent/20 bg-surface shadow-[0_0_40px_-12px_rgba(245,165,92,0.25)] lg:max-w-none">
                <div
                  role="tablist"
                  aria-label="HumanJS CLI commands"
                  onKeyDown={handleKeyDown}
                  className="flex overflow-x-auto border-b border-hairline px-1 py-1 sm:gap-0.5"
                >
                  {commands.map((item, index) => (
                    <button
                      key={item.name}
                      ref={(node) => {
                        tabRefs.current[index] = node;
                      }}
                      type="button"
                      role="tab"
                      id={`${baseId}-tab-${item.name}`}
                      aria-selected={active === index}
                      aria-controls={`${baseId}-panel-${item.name}`}
                      tabIndex={active === index ? 0 : -1}
                      onClick={() => setActive(index)}
                      className={cn(
                        'rounded-md px-2 py-2 font-mono text-xs transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-accent sm:px-3 sm:py-1.5',
                        active === index
                          ? 'bg-canvas text-foreground'
                          : 'text-muted hover:text-foreground',
                      )}
                    >
                      {item.name}
                    </button>
                  ))}
                </div>

                {/*
                 * Every panel occupies the same grid cell and the inactive ones
                 * are only made invisible, so the card is always as tall as its
                 * tallest command. Switching tabs never moves the page under
                 * the reader.
                 */}
                <div className="grid grid-cols-1">
                  {commands.map((item, index) => (
                    <div
                      key={item.name}
                      role="tabpanel"
                      id={`${baseId}-panel-${item.name}`}
                      aria-labelledby={`${baseId}-tab-${item.name}`}
                      className={cn(
                        'col-start-1 row-start-1 flex min-w-0 flex-col',
                        active !== index && 'invisible',
                      )}
                    >
                      <div className="flex items-start gap-2 py-3 pl-5 pr-3">
                        <span
                          aria-hidden
                          className="select-none font-mono text-sm leading-7 text-muted"
                        >
                          $
                        </span>
                        <code className="min-w-0 flex-1 whitespace-pre-wrap break-words font-mono text-sm leading-7 text-foreground/90">
                          <CommandText command={item.command} highlight={PACKAGE} />
                        </code>
                        <CopyCommandButton command={item.command} />
                      </div>
                      <div className="relative">
                        <pre
                          className={cn(
                            'pb-5 pl-5 font-mono text-xs leading-6 text-muted sm:text-[13px]',
                            item.columns
                              ? 'overflow-x-auto pr-8'
                              : 'whitespace-pre-wrap break-words pr-5',
                          )}
                        >
                          {item.transcript.map((line, lineIndex) => (
                            <span
                              // biome-ignore lint/suspicious/noArrayIndexKey: a static transcript; lines repeat (blank lines) and never reorder
                              key={lineIndex}
                              className="block min-h-6"
                              style={item.columns ? undefined : hangingIndent(line)}
                            >
                              <TranscriptLine line={line} />
                            </span>
                          ))}
                        </pre>
                        {/*
                         * The fade says a column-aligned transcript scrolls
                         * sideways; without it a line that stops mid-word on
                         * a phone just looks broken.
                         */}
                        {item.columns && (
                          <div
                            aria-hidden
                            className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-linear-to-l from-surface to-transparent md:hidden"
                          />
                        )}
                      </div>
                      <p className="mt-auto border-t border-hairline px-5 py-4 text-sm leading-relaxed text-muted-strong">
                        {item.about}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </ScrollReveal>

            <ScrollReveal delay={0.12}>
              <p className="mt-4 max-w-3xl font-mono text-[11px] leading-relaxed text-muted lg:max-w-none">
                Runs a local Chromium through Playwright. The first run downloads it for you, once.
                And it is <span className="text-foreground/90">npx @humanjs/cli</span> — plain{' '}
                <span className="text-foreground/90">npx humanjs</span> is an unrelated package.
              </p>
            </ScrollReveal>
          </div>

          <ScrollReveal delay={0.16} className="lg:col-span-4">
            <dl className="grid gap-x-8 gap-y-7 md:grid-cols-3 lg:grid-cols-1 lg:pt-1">
              {facts.map((fact) => (
                <div key={fact.title}>
                  <dt className="flex items-center gap-2 text-sm font-medium text-foreground">
                    <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                    {fact.title}
                  </dt>
                  <dd className="mt-2 pl-3.5 text-sm leading-relaxed text-muted">{fact.body}</dd>
                </div>
              ))}
            </dl>
          </ScrollReveal>
        </div>
      </Container>
    </Section>
  );
}
