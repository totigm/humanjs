'use client';

import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { cn } from '../../lib/cn';

interface CommandTextProps {
  command: string;
  /** Substring picked out in the accent colour — usually the package name. */
  highlight?: string;
}

/** A shell command with one token (the package) carrying the accent. */
export function CommandText({ command, highlight }: CommandTextProps) {
  const at = highlight ? command.indexOf(highlight) : -1;
  if (!highlight || at === -1) return <>{command}</>;
  return (
    <>
      {command.slice(0, at)}
      <span className="text-accent">{highlight}</span>
      {command.slice(at + highlight.length)}
    </>
  );
}

interface CopyCommandButtonProps {
  command: string;
  className?: string;
}

/** Copies a command to the clipboard and confirms for a beat. */
export function CopyCommandButton({ command, className }: CopyCommandButtonProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      aria-label={copied ? 'Copied' : 'Copy command'}
      className={cn(
        'flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
        className,
      )}
    >
      {copied ? <Check className="h-3.5 w-3.5 text-accent" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  );
}

interface CommandLineProps extends CommandTextProps {
  className?: string;
}

/**
 * A single copyable shell command.
 *
 * The command wraps at its spaces instead of scrolling sideways: on a
 * phone the line breaks before the URL, with the continuation hanging
 * under the command rather than under the prompt, so it still reads as
 * one command. A sideways-scrolling box would hide the half that matters.
 */
export function CommandLine({ command, highlight, className }: CommandLineProps) {
  return (
    <div
      className={cn(
        'flex items-start gap-3 rounded-card border border-hairline bg-surface py-2.5 pl-4 pr-2',
        className,
      )}
    >
      <span aria-hidden className="select-none font-mono text-sm leading-7 text-muted">
        $
      </span>
      <code className="min-w-0 flex-1 whitespace-pre-wrap break-words font-mono text-sm leading-7 text-foreground/90">
        <CommandText command={command} highlight={highlight} />
      </code>
      <CopyCommandButton command={command} />
    </div>
  );
}
