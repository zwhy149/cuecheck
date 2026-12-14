import type { SubtitleFormat } from './types.js';

const SRT_TIME_RE = /^(-)?(\d{2,}):([0-5]\d):([0-5]\d),(\d{3})$/;
const VTT_TIME_FULL_RE = /^(-)?(\d{2,}):([0-5]\d):([0-5]\d)\.(\d{3})$/;
const VTT_TIME_SHORT_RE = /^(-)?([0-5]\d):([0-5]\d)\.(\d{3})$/;
const FLEX_TIME_RE = /^(-)?(?:(\d{1,3}):)?([0-5]\d):([0-5]\d)[.,](\d{3})$/;

export function parseTimestampStrict(raw: string, format: SubtitleFormat): number | null {
  const s = raw.trim();
  if (format === 'srt') {
    const m = SRT_TIME_RE.exec(s);
    if (!m) return null;
    const sign = m[1] ? -1 : 1;
    const ms = ((Number(m[2]) * 60 + Number(m[3])) * 60 + Number(m[4])) * 1000 + Number(m[5]);
    return sign * ms;
  }
  const full = VTT_TIME_FULL_RE.exec(s);
  if (full) {
    const sign = full[1] ? -1 : 1;
    const ms = ((Number(full[2]) * 60 + Number(full[3])) * 60 + Number(full[4])) * 1000 + Number(full[5]);
    return sign * ms;
  }
  const short = VTT_TIME_SHORT_RE.exec(s);
  if (short) {
    const sign = short[1] ? -1 : 1;
    const ms = (Number(short[2]) * 60 + Number(short[3])) * 1000 + Number(short[4]);
    return sign * ms;
  }
  return null;
}

/**
 * User inline timecode editor parser: accepts both comma and dot decimal separators
 * as well as optional hours, while strictly validating MM/SS ranges (00-59) and 3-digit ms.
 */
export function parseFlexibleTimestamp(raw: string): number | null {
  const s = raw.trim();
  const m = FLEX_TIME_RE.exec(s);
  if (!m) return null;
  const sign = m[1] ? -1 : 1;
  const h = Number(m[2] || 0);
  const min = Number(m[3]);
  const sec = Number(m[4]);
  const rem = Number(m[5]);
  return sign * (((h * 60 + min) * 60 + sec) * 1000 + rem);
}

export function formatTimestamp(ms: number, format: SubtitleFormat): string {
  const neg = ms < 0;
  const abs = Math.round(Math.abs(ms));
  const hours = Math.floor(abs / 3600000);
  const minutes = Math.floor((abs % 3600000) / 60000);
  const seconds = Math.floor((abs % 60000) / 1000);
  const millis = abs % 1000;
  const sep = format === 'srt' ? ',' : '.';
  const body =
    `${String(hours).padStart(2, '0')}:` +
    `${String(minutes).padStart(2, '0')}:` +
    `${String(seconds).padStart(2, '0')}${sep}` +
    `${String(millis).padStart(3, '0')}`;
  return neg ? `-${body}` : body;
}

export function formatDurationSeconds(startMs: number, endMs: number): string {
  const dur = endMs - startMs;
  if (!Number.isFinite(dur) || dur <= 0) return '0.00s';
  return `${(dur / 1000).toFixed(2)}s`;
}

/**
 * Half-open interval [start, end) overlap in milliseconds.
 * Adjacent intervals [0,1000) and [1000,2000) yield 0.
 */
export function intervalOverlapMs(startA: number, endA: number, startB: number, endB: number): number {
  if (!Number.isFinite(startA) || !Number.isFinite(endA) || !Number.isFinite(startB) || !Number.isFinite(endB)) {
    return 0;
  }
  if (endA <= startA || endB <= startB) return 0;
  return Math.max(0, Math.min(endA, endB) - Math.max(startA, startB));
}

export function isValidCueInterval(cue: { startMs: number; endMs: number; timecodeInvalid?: boolean }): boolean {
  return (
    !cue.timecodeInvalid &&
    Number.isFinite(cue.startMs) &&
    Number.isFinite(cue.endMs) &&
    cue.startMs >= 0 &&
    cue.endMs > cue.startMs
  );
}
