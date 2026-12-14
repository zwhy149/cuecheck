import type {
  CueRecord,
  ParseErrorItem,
  ParsedTrackFile,
  SubtitleFormat,
  TrackId,
  UnsupportedMetadataItem,
} from './types.js';
import { parseTimestampStrict } from './timecode.js';

let internalIdCounter = 0;

export function nextCueId(track: TrackId): string {
  internalIdCounter += 1;
  return `${track === 'source' ? 's' : 't'}_${Date.now().toString(36)}_${internalIdCounter}`;
}

export function detectFormat(fileName: string, text: string): SubtitleFormat {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.vtt')) return 'vtt';
  if (lower.endsWith('.srt')) return 'srt';
  const stripped = text.replace(/^\uFEFF/, '').trimStart();
  if (/^WEBVTT(?:\s|$)/.test(stripped)) return 'vtt';
  return 'srt';
}

const VTT_MARKUP_RE = /<\/?(?:v(?:\.[^>\s]+)?(?:\s+[^>]*)?|c(?:\.[^>\s]+)*|i|b|u|ruby|rt|lang(?:\s+[^>]*)?)>/gi;
const SRT_MARKUP_RE = /<\/?(?:i|b|u|font(?:\s+[^>]*)?)\s*>|\{\\[^}]+\}/gi;

export function parseSubtitleBytes(
  bytes: Uint8Array,
  fileName: string,
  track: TrackId,
  forcedFormat?: SubtitleFormat,
): ParsedTrackFile {
  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('Invalid UTF-8 encoding: file cannot be decoded as valid UTF-8 and was not loaded.');
  }
  return parseSubtitleText(decoded, fileName, track, forcedFormat);
}

