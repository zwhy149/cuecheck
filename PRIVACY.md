# CueCheck Privacy Policy

Last updated: December 14, 2026

CueCheck is designed as a **local-first** bilingual subtitle quality control workspace.

## 1. Local Processing by Default (Zero Upload)

- **Subtitle files (`.srt`, `.vtt`)** are parsed, aligned, checked, edited, and exported entirely inside your browser / Anna OS sandbox. CueCheck never automatically uploads full subtitle files to any server.
- **Local video files** loaded for synchronized preview are accessed exclusively via browser-local `URL.createObjectURL(file)` and revoked automatically when unloaded or replaced. Videos are never uploaded, stored remotely, or transcoded externally.
- **Project snapshots (`.cuecheck.json`)** saved locally or via Anna OS `storage` contain only subtitle text, timing metadata, bindings, QA rules, glossary terms, and ignored issue signatures. Video file paths, blob URLs, authentication tokens, and unrelated user data are never written.

## 2. Opt-In Anna AI Assistance

- AI assistance is strictly opt-in and disabled unless you explicitly select one or more translated subtitle cues and confirm the pre-flight preview dialog.
- Only sanitized fields are sent to Anna OS `anna.llm.complete`: opaque cue IDs (`z1`, `z2`, …), selected source and target text, character limit, relevant glossary entries, protected terms, and (only if explicitly toggled on) 1 adjacent cue before/after.
- Filenames, file paths, video files, millisecond timecodes, and unselected project content are never sent.
- Cancelling the preview, selecting empty cues, or using CueCheck offline sends **0** AI requests and consumes **0 Energy**.

## 3. Contact

Report privacy or security issues via https://github.com/zwhy149/cuecheck/issues.
