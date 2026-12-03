# Security Policy

## Security Architecture Highlights

Juxta is designed around strict least-privilege isolation for Bring-Your-Own-Key (BYOK) and custom enterprise gateway usage:

1. **Trusted Storage & Origin-Bound Secret Vault**: `chrome.storage.local` is locked via `setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })`, and API keys live exclusively in extension-origin IndexedDB (`juxta-secrets-v1`). Every stored key is bound to the exact `origin` of its configured Base URL—changing a profile's domain clears the key in Options and refuses to attach the previous origin's key in the background worker.
2. **Tiered Sender Verification & Transport Guards**:
   - Secret reads/writes, connection tests, and model listing (`LOAD_FULL_SETTINGS`, `SAVE_FULL_SETTINGS`, `TEST_CONNECTION`, `FETCH_MODELS`) are strictly restricted to the top-level `options.html` page (`frameId === 0`), rejecting `popup.html`, `offscreen.html`, `pdf-viewer.html`, and all webpage/iframe callers.
   - Cloud metadata/link-local SSRF addresses (`169.254.0.0/16`, `100.100.100.200`, `metadata.google.internal`, `metadata.goog`, `metadata.tencentyun.com`, trailing-dot FQDN variants, `fe80::/10`, `[fd00:ec2::254]`, and IPv4-mapped/translated/compatible/NAT64 IPv6 forms `[::ffff:169.254.x.x]`, `[::169.254.x.x]`, `[64:ff9b::169.254.x.x]`, etc.) are blocked, API keys and credential-bearing custom headers are never transmitted over cleartext `http://` except to localhost loopback, and LLM requests disallow HTTP redirects (`redirect: 'error'`) to prevent credential downgrade/cross-origin forwarding.
   - Remote PDF fetches validate the initial URL before fetching, perform the first request without cookies (`credentials: 'omit'`, `referrerPolicy: 'no-referrer'`, `redirect: 'follow'` so legitimate academic 301/302 PDF links work in Chrome without hitting Blink `opaqueredirect`), validate the final `response.url` and cancel the stream before reading bytes if redirected to a blocked host (note: without requesting `webRequest`, Chrome's Fetch API does not expose intermediate `Location` headers prior to following uncredentialed redirects), and only retry once with cookies (`credentials: 'include'`, `redirect: 'error'`) on a direct, non-redirected same-origin 401/403.
   - Exported provider JSON templates automatically strip `apiKey`, credential-bearing `customHeaders` (by header name or bearer/token/key value pattern), and sensitive query parameters in `baseUrl`.
   - Webpage content scripts receive sanitized settings (`apiKey`, `customHeaders`, and `extraBody` stripped) and sanitized error messages (raw upstream HTTP bodies are never echoed into webpage DOM).
3. **Strict Offline Mode**: When the experimental Chrome Built-in Translator engine is selected, Juxta never silently falls back to external cloud translation endpoints.
4. **DOM, Shadow Root & Protocol Sanitization**: Webpage UI widgets (floating pill, selection popover, input toast, subtitle sidebar, Netflix subtitle overlay) mount inside `closed` Shadow roots (`#juxta-yt-overlay-root` keeps an `open` Shadow root containing only subtitle text/toggle buttons with zero credentials or configuration to support automated benchmark assertions); cloned inline elements (`<code>`, `<kbd>`, math formulas) strip `id`, `name`, `on*` attributes, control-character-obfuscated URL schemes, and unsafe HTML/SVG/MathML tags; batch prompts neutralize injected `[[JX:N]]` and `</context>` markers.
5. **Explicit CSP & Minimal Permissions**: Extension pages enforce `script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`, and the manifest requests only `storage`, `activeTab`, `offscreen`, and `http(s)://*/*`.

## Reporting a Vulnerability

If you discover a security issue (such as secret exposure, XSS/DOM injection, SSRF via background messaging, or unsafe URL handling):

- Please **do not** open a public issue with exploit details before a fix is available.
- Use GitHub's **Private Vulnerability Reporting** ("Security" tab -> "Report a vulnerability") on this repository, or contact the maintainer directly.
- Include reproduction steps, affected files, and Chrome / extension version.

We aim to acknowledge reports within 72 hours and release a patch promptly.