export function parseSubtitleText(
  rawInput: string,
  fileName: string,
  track: TrackId,
  forcedFormat?: SubtitleFormat,
): ParsedTrackFile {
  const hasBom = rawInput.startsWith('\uFEFF');
  const lineEnding: 'CRLF' | 'LF' = rawInput.includes('\r\n') ? 'CRLF' : 'LF';
  const withoutBom = hasBom ? rawInput.slice(1) : rawInput;
  const normalized = withoutBom.replace(/\r\n?/g, '\n');
  const format = forcedFormat ?? detectFormat(fileName, normalized);

  const lines = normalized.split('\n');
  const cues: CueRecord[] = [];
  const parseErrors: ParseErrorItem[] = [];
  const unsupportedMetadata: UnsupportedMetadataItem[] = [];

  // Split into blocks while keeping 1-indexed start line numbers
  interface Block {
    startLine: number;
    lines: string[];
  }
  const blocks: Block[] = [];
  let currentLines: string[] = [];
  let currentStart = 1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === '') {
      if (currentLines.length > 0) {
        blocks.push({ startLine: currentStart, lines: currentLines });
        currentLines = [];
      }
    } else {
      if (currentLines.length === 0) currentStart = i + 1;
      currentLines.push(line);
    }
  }
  if (currentLines.length > 0) {
    blocks.push({ startLine: currentStart, lines: currentLines });
  }

  let startBlockIndex = 0;

  if (format === 'vtt') {
    if (blocks.length === 0) {
      parseErrors.push({ line: 1, reason: 'Empty WebVTT file (missing WEBVTT header).', raw: '' });
    } else {
      const headerBlock = blocks[0]!;
      const firstLine = headerBlock.lines[0] ?? '';
      if (/^WEBVTT(?:[ \t].*)?$/.test(firstLine)) {
        startBlockIndex = 1;
        if (headerBlock.lines.length > 1) {
          unsupportedMetadata.push({
            kind: 'unknown_header',
            line: headerBlock.startLine + 1,
            snippet: headerBlock.lines.slice(1).join(' | ').slice(0, 120),
          });
        }
      } else {
        parseErrors.push({
          line: headerBlock.startLine,
          reason: 'Missing required WEBVTT file header on line 1.',
          raw: firstLine,
        });
      }
    }
  }

  for (let b = startBlockIndex; b < blocks.length; b++) {
    const block = blocks[b]!;
    const head = block.lines[0]?.trim() ?? '';

    if (format === 'vtt') {
      if (/^NOTE(?:\s|$)/.test(head)) {
        unsupportedMetadata.push({
          kind: 'NOTE',
          line: block.startLine,
          snippet: block.lines.join(' ').slice(0, 120),
        });
        continue;
      }
      if (/^STYLE(?:\s|$)/.test(head)) {
        unsupportedMetadata.push({
          kind: 'STYLE',
          line: block.startLine,
          snippet: block.lines.join(' ').slice(0, 120),
        });
        continue;
      }
      if (/^REGION(?:\s|$)/.test(head)) {
        unsupportedMetadata.push({
          kind: 'REGION',
          line: block.startLine,
          snippet: block.lines.join(' ').slice(0, 120),
        });
        continue;
      }
    }

    // Locate timing line
    let externalId = '';
    let timingLineIdx = -1;
    if (block.lines[0]?.includes('-->')) {
      timingLineIdx = 0;
    } else if (block.lines.length >= 2 && block.lines[1]?.includes('-->')) {
      externalId = block.lines[0]!.trim();
      timingLineIdx = 1;
    }

    if (timingLineIdx === -1) {
      parseErrors.push({
        line: block.startLine,
        reason: 'Missing "-->" timing line in subtitle block.',
        raw: block.lines[0] ?? '',
      });
      continue;
    }

    const timingRaw = block.lines[timingLineIdx]!.trim();
    const timingLineNumber = block.startLine + timingLineIdx;
    const arrowParts = timingRaw.split(/[ \t]+-->[ \t]+/);

    let startMs = Number.NaN;
    let endMs = Number.NaN;
    let timecodeInvalid = false;
    let timecodeError: string | undefined;

    if (arrowParts.length !== 2) {
      timecodeInvalid = true;
      timecodeError = `Malformed timing separator on line ${timingLineNumber}`;
      parseErrors.push({ line: timingLineNumber, reason: timecodeError, raw: timingRaw });
    } else {
      const startToken = arrowParts[0]!.trim();
      const endWithSettings = arrowParts[1]!.trim();
      const endParts = endWithSettings.split(/[ \t]+/);
      const endToken = endParts[0] ?? '';
      const cueSettings = endParts.slice(1).join(' ').trim();

      if (cueSettings) {
        unsupportedMetadata.push({
          kind: 'cue_settings',
          line: timingLineNumber,
          snippet: cueSettings.slice(0, 120),
        });
      }

      const parsedStart = parseTimestampStrict(startToken, format);
      const parsedEnd = parseTimestampStrict(endToken, format);
      if (parsedStart === null || parsedEnd === null) {
        timecodeInvalid = true;
        timecodeError =
          format === 'srt'
            ? `Malformed SRT timestamp on line ${timingLineNumber} (expected HH:MM:SS,mmm)`
            : `Malformed WebVTT timestamp on line ${timingLineNumber} (expected [HH:]MM:SS.mmm)`;
        parseErrors.push({ line: timingLineNumber, reason: timecodeError, raw: timingRaw });
      } else {
        startMs = parsedStart;
        endMs = parsedEnd;
      }
    }

    const textLines = block.lines.slice(timingLineIdx + 1);
    const cueText = textLines.join('\n');

    // Flag VTT/SRT styling markup tags while keeping original cueText intact
    const tagRe = format === 'vtt' ? VTT_MARKUP_RE : SRT_MARKUP_RE;
    tagRe.lastIndex = 0;
    const tagMatch = tagRe.exec(cueText);
    if (tagMatch && format === 'vtt') {
      unsupportedMetadata.push({
        kind: 'markup_tag',
        line: timingLineNumber + 1,
        snippet: tagMatch[0].slice(0, 80),
      });
    } else if (tagMatch && format === 'srt' && /\{\\[^}]+\}/.test(tagMatch[0])) {
      unsupportedMetadata.push({
        kind: 'markup_tag',
        line: timingLineNumber + 1,
        snippet: tagMatch[0].slice(0, 80),
      });
    }

    const cue: CueRecord = {
      id: nextCueId(track),
      track,
      externalId: externalId || String(cues.length + 1),
      startMs: Number.isFinite(startMs) ? startMs : 0,
      endMs: Number.isFinite(endMs) ? endMs : 0,
      rawTimecode: timingRaw,
      timecodeInvalid: timecodeInvalid || undefined,
      timecodeError,
      originalStartMs: Number.isFinite(startMs) ? startMs : 0,
      originalEndMs: Number.isFinite(endMs) ? endMs : 0,
      originalText: cueText,
      text: cueText,
      locked: false,
      version: 1,
    };
    cues.push(cue);
  }

  return {
    format,
    fileName,
    rawText: rawInput,
    hasBom,
    lineEnding,
    cues,
    parseErrors,
    unsupportedMetadata,
    lossyConverted: false,
  };
}

/**
 * Creates an explicit, user-confirmed lossy plain-text copy stripping VTT/ASS styling tags
 * and unsupported metadata blocks, WITHOUT mutating the original ParsedTrackFile.
 */
export function convertToLossyPlainText(parsed: ParsedTrackFile): ParsedTrackFile {
  const stripTags = (text: string): string =>
    text
      .replace(VTT_MARKUP_RE, '')
      .replace(/\{\\[^}]+\}/g, '')
      .replace(/[ \t]+\n/g, '\n')
      .trimEnd();

  const clonedCues: CueRecord[] = parsed.cues.map((c) => {
    const cleaned = stripTags(c.text);
    return {
      ...c,
      text: cleaned,
      originalText: cleaned,
      version: c.version + 1,
    };
  });

  return {
    ...parsed,
    cues: clonedCues,
    unsupportedMetadata: [],
    lossyConverted: true,
  };
}
