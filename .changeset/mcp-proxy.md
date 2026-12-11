---
'@humanjs/mcp': minor
---

`HUMANJS_PROXY` sends browser traffic through a proxy (`http`, `https` or `socks5`), e.g. a static ISP proxy for a fixed exit IP. With Camoufox, timezone, locale, geolocation and the WebRTC IP are matched to the proxy's exit IP. `HUMANJS_PROXY_PASSWORD_FILE` reads the password from a file so it stays out of the MCP client config. `human_browser_info` shows the proxy server, never its credentials.
