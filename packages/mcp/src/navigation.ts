/**
 * Which addresses an agent may open.
 *
 * Whatever a page shows, the inspection tools hand back to the agent, and
 * the agent can type it into the next page. So a URL that leads into the
 * machine rather than the web (`file:`, `chrome:`, `view-source:`) needs the
 * user's say, given in the environment and not by a tool.
 */
export function assertNavigable(url: string, allowFileUrls: boolean): void {
  const { protocol, href } = new URL(url);
  if (protocol === 'http:' || protocol === 'https:' || href === 'about:blank') return;
  if (protocol === 'file:') {
    if (allowFileUrls) return;
    throw new Error(
      'Opening local files is off. Serve the page over http instead (any static server will do), or ask the user to set HUMANJS_ALLOW_FILE_URLS=true in the "env" block of this server in their MCP client config.',
    );
  }
  throw new Error(`Cannot open a "${protocol}" URL. Use http or https.`);
}
