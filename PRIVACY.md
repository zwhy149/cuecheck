# CueCheck privacy notice

Updated December 22, 2026 · Version 1.6.0

## Editing and exports

CueCheck parses SRT, WebVTT, ASS and SSA in the browser. Editing, timing checks, preview, waveform extraction and downloads use local processing. Media is opened through a temporary browser URL. CueCheck releases that URL when the file is replaced or closed. Playback and local transcription do not send your audio or video to Anna AI. Project files exclude media. Paid speech recognition can send audio only after the separate approval described below.

Downloaded subtitles, reports and projects may contain private text. A revision report can include earlier wording. Check a file before sharing it.

## Turning audio or video into captions

**Precise**, **Fast** and local rechecks use packaged speech models. Voice detection, decoding, microphone channel selection, creation of waveforms, timing and name matching run on your device. The host may load app resources, including model weights, when a feature opens. There is no microphone capture. The app drops its temporary media references when you close the dialog or unload the file. Opening a transcript for editing keeps the original file attached for playback in the current window.

The local review also checks for possible Mandarin homophones and matches to vocabulary for the current language. It can suggest changes. It never submits those suggestions for paid recognition or silently replaces the draft.

Reference scripts you paste or open for transcript comparison are processed in this dialog on your device. They are not sent to Anna AI or stored as a separate document. Accepted wording becomes part of the transcript. A project may store the character positions and lengths of words still marked for listening.

**Anna AI speech recognition** is optional. Asking for an estimate checks available speech models, prices and remaining CU. It sends no recording. The cost screen lists the proposed ranges and the estimated cost. You can listen to the proposed audio on your device before you decide. Confirming sends those ranges as mono WAV audio to Anna with the audio format, model name and optional language code. These extracts can include surrounding voices and identifying details. Use only material you are entitled to process. No video frames, filenames, local paths, speech vocabulary list, complete project or existing captions accompany the speech request. Selecting a full recording may send all of its speech.

You can cancel before confirming. Once started, Stop prevents later requests. An excerpt already sent may still be billed. CueCheck does not retry automatically. If a price cannot be determined, the paid transcription cannot start. Check the actual charge in Anna. Review the transcript before applying it. Timing is estimated locally, including for Anna results.

## Saving and restoring a project

Use **Export** to download a project JSON file without invoking Anna storage. **Save** or Ctrl/Cmd+S writes the project to browser storage and, when available, Anna app storage. On startup the app attempts to restore the most recently saved snapshot unless you already started another action. File → Reopen last save returns to the saved snapshot in the current session. Clearing browser storage does not erase the Anna copy.

CueCheck can also keep one recovery draft in this browser profile. It is written automatically after editing, including text that has not yet left the active field. It can contain the same sensitive subtitle data as a saved project. A recovery draft is stored separately from manual saves and is never sent to Anna storage by the draft feature. On reopening, choose whether to restore a newer draft, discard it or decide later. You can reopen a pending offer from **File → Review local draft**. A successful manual save can retire the corresponding draft. Clearing site data removes local copies, including local translation memory. Anyone with access to this profile may be able to read local data.

The snapshot includes project and subtitle filenames, original subtitle file contents, edited text, times, matching decisions, language and QA settings, glossary entries and ignored checks. It may include the selected subtitle ID and track for resuming, word text and timing, a timing source, speaker names or identifiers and review markers. Raw decoder scores are excluded. Transcribed text becomes part of the project when you apply it. The subtitle filename and project title may be derived from the recording name. It excludes media, media paths, temporary URLs and authentication credentials. Browser and Anna storage availability depend on your host and settings.

## Scripts and approved translations

Pasted scripts, text timing and two-point synchronization run in this browser. The delivery ZIP includes the available subtitle tracks and QA and revision reports, which can contain original and edited text. Share it only with trusted recipients. Media and the editable project JSON are excluded.

Learning aligned pairs and saving accepted translations require an explicit action. Translation memory keeps up to 2,000 source and target pairs in this browser's local storage across projects. This data can be visible to others using the same browser profile. Open Translate and choose Clear memory to remove all pairs. Exact matches can be reviewed and used without a model. The memory database is separate from project saves.

## Optional translation and revision requests

New translations can cover missing lines, selected lines or all eligible source lines, in batches of at most 24 translation items. The preview lists every batch. Each includes the source text, language and style settings, opaque IDs and any matching project terms for the main language. The original timing, old translations and media are excluded. Requests are never automatically retried. Stopping prevents later batches but the host may charge for a request already sent. The final Energy charge can differ from the estimate. The Anna AI panel can block model requests for the session.

**Selected revisions.** Review the actual text payload and Energy estimate before sending. The model receives language and task settings, opaque cue IDs, selected source and translated text, length limits, relevant glossary entries and protected terms. Custom rewrites include the style preference you enter. Adjacent context is off by default. When you enable it, up to two nearby lines on each side may also be included. CueCheck does not attach file metadata, media or project files. Text and style preferences can themselves contain personal information.

**Subtitle breaks.** Local suggestions run on your device. If you request an Anna suggestion and confirm the preview, the selected source words, their relative times, temporary word and cue IDs, language settings and readability limits are sent. The break tool does not send translations, speaker fields, the recording or absolute project timecodes. Proposed boundaries must pass local validation before you can apply them.

Cancelling the preview sends no model request. A confirmed request uses Anna's service and may consume Energy. CueCheck does not automatically retry. Stopping discards a pending result in the editor. A request already transmitted may still be processed or billed. You decide whether to apply a suggestion.

## Contact

[Report an issue](https://github.com/zwhy149/cuecheck/issues). Please omit private text, media and account information from public reports.
