import { useSyncExternalStore } from 'react';

const QUERY = '(prefers-reduced-motion: reduce)';

function subscribe(onChange: () => void): () => void {
  const media = window.matchMedia(QUERY);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

/**
 * Whether the visitor asked for less motion. The server cannot know, so the
 * page is built for motion, and this answers `false` until React has taken
 * that HTML over. framer-motion's hook of the same name answers from the first
 * client render: a component that renders something else for reduced motion
 * then does not match the HTML, and React throws the whole page away.
 *
 * Two consequences. Effects run once with `false` before they run with `true`,
 * so motion must not start in the first of those runs without a way to stop.
 * And what has to be right from the first paint belongs in CSS.
 */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(QUERY).matches,
    () => false,
  );
}
