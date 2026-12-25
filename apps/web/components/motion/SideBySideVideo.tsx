'use client';

import { useInView } from 'framer-motion';
import { useEffect, useRef } from 'react';
import { cn } from '../../lib/cn';
import { useReducedMotion } from '../../lib/use-reduced-motion';

interface SideBySideVideoProps {
  className?: string;
}

/**
 * One script recorded twice, on Playwright's own pace and on HumanJS's. Made
 * by `examples/hero-video`. Nothing of it but the poster loads until half of
 * it is on screen; then it plays, and waits while it is off screen.
 */
export function SideBySideVideo({ className }: SideBySideVideoProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const inView = useInView(videoRef, { amount: 0.5 });
  const shouldReduceMotion = useReducedMotion();

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !inView || shouldReduceMotion || video.ended) return;
    // A browser can refuse to start it. The visitor still has the controls.
    video.play().catch(() => undefined);
    return () => video.pause();
  }, [inView, shouldReduceMotion]);

  return (
    <figure className={className}>
      <video
        ref={videoRef}
        className={cn(
          'block aspect-video w-full rounded-2xl border border-hairline bg-ink',
          'outline-none focus-visible:ring-2 focus-visible:ring-accent',
        )}
        src="/video/playwright-and-humanjs.mp4"
        poster="/video/playwright-and-humanjs.jpg"
        width={1920}
        height={1080}
        preload="none"
        controls
        muted
        playsInline
        aria-label="The same script on the same page, twice. Playwright has invited a teammate in about a second. HumanJS reads the intro, moves to each field, types with a typo it corrects, and is done in about fourteen."
      />
      <figcaption className="mt-4 text-balance text-center text-sm text-muted">
        One script, recorded twice. Nothing is sped up or slowed down, so the clocks are real.{' '}
        <a
          href="https://github.com/totigm/humanjs/tree/main/examples/hero-video"
          className="text-muted-strong underline decoration-hairline-strong underline-offset-4 transition-colors hover:text-foreground"
        >
          Make it yourself
        </a>
        .
      </figcaption>
    </figure>
  );
}
