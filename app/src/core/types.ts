export type TrackId = 'source' | 'target';
export type SubtitleFormat = 'srt' | 'vtt';
export type UiLanguage = 'en' | 'zh-CN';
export type IssueSeverity = 'error' | 'warning' | 'info';

export type IssueType =
  | 'malformed_timecode'
  | 'negative_time'
  | 'non_positive_duration'
  | 'same_track_overlap'
  | 'unpaired_source'
  | 'unpaired_target'
  | 'blank_text'
  | 'line_too_long'
  | 'cps_too_fast'
  | 'glossary_mismatch'
  | 'number_unit_mismatch';

export interface CueRecord {
  id: string;
  track: TrackId;
  externalId: string;
  startMs: number;
  endMs: number;
  rawTimecode?: string;
  timecodeInvalid?: boolean;
  timecodeError?: string;
  originalText: string;
  text: string;
  originalStartMs: number;
  originalEndMs: number;
  locked: boolean;
  version: number;
}

export interface UnsupportedMetadataItem {
  kind: 'NOTE' | 'STYLE' | 'REGION' | 'cue_settings' | 'markup_tag' | 'unknown_header';
  line: number;
  snippet: string;
}

export interface ParseErrorItem {
  line: number;
  reason: string;
  raw: string;
}

export interface ParsedTrackFile {
  format: SubtitleFormat;
  fileName: string;
  rawText: string;
  hasBom: boolean;
  lineEnding: 'CRLF' | 'LF';
  cues: CueRecord[];
  parseErrors: ParseErrorItem[];
  unsupportedMetadata: UnsupportedMetadataItem[];
  lossyConverted: boolean;
}

export interface AlignmentCandidate {
  sourceId: string;
  targetId: string;
  overlapMs: number;
  score: number;
  startDeltaMs: number;
}

export interface AlignmentLink {
  sourceId: string;
  targetId: string;
  mode: 'auto' | 'manual';
  score: number;
  overlapMs: number;
}

export interface ManualOverrideState {
  /** Manually confirmed links: key = `${sourceId}::${targetId}` */
  manualLinks: Array<{ sourceId: string; targetId: string }>;
  /** Manually excluded pairs (unbind intent): key = `${sourceId}::${targetId}` */
  excludedPairs: Array<{ sourceId: string; targetId: string }>;
}

export interface AlignmentResult {
  links: AlignmentLink[];
  candidatesBySource: Record<string, AlignmentCandidate[]>;
  candidatesByTarget: Record<string, AlignmentCandidate[]>;
  ambiguousSourceIds: string[];
  ambiguousTargetIds: string[];
  unpairedSourceIds: string[];
  unpairedTargetIds: string[];
}

export interface GlossaryEntry {
  id: string;
  sourceTerm: string;
  targetTerm: string;
  aliases: string[];
  caseSensitive: boolean;
  protected?: boolean;
}

export interface QaThresholds {
  sourceMaxCharsPerLine: number;
  targetMaxCharsPerLine: number;
  sourceMaxCps: number;
  targetMaxCps: number;
  matchOverlapThreshold: number;
  minShortSliceWarningMs: number;
}

export interface IgnoredIssueRule {
  signature: string;
  reason: string;
  scope: 'cue' | 'pair';
  createdAt: string;
}

export interface QaIssue {
  id: string;
  signature: string;
  track: TrackId | 'pair';
  cueId: string;
  relatedCueId?: string;
  cueNumber: number;
  startMs: number;
  endMs: number;
  severity: IssueSeverity;
  type: IssueType;
  message: string;
  measured: string;
  threshold: string;
  suggestion: string;
  ignored: boolean;
  ignoreReason?: string;
  overlapMs?: number;
}

export interface BilingualSlice {
  startMs: number;
  endMs: number;
  sourceIds: string[];
  targetIds: string[];
  sourceText: string;
  targetText: string;
  combinedText: string;
  isShortWarning: boolean;
}

export interface ExportResult {
  ok: boolean;
  blockedReason?: string;
  content: string;
  cueCount: number;
  rawSliceCount?: number;
  mergedSliceCount?: number;
  shortSliceCount?: number;
  slices?: BilingualSlice[];
}

export interface BatchShiftPreview {
  affectedIds: string[];
  lockedIds: string[];
  negativeIds: string[];
  nonPositiveIds: string[];
  newOverlapsCount: number;
  canApplyAll: boolean;
  canApplyUnlockedOnly: boolean;
  blockReason?: string;
}

export interface ProjectSnapshot {
  schemaVersion: 1;
  projectId: string;
  projectName: string;
  savedAt: string;
  sourceLanguage: string;
  targetLanguage: string;
  sourceFileName: string;
  targetFileName: string;
  sourceFormat: SubtitleFormat;
  targetFormat: SubtitleFormat;
  sourceRawOriginal: string;
  targetRawOriginal: string;
  sourceCues: CueRecord[];
  targetCues: CueRecord[];
  overrides: ManualOverrideState;
  thresholds: QaThresholds;
  glossary: GlossaryEntry[];
  ignoredIssues: IgnoredIssueRule[];
  isSampleProject: boolean;
}

export type AiAssistMode = 'shorten' | 'polish' | 'consistency';

export interface AiItemPayload {
  id: string;
  source: string;
  translation: string;
  maxChars: number;
  protectedTerms: string[];
  contextBefore?: { source?: string; translation?: string };
  contextAfter?: { source?: string; translation?: string };
}

export interface AiRequestEnvelope {
  mode: AiAssistMode;
  sourceLanguage: string;
  targetLanguage: string;
  uiLanguage: UiLanguage;
  glossary: Array<{ source: string; target: string; aliases: string[] }>;
  items: AiItemPayload[];
}

export interface AiProposalItem {
  id: string;
  cueId: string;
  originalTranslation: string;
  candidate: string;
  needsReview: boolean;
  reason: string;
  rejectedReasons: string[];
  valid: boolean;
  status: 'pending' | 'accepted' | 'rejected';
}

export interface AiRequestGuardContext {
  requestId: string;
  projectVersion: number;
  mode: AiAssistMode;
  targetLanguage: string;
  uiLanguage: UiLanguage;
  glossaryVersion: number;
  itemsByOpaqueId: Record<
    string,
    {
      cueId: string;
      cueVersion: number;
      sourceText: string;
      translationText: string;
      maxChars: number;
      protectedTerms: string[];
    }
  >;
}
