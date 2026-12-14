import type { CueRecord, ProjectSnapshot } from './types.js';
import { DEFAULT_THRESHOLDS } from './qa.js';

function sanitizeCue(c: CueRecord): CueRecord {
  return {
    id: String(c.id),
    track: c.track === 'target' ? 'target' : 'source',
    externalId: String(c.externalId ?? ''),
    startMs: Number(c.startMs),
    endMs: Number(c.endMs),
    rawTimecode: c.rawTimecode ? String(c.rawTimecode) : undefined,
    timecodeInvalid: c.timecodeInvalid ? true : undefined,
    timecodeError: c.timecodeError ? String(c.timecodeError) : undefined,
    originalStartMs: Number(c.originalStartMs ?? c.startMs),
    originalEndMs: Number(c.originalEndMs ?? c.endMs),
    originalText: String(c.originalText ?? c.text ?? ''),
    text: String(c.text ?? ''),
    locked: Boolean(c.locked),
    version: Math.max(1, Number(c.version || 1)),
  };
}

/**
 * Serializes a local CueCheck project snapshot.
 * Explicitly whitelists fields so video paths, blob URLs, tokens, or unrelated user data are NEVER written.
 */
export function serializeProjectJson(snapshot: ProjectSnapshot): string {
  const clean: ProjectSnapshot = {
    schemaVersion: 1,
    projectId: String(snapshot.projectId),
    projectName: String(snapshot.projectName || 'Untitled CueCheck Project'),
    savedAt: snapshot.savedAt || new Date().toISOString(),
    sourceLanguage: String(snapshot.sourceLanguage || 'en'),
    targetLanguage: String(snapshot.targetLanguage || 'zh-CN'),
    sourceFileName: String(snapshot.sourceFileName || ''),
    targetFileName: String(snapshot.targetFileName || ''),
    sourceFormat: snapshot.sourceFormat === 'vtt' ? 'vtt' : 'srt',
    targetFormat: snapshot.targetFormat === 'srt' ? 'srt' : 'vtt',
    sourceRawOriginal: String(snapshot.sourceRawOriginal || ''),
    targetRawOriginal: String(snapshot.targetRawOriginal || ''),
    sourceCues: snapshot.sourceCues.map(sanitizeCue),
    targetCues: snapshot.targetCues.map(sanitizeCue),
    overrides: {
      manualLinks: (snapshot.overrides?.manualLinks ?? []).map((l) => ({
        sourceId: String(l.sourceId),
        targetId: String(l.targetId),
      })),
      excludedPairs: (snapshot.overrides?.excludedPairs ?? []).map((p) => ({
        sourceId: String(p.sourceId),
        targetId: String(p.targetId),
      })),
    },
    thresholds: {
      sourceMaxCharsPerLine: Number(snapshot.thresholds?.sourceMaxCharsPerLine ?? DEFAULT_THRESHOLDS.sourceMaxCharsPerLine),
      targetMaxCharsPerLine: Number(snapshot.thresholds?.targetMaxCharsPerLine ?? DEFAULT_THRESHOLDS.targetMaxCharsPerLine),
      sourceMaxCps: Number(snapshot.thresholds?.sourceMaxCps ?? DEFAULT_THRESHOLDS.sourceMaxCps),
      targetMaxCps: Number(snapshot.thresholds?.targetMaxCps ?? DEFAULT_THRESHOLDS.targetMaxCps),
      matchOverlapThreshold: Number(snapshot.thresholds?.matchOverlapThreshold ?? DEFAULT_THRESHOLDS.matchOverlapThreshold),
      minShortSliceWarningMs: Number(snapshot.thresholds?.minShortSliceWarningMs ?? DEFAULT_THRESHOLDS.minShortSliceWarningMs),
    },
    glossary: (snapshot.glossary ?? []).map((g) => ({
      id: String(g.id),
      sourceTerm: String(g.sourceTerm),
      targetTerm: String(g.targetTerm),
      aliases: Array.isArray(g.aliases) ? g.aliases.map(String) : [],
      caseSensitive: Boolean(g.caseSensitive),
      protected: Boolean(g.protected),
    })),
    ignoredIssues: (snapshot.ignoredIssues ?? []).map((ig) => ({
      signature: String(ig.signature),
      reason: String(ig.reason || ''),
      scope: ig.scope === 'pair' ? 'pair' : 'cue',
      createdAt: String(ig.createdAt || ''),
    })),
    isSampleProject: Boolean(snapshot.isSampleProject),
  };

  return JSON.stringify(clean, null, 2);
}

export function parseProjectJson(rawJson: string): ProjectSnapshot {
  let data: unknown;
  try {
    data = JSON.parse(rawJson);
  } catch {
    throw new Error('Invalid project file: JSON syntax error.');
  }
  if (!data || typeof data !== 'object') {
    throw new Error('Invalid project file: root must be a JSON object.');
  }
  const obj = data as Record<string, unknown>;
  if (obj.schemaVersion !== 1) {
    throw new Error(`Unsupported project schemaVersion: ${String(obj.schemaVersion)}. Expected 1.`);
  }
  if (!Array.isArray(obj.sourceCues) || !Array.isArray(obj.targetCues)) {
    throw new Error('Invalid project file: sourceCues and targetCues arrays are required.');
  }
  const parsed = obj as unknown as ProjectSnapshot;
  // Re-run through whitelist sanitizer for guaranteed clean shape
  return JSON.parse(serializeProjectJson(parsed)) as ProjectSnapshot;
}
