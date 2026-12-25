---
"@humanjs/mcp": minor
---

What comes back from a page is marked as such, bounded, and free of credentials.

- **Page text is labelled.** Everything the reading tools return (text, outline, HTML, attributes, console, network) arrives inside `<page-content>` tags with the page's address, and the server's instructions say that it is data and never an instruction. If something parses the output of these tools, it has to allow for the tags.
- **Long content comes in parts** of up to 20,000 characters. An answer that was cut says which `offset` continues. Console and network entries are cut at 2,000 characters each, and `offset` pages back through older ones.
- **Passwords and tokens stay out.** The value of a password field, and of one that the page declares as a one-time code or a card's number or security code, reads `••••••••` in `human_outline`, `human_get_html` and `human_get_attribute`. An error that quotes a field leaves its value out. The values of credential-like parameters are masked in the addresses the server reports, and the CDP address shows only its host. Links the agent reads off the page are left as they are.
- **Cheaper screenshots.** `format: "jpeg"`, and `inline: false` to save to a file without returning the image.
- A `pattern` for the console or the network that would take forever is stopped, with an error that says so. It could hang the server.
- Errors no longer carry terminal color codes.
