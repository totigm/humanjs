'use client';

import { motion, useInView } from 'framer-motion';
import { useId, useRef } from 'react';
import { EASE_EXPO, IN_VIEW_MARGIN } from '../../lib/motion';
import { useReducedMotion } from '../../lib/use-reduced-motion';

const PATH_A = 'M 50 320 C 120 280, 220 340, 280 240 S 360 100, 380 60';
const PATH_B = 'M 30 340 C 90 260, 180 320, 250 220 S 320 80, 350 40';

export function BezierDecoration() {
  const shouldReduceMotion = useReducedMotion();
  const ref = useRef<SVGSVGElement | null>(null);
  const inView = useInView(ref, { margin: IN_VIEW_MARGIN, once: true });

  // Reduced motion gets the drawing finished instead of drawn. `initial` cannot
  // say so: it is read once, before the preference is known.
  const drawn = inView || shouldReduceMotion;
  const still = { duration: 0 };

  const reactId = useId();
  const warmGradId = `bz-warm-${reactId}`;
  const coolGradId = `bz-cool-${reactId}`;

  return (
    <svg
      ref={ref}
      className="pointer-events-none absolute inset-0 h-full w-full"
      viewBox="0 0 400 360"
      preserveAspectRatio="xMidYMax slice"
      aria-hidden
    >
      <defs>
        <linearGradient id={warmGradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#f5a55c" stopOpacity="0" />
          <stop offset="50%" stopColor="#f5a55c" stopOpacity="0.7" />
          <stop offset="100%" stopColor="#f5a55c" stopOpacity="0.1" />
        </linearGradient>
        <linearGradient id={coolGradId} x1="0%" y1="100%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#5b7cc9" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#5b7cc9" stopOpacity="0.05" />
        </linearGradient>
      </defs>

      <motion.path
        d={PATH_A}
        fill="none"
        stroke={`url(#${warmGradId})`}
        strokeWidth="1.75"
        strokeLinecap="round"
        initial={{ pathLength: 0, opacity: 0 }}
        animate={drawn ? { pathLength: 1, opacity: 1 } : undefined}
        transition={shouldReduceMotion ? still : { duration: 1.6, ease: EASE_EXPO }}
      />
      <motion.path
        d={PATH_B}
        fill="none"
        stroke={`url(#${coolGradId})`}
        strokeWidth="1.25"
        strokeLinecap="round"
        initial={{ pathLength: 0, opacity: 0 }}
        animate={drawn ? { pathLength: 1, opacity: 1 } : undefined}
        transition={shouldReduceMotion ? still : { duration: 1.8, delay: 0.25, ease: EASE_EXPO }}
      />

      <motion.g
        initial={{ opacity: 0 }}
        animate={drawn ? { opacity: 1 } : undefined}
        transition={shouldReduceMotion ? still : { delay: 1.5, duration: 0.5 }}
      >
        <circle cx="380" cy="60" r="3" fill="#f5a55c" />
        <circle cx="380" cy="60" r="8" fill="none" stroke="#f5a55c" strokeOpacity="0.4" />
      </motion.g>

      <motion.circle
        cx="50"
        cy="320"
        r="2.5"
        fill="#f5a55c"
        opacity="0.6"
        initial={{ opacity: 0 }}
        animate={drawn ? { opacity: 0.6 } : undefined}
        transition={shouldReduceMotion ? still : { delay: 0, duration: 0.3 }}
      />
    </svg>
  );
}
