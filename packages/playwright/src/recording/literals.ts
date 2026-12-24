/** Single-quoted JS string literal, escaped. */
export function quote(value: string): string {
  return `'${value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')}'`;
}

/**
 * A plain value as source code: strings, numbers, booleans, null, and arrays
 * and objects of those. An object's undefined properties are left out.
 */
export function literal(value: unknown): string {
  if (typeof value === 'string') return quote(value);
  if (Array.isArray(value)) return `[${value.map(literal).join(', ')}]`;
  if (typeof value === 'object' && value !== null) {
    const properties = Object.entries(value)
      .filter(([, property]) => property !== undefined)
      .map(([key, property]) => {
        const name = /^[A-Za-z_$][\w$]*$/.test(key) ? key : quote(key);
        return `${name}: ${literal(property)}`;
      });
    return properties.length > 0 ? `{ ${properties.join(', ')} }` : '{}';
  }
  return String(value);
}

/** Any value a JSON file can hold, as text. `String()` throws on an object like `{"toString": 1}`. */
export function asText(value: unknown): string {
  if (Array.isArray(value)) return value.map(asText).join(', ');
  return typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value ?? '');
}

/**
 * Text made safe to sit in a `//` comment: one line, bounded length.
 *
 * A line terminator ends the comment and turns the rest into code, and some of
 * what lands here comes from outside the recording script — a step label, an
 * action type read from a JSON file. Every control character goes, plus
 * U+2028 / U+2029, which JavaScript also treats as line terminators.
 */
export function commentText(value: unknown): string {
  return asText(value)
    .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')
    .trim()
    .slice(0, 200);
}
