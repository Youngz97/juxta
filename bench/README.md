# Benchmarks (`bench/`)

End-to-end Chrome extension benchmarks measuring latency, cache speed, noise rate, and YouTube subtitle alignment in a real browser.

---

## 1. Webpage Translation (`bench/web.mjs`)

```bash
# Built-in free Microsoft engine (no API key required)
JUXTA_ENGINE=microsoft node bench/web.mjs

# Local streaming mock (measures extension pipeline overhead only)
npm run bench:web

# Real LLM endpoint (optional HTTP proxy via JUXTA_PROXY)
JUXTA_PROXY=http://127.0.0.1:7890 \
JUXTA_API_KEY=sk-xxx JUXTA_BASE_URL=https://api.deepseek.com/v1 JUXTA_MODEL=deepseek-chat \
npm run bench:web

# Subset of sites / skip cached reload pass
node bench/web.mjs --only=wikipedia,github-repo --no-reload
```

- **Benchmark suite**: Defined in `bench/sites.mjs` (11 technical, documentation, and discussion pages). Each site defines `noise` selectors for UI chrome / file trees / metadata where translated spans count as false positives.
- **Metrics**:
  - **First paragraph (`<= 500ms`)**: Time from `TOGGLE_TRANSLATE` to the first streaming or completed `.jx-trans` node.
  - **Viewport done (`<= 1500ms`)**: Time until all visible paragraphs finish and settle across consecutive polls.
  - **Reload viewport (`<= 100ms`)**: Cached second-visit viewport completion time.
  - **Noise rate (`<= 5%`) & Failure rate (`<= 0.5%`)**.
- **Isolation**: Launches Chrome for Testing via CDP with a temporary user profile directory that is deleted automatically on exit. Raw JSON results are written to `bench/results/` (gitignored).

---

## 2. YouTube Bilingual Subtitles (`bench/youtube.mjs`)

```bash
JUXTA_PROXY=http://127.0.0.1:7890 JUXTA_API_KEY=sk-xxx node bench/youtube.mjs [--video=ID,ID] [--observe=40] [--no-judge] [--shots]
```

- **First cue (`<= 1500ms`)**: Delay after playback starts until the bilingual overlay renders translated text.
- **Seek recovery (`<= 1000ms`)**: Delay after seeking to the midpoint until the new cue translation renders.
- **Extra `timedtext` / `tlang` (`0`)**: Verifies zero `tlang` machine-track requests.
- **Fragment rate (`< 3%`)**: Share of cues with `<= 2` words during the observation window.
- **Misalignment rate (`< 1%`)**: Optional LLM-as-a-judge semantic alignment check across observed cues.
