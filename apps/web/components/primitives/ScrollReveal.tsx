'use client';

import { motion } from 'framer-motion';
import type { ReactNode } from 'react';
import { EASE_EXPO, IN_VIEW_MARGIN } from '../../lib/motion';

interface ScrollRevealProps {
  children: ReactNode;
  delay?: number;
  duration?: number;
  y?: number;
  once?: boolean;
  className?: string;
}

/**
 * Fades its children in as they scroll into view. Under reduced motion and
 * without JavaScript, the `data-reveal` rule in globals.css shows them at once.
 */
export function ScrollReveal({
  children,
  delay = 0,
  duration = 0.6,
  y = 16,
  once = true,
  className,
}: ScrollRevealProps) {
  return (
    <motion.div
      data-reveal
      initial={{ opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once, margin: IN_VIEW_MARGIN }}
      transition={{ duration, delay, ease: EASE_EXPO }}
      className={className}
    >
      {children}
    </motion.div>
  );
}
