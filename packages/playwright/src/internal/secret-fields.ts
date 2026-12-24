/**
 * CSS selector for the fields whose value must not be shown: passwords, and
 * what the page declares as a one-time code or as the number or security code
 * of a card. `autocomplete` counts as well as `type`, because a "show
 * password" toggle turns the field into `type="text"`.
 *
 * A selector, so that a function running in the page can take it as an
 * argument.
 */
export const SECRET_FIELDS = `:is(input, textarea):is(${[
  '[type="password" i]',
  ...['current-password', 'new-password', 'one-time-code', 'cc-number', 'cc-csc'].map(
    (purpose) => `[autocomplete~="${purpose}" i]`,
  ),
].join(', ')})`;
