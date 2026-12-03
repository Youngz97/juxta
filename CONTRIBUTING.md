# Contributing to Juxta · 随心译

Thank you for your interest in contributing to **Juxta**!

## Development Setup

Requirements: **Node.js 22+** and **npm 10+**.

```bash
npm install
npm run dev        # Start WXT development server with hot reload
```

Load the unpacked extension from `dist/juxta-dev` (for `dev`) or `dist/juxta` (after `npm run build`) at `chrome://extensions`.

## Verification Checklist Before Opening a PR

All pull requests should pass:

```bash
npm run typecheck  # Zero TypeScript errors
npm test           # All Vitest unit tests passing
npm run build      # Production Chrome MV3 build <= 5 MB
```

For webpage extraction, engine, or scheduling changes, also run the real-browser webpage benchmark (no API key required using the built-in Microsoft engine):

```bash
JUXTA_ENGINE=microsoft node bench/web.mjs
```

See [bench/README.md](bench/README.md) for LLM and YouTube benchmarks.

## Project Guidelines

- **Benchmark-verified changes**: Keep first-paragraph latency, viewport completion latency, and false-positive noise translation rates within the targets enforced by `bench/web.mjs` and `bench/youtube.mjs`.
- **No secrets or company-specific endpoints in code**: Never commit API keys, personal tokens, or internal enterprise URLs. Enterprise gateways should be configured at runtime or shared via sanitized JSON templates (`schema: "juxta-provider-v1"`).
- **Keep it fast & minimal**: Avoid adding heavy dependencies or broad Chrome permissions without clear justification.
- **Add unit tests**: Every bug fix or protocol/parser enhancement should include targeted unit tests under `tests/**/*.test.ts`.
