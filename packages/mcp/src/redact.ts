/**
 * Keeping credentials out of what the server reports on its own account:
 * the network log, the console, errors, the address of the page.
 *
 * URLs carry sign-in codes, session tokens and signatures, and everything a
 * tool answers ends up in the model's context and in transcripts. Names stay
 * and only values are masked, because "the callback came without a `code`"
 * is a thing worth seeing.
 *
 * What the agent asks to read off the page itself (its text, an `href`) is
 * returned as it is: following an invitation link is a normal thing to do.
 */

const MASK = '***';

/** Words that make a parameter a credential wherever they appear in its name. */
const SECRET_WORDS = new Set([
  'assertion',
  'auth',
  'authorization',
  'credential',
  'credentials',
  'hmac',
  'jwt',
  'otp',
  'passcode',
  'passphrase',
  'passwd',
  'password',
  'pwd',
  'samlrequest',
  'samlresponse',
  'secret',
  'sig',
  'signature',
  'ticket',
  'token',
  'verifier',
]);

/**
 * The rest, matched against the name without its separators: words that are
 * a credential only on their own (`code`, but not `country_code`), and names
 * written as one word (`accesstoken`, `apikey`).
 */
const SECRET_NAME =
  /^(?:code|key|pass|sid|session|sessionid|sessionkey|phpsessid|jsessionid)$|(?:token|secret|password|signature|(?:api|access|private|secret|subscription)key(?:id)?)$/;

function looksSecret(name: string): boolean {
  const words = name
    .replace(/%[0-9a-f]{2}/gi, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return words.some((word) => SECRET_WORDS.has(word)) || SECRET_NAME.test(words.join(''));
}

/** Masks the user info of `url` and the values of its credential-like parameters. */
export function redactUrl(url: string): string {
  return (
    url
      .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#]*@/i, `$1${MASK}@`)
      // `#` as well: some sign-in flows put the token in the fragment.
      .replace(/([?&#])([^=&#?]+)=([^&#]+)/g, maskSecret)
      // Some servers keep the session in the path: `/cart;jsessionid=…`.
      .replace(/(;)([^=;/?&#]+)=([^;/?&#]+)/g, maskSecret)
  );
}

function maskSecret(whole: string, separator: string, name: string): string {
  return looksSecret(name) ? `${separator}${name}=${MASK}` : whole;
}

const SHOWN_URL_LIMIT = 500;

/**
 * An address as the server mentions it in a sentence of its own: without
 * credentials, and cut if the site made it absurdly long.
 */
export function shownUrl(url: string): string {
  const redacted = redactUrl(url);
  if (redacted.length <= SHOWN_URL_LIMIT) return redacted;
  return `${redacted.slice(0, SHOWN_URL_LIMIT)}…`;
}

const URL_IN_TEXT = /\b(?:https?|wss?):\/\/[^\s"'<>`]+/gi;

/** {@link redactUrl} for every URL inside a text. */
export function redactUrls(text: string): string {
  return text.replace(URL_IN_TEXT, redactUrl);
}

/**
 * Masks what is in the fields that Playwright quotes in its errors, as in
 * `<input id="pw" value="…"/>`. The quote does not escape what it holds and
 * may be cut short, so neither the kind of field nor the end of its value
 * can be told for certain: the rest of the tag goes, for every input.
 */
export function redactInputs(text: string): string {
  return text.replace(/(<input\b.*?\svalue=").*\/>/gi, `$1${MASK}"…/>`);
}

/**
 * Only the scheme and host of `url`. For the address of a browser we attach
 * to, where the rest is a credential as a whole: hosted browsers put an
 * access token in it, and a local one an ID that is enough to take over.
 */
export function hostOf(url: string): string {
  try {
    const { protocol, host } = new URL(url);
    return `${protocol}//${host}`;
  } catch {
    return '(not a valid URL)';
  }
}

/** {@link hostOf} for every URL inside a text. */
export function hostsIn(text: string): string {
  return text.replace(URL_IN_TEXT, hostOf);
}
