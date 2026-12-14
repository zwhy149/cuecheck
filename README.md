# CueCheck — Bilingual Subtitle Quality Control Workspace

**CueCheck** is a standalone, local-first bilingual subtitle quality control workbench built for video editors, YouTube & TikTok creators, course producers, and subtitle translators on **Anna OS**.

Every core workflow — importing SRT & WebVTT tracks, sweep-line timeline alignment, 10+ deterministic QA checks, local video sync preview, millisecond editing, atomic batch time shifting, undo/redo, project save/restore, and verified SRT/VTT/bilingual/CSV exports — runs **100% locally at 0 Energy**, even when AI models are offline, disabled, or out of quota.

![CueCheck Cover](docs/assets/social-cover.png)

## Core Features (0 Energy Local Engine)

- **UTF-8 SRT & WebVTT Parser**: Handles BOM, CRLF/LF, multi-line cues, hours > 01:00:00, short VTT timestamps, duplicate external IDs without overwriting, malformed timecode line diagnostics, and lossless preservation of `STYLE`/`NOTE`/`REGION`/positioning/markup metadata (with explicit user confirmation for a plain-text copy).
- **Sweep-Line Alignment Engine**: Matches source and target tracks in `O((N + M) log(N + M))` time (5,000 cues import + align + QA in ~100 ms), preserves ambiguous multi-candidates for manual confirmation, supports 1-to-many / many-to-1 links, manual bind/unbind with persistent exclusion intent, and 1-click translation creation at missing slots.
- **10+ Real-Time Quality Checks**: Malformed timecodes, negative/zero duration, same-track overlaps (including nested intervals; cross-track overlap is never misflagged), possible missing translations, blank cues, grapheme-accurate single-line character length (`Intl.Segmenter` — preserves compound emojis and combining marks, excludes whitespace/newlines, strict `>` comparison), reading speed (CPS), customizable glossary consistency, and number/unit discrepancy alerts.
- **Local Video Sync Preview**: Plays any browser-supported local video via `ObjectURL` (zero upload, zero transcoding) with live bilingual overlay captions, click-to-seek, playback speed (`0.75x`–`2x`), single-cue loop, ±1s audition, independent preview offset (never alters exports), and automatic `URL.revokeObjectURL` cleanup.
- **Production Exports with Round-Trip Verification**: Repaired single-track SRT/VTT, time-sliced bilingual SRT (source-top or target-top with exact active-cue slicing and short-slice warnings), formula-injection-safe QA report CSV, and local JSON project snapshots (excluding video paths and credentials).
- **Opt-In Anna AI Accelerator**: Strictly selection-only for cues with existing translations via official ESM `AnnaAppRuntime.connect()` and `anna.llm.complete` (`thinking: false`). Shows sanitized JSON payload and transparent Energy estimate upfront, validates returned JSON structure, ID set, numbers/units, protected terms, and stale edit versions, and renders per-cue diffs with Undo.

## Screenshots

| Desktop QC Workbench | Local Video Sync Preview | Mobile (`390×844`) |
| --- | --- | --- |
| ![Desktop](docs/assets/cuecheck-desktop-en.png) | ![Video Sync](docs/assets/cuecheck-qa-video.png) | ![Mobile](docs/assets/cuecheck-mobile.png) |

## Quick Start & Verification

```bash
cd app
npm install
npm run dev          # Local Vite dev server
npm run typecheck    # Strict TypeScript check
npm test             # Core engine, CSV, 5000-cue benchmark, AI guardrail & oracle tests
npm run build        # Production build into app/bundle/
npm run validate:anna # Strict Anna OS schema validation
```

## License

MIT
