'use client';

import type { PresetName } from '@humanjs/core';
import { AnimatePresence, motion } from 'framer-motion';
import type { ReactNode } from 'react';
import { EASE_EXPO } from '../../../lib/motion';

interface ConfigSnippetProps {
  personality: PresetName;
  curvature: number;
  travelMs: number;
  dirty: boolean;
}

/**
 * The `createHuman` option that reproduces what the sliders show, ready to
 * paste: a preset name as it is, or `extends` with the changed settings.
 */
export function ConfigSnippet({ personality, curvature, travelMs, dirty }: ConfigSnippetProps) {
  const preset = <span className="text-accent">{`'${personality}'`}</span>;
  return (
    <pre className="overflow-x-auto rounded-card border border-hairline bg-canvas p-4 font-mono text-[11px] leading-relaxed text-foreground/90">
      <span className="text-muted">{'{'}</span>
      <span className="block pl-3">{dirty ? 'personality: {' : <>personality: {preset},</>}</span>
      <AnimatePresence initial={false}>
        {dirty && (
          <motion.span
            key="overrides"
            initial={{ opacity: 0, height: 0, y: -4 }}
            animate={{ opacity: 1, height: 'auto', y: 0 }}
            exit={{ opacity: 0, height: 0, y: -4 }}
            transition={{ duration: 0.32, ease: EASE_EXPO, opacity: { duration: 0.24 } }}
            className="block overflow-hidden pl-3"
          >
            <span className="block pl-3">extends: {preset},</span>
            <span className="block pl-3">
              {'mouse: { '}
              <Changing value={`curvature: ${curvature.toFixed(2)}`} />
              {', '}
              <Changing value={`travelTimeMs: ${travelMs}`} />
              {' },'}
            </span>
            <span className="block">{'},'}</span>
          </motion.span>
        )}
      </AnimatePresence>
      <span className="text-muted">{'}'}</span>
    </pre>
  );
}

/** Blinks when its text changes, so the eye finds what the slider moved. */
function Changing({ value }: { value: string }): ReactNode {
  return (
    <motion.span
      key={value}
      initial={{ opacity: 0.4 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.18 }}
      className="text-accent"
    >
      {value}
    </motion.span>
  );
}
