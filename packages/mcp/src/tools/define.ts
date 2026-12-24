import { z } from 'zod';

/** Shared by the tools that write a file. */
export const overwriteArg = z
  .boolean()
  .optional()
  .describe(
    'Replace the file if one with that name exists. Default false: the call fails instead, and nothing is lost.',
  );
