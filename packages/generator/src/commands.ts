import type { AssertKind, ClientMessage, ExportFormat, StepPatch } from './protocol';

/**
 * Checks what arrives over the dashboard's WebSocket.
 *
 * A command edits the timeline, writes files or starts a browser, so it is
 * rebuilt from the fields its type is known to have before anything acts on it.
 * One that does not fit is refused whole.
 */

/** Same ceiling as a captured value: editing one must never be refused. */
const MAX_VALUE = 100_000;
/** Selectors, labels, variable names, URLs. */
const MAX_TEXT = 4_000;
const MAX_IDS = 10_000;
const MAX_FILES = 200;

const ASSERT_KINDS: readonly AssertKind[] = ['visible', 'text', 'url'];
const EXPORT_FORMATS: readonly ExportFormat[] = ['spec', 'script', 'mp4', 'gif'];

type Fields = Record<string, unknown>;

function isRecord(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown, limit = MAX_TEXT): value is string {
  return typeof value === 'string' && value.length <= limit;
}

function isOptionalText(value: unknown, limit = MAX_TEXT): value is string | undefined {
  return value === undefined || isText(value, limit);
}

function isFileList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= MAX_FILES && value.every((path) => isText(path));
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return allowed.some((option) => option === value);
}

function parsePatch(value: unknown): StepPatch | null {
  if (!isRecord(value)) return null;
  const { target, from, to, files, inputValue, label, secret } = value;
  if (!isOptionalText(target) || !isOptionalText(from) || !isOptionalText(to)) return null;
  if (!isOptionalText(label)) return null;
  if (files !== undefined && !isFileList(files)) return null;
  if (!isOptionalText(inputValue, MAX_VALUE)) return null;
  if (secret !== null && !isOptionalText(secret)) return null;
  return {
    ...(target === undefined ? {} : { target }),
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
    ...(files === undefined ? {} : { files }),
    ...(inputValue === undefined ? {} : { inputValue }),
    ...(label === undefined ? {} : { label }),
    ...(secret === undefined ? {} : { secret }),
  };
}

function parseAssert({ afterId, kind, target, value }: Fields): ClientMessage | null {
  if (afterId !== null && !isText(afterId)) return null;
  if (!isOneOf(kind, ASSERT_KINDS) || !isOptionalText(target)) return null;
  if (!isOptionalText(value, MAX_VALUE)) return null;
  return {
    type: 'addAssert',
    afterId,
    kind,
    ...(target === undefined ? {} : { target }),
    ...(value === undefined ? {} : { value }),
  };
}

/** Returns the command rebuilt from its known fields, or null if it is not one. */
export function parseCommand(message: unknown): ClientMessage | null {
  if (!isRecord(message)) return null;
  switch (message.type) {
    case 'delete':
      return isText(message.id) ? { type: 'delete', id: message.id } : null;
    case 'move': {
      const { id, toIndex } = message;
      if (!isText(id) || typeof toIndex !== 'number' || !Number.isInteger(toIndex)) return null;
      return { type: 'move', id, toIndex };
    }
    case 'reorder': {
      const { ids } = message;
      if (!Array.isArray(ids) || ids.length > MAX_IDS) return null;
      return ids.every((id) => isText(id)) ? { type: 'reorder', ids } : null;
    }
    case 'update': {
      const patch = parsePatch(message.patch);
      return isText(message.id) && patch ? { type: 'update', id: message.id, patch } : null;
    }
    case 'addAssert':
      return parseAssert(message);
    case 'setPersonality':
      return isText(message.personality)
        ? { type: 'setPersonality', personality: message.personality }
        : null;
    case 'export':
      return isOneOf(message.format, EXPORT_FORMATS)
        ? { type: 'export', format: message.format }
        : null;
    case 'replay':
      return { type: 'replay' };
    case 'cancelReplay':
      return { type: 'cancelReplay' };
    default:
      return null;
  }
}
