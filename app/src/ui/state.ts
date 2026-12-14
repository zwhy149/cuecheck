import {
  DEFAULT_THRESHOLDS,
  alignTracks,
  applyBatchShift,
  buildAiRequestPayload,
  createHistoryManager,
  estimateAiEnergy,
  mergeCues,
  nextCueId,
  parseProjectJson,
  parseSubtitleBytes,
  parseSubtitleText,
  previewBatchShift,
  revertCueToOriginal,
  runQaChecks,
  serializeProjectJson,
  splitCueAt,
  validateAiResponse,
  convertToLossyPlainText,
  type AiAssistMode,
  type AiProposalItem,
  type AiRequestEnvelope,
  type AiRequestGuardContext,
  type AlignmentResult,
  type BatchShiftPreview,
  type CueRecord,
  type EnergyEstimate,
  type GlossaryEntry,
  type HistoryManager,
  type IgnoredIssueRule,
  type ManualOverrideState,
  type ParseErrorItem,
  type ParsedTrackFile,
  type ProjectSnapshot,
  type QaIssue,
  type QaThresholds,
  type SubtitleFormat,
  type TrackId,
  type UiLanguage,
  type UnsupportedMetadataItem,
} from '../core/index.js';
import {
  SAMPLE_SOURCE_EN_SRT,
  SAMPLE_SOURCE_FILENAME,
  SAMPLE_TARGET_FILENAME,
  SAMPLE_TARGET_ZH_VTT,
  SAMPLE_THRESHOLDS,
} from '../core/sample-data.js';
import { AnnaHostBridge } from '../host/anna-bridge.js';
import { LocalVideoController } from '../host/video-player.js';

export interface EditableDataModel {
  projectId: string;
  projectName: string;
  isSampleProject: boolean;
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
  sourceParseErrors: ParseErrorItem[];
  targetParseErrors: ParseErrorItem[];
  sourceUnsupportedMeta: UnsupportedMetadataItem[];
  targetUnsupportedMeta: UnsupportedMetadataItem[];
  sourceLossyConverted: boolean;
  targetLossyConverted: boolean;
  overrides: ManualOverrideState;
  thresholds: QaThresholds;
  glossary: GlossaryEntry[];
  ignoredIssues: IgnoredIssueRule[];
  projectVersion: number;
  glossaryVersion: number;
}

export interface BilingualRow {
  rowKey: string;
  sortMs: number;
  sourceCue: CueRecord | null;
  targetCue: CueRecord | null;
  sourceIndex: number | null;
  targetIndex: number | null;
  linkMode: 'auto' | 'manual' | 'unpaired_source' | 'unpaired_target' | 'ambiguous';
  linkScore: number | null;
  overlapMs: number;
  candidateCount: number;
}

export type SideTab = 'issues' | 'rules' | 'ai';
export type ModalKind =
  | null
  | 'export'
  | 'batch_shift'
  | 'ai_preview'
  | 'ai_high_cost'
  | 'metadata_warning'
  | 'bind_dialog';

export interface ToastNotice {
  id: number;
  kind: 'info' | 'success' | 'warning' | 'error';
  text: string;
}

export interface AppUiState {
  uiLanguage: UiLanguage;
  theme: 'light' | 'dark';
  sideTab: SideTab;
  mobileDrawerOpen: boolean;
  videoOpen: boolean;
  dirty: boolean;
  lastSavedAt: string | null;
  storageModeLabel: 'session' | 'local' | 'anna+local';
  activeCueId: string | null;
  activeTrack: TrackId;
  activeIssueId: string | null;
  selectedTargetCueIds: Set<string>;
  searchQuery: string;
  searchMatchIndex: number;
  issueSeverityFilter: 'all' | 'error' | 'warning';
  issueTrackFilter: 'all' | TrackId | 'pair';
  issueTypeFilter: string;
  showIgnoredIssues: boolean;
  bilingualExportOrder: 'source-top' | 'target-top';
  pageIndex: number;
  pageSize: number;
  modal: ModalKind;
  bindSourceCueId: string | null;
  batchShiftTrack: TrackId;
  batchShiftDeltaMs: number;
  batchShiftScope: 'all' | 'selected';
  batchShiftUnlockedOnly: boolean;
  metadataTrackTarget: TrackId;
  aiMode: AiAssistMode;
  aiIncludeContext: boolean;
  aiPreviewEnvelope: AiRequestEnvelope | null;
  aiPreviewGuard: AiRequestGuardContext | null;
  aiPreviewEstimate: EnergyEstimate | null;
  aiRunning: boolean;
  aiRunningSinceMs: number | null;
  aiAbortController: AbortController | null;
  aiProposals: AiProposalItem[];
  aiStatusMessage: string;
  aiLastError: string;
  toast: ToastNotice | null;
}

function makeEmptyModel(): EditableDataModel {
  return {
    projectId: `proj_${Date.now().toString(36)}`,
    projectName: 'Untitled Project',
    isSampleProject: false,
    sourceLanguage: 'en',
    targetLanguage: 'zh-CN',
    sourceFileName: '',
    targetFileName: '',
    sourceFormat: 'srt',
    targetFormat: 'vtt',
    sourceRawOriginal: '',
    targetRawOriginal: '',
    sourceCues: [],
    targetCues: [],
    sourceParseErrors: [],
    targetParseErrors: [],
    sourceUnsupportedMeta: [],
    targetUnsupportedMeta: [],
    sourceLossyConverted: false,
    targetLossyConverted: false,
    overrides: { manualLinks: [], excludedPairs: [] },
    thresholds: { ...DEFAULT_THRESHOLDS },
    glossary: [],
    ignoredIssues: [],
    projectVersion: 1,
    glossaryVersion: 1,
  };
}

export class CueCheckStore {
  public data: EditableDataModel;
  public ui: AppUiState;
  public history: HistoryManager<EditableDataModel>;
  public alignment: AlignmentResult;
  public issues: QaIssue[];
  public rows: BilingualRow[];
  public bridge: AnnaHostBridge;
  public video: LocalVideoController;
  private listeners = new Set<() => void>();
  private toastSeq = 0;

  constructor() {
    this.bridge = new AnnaHostBridge();
    this.video = new LocalVideoController();
    this.data = makeEmptyModel();
    this.history = createHistoryManager(this.data, 100);
    this.ui = {
      uiLanguage: 'en',
      theme: 'light',
      sideTab: 'issues',
      mobileDrawerOpen: false,
      videoOpen: false,
      dirty: false,
      lastSavedAt: null,
      storageModeLabel: 'session',
      activeCueId: null,
      activeTrack: 'source',
      activeIssueId: null,
      selectedTargetCueIds: new Set<string>(),
      searchQuery: '',
      searchMatchIndex: 0,
      issueSeverityFilter: 'all',
      issueTrackFilter: 'all',
      issueTypeFilter: 'all',
      showIgnoredIssues: false,
      bilingualExportOrder: 'source-top',
      pageIndex: 0,
      pageSize: 120,
      modal: null,
      bindSourceCueId: null,
      batchShiftTrack: 'source',
      batchShiftDeltaMs: 0,
      batchShiftScope: 'all',
      batchShiftUnlockedOnly: false,
      metadataTrackTarget: 'target',
      aiMode: 'shorten',
      aiIncludeContext: false,
      aiPreviewEnvelope: null,
      aiPreviewGuard: null,
      aiPreviewEstimate: null,
      aiRunning: false,
      aiRunningSinceMs: null,
      aiAbortController: null,
      aiProposals: [],
      aiStatusMessage: '',
      aiLastError: '',
      toast: null,
    };
    this.alignment = alignTracks([], [], this.data.overrides, this.data.thresholds.matchOverlapThreshold);
    this.issues = [];
    this.rows = [];
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  notify(kind: ToastNotice['kind'], text: string): void {
    this.toastSeq += 1;
    this.ui.toast = { id: this.toastSeq, kind, text };
    this.emit();
  }

  clearToast(): void {
    this.ui.toast = null;
    this.emit();
  }

  private invalidatePendingAi(): void {
    if (this.ui.aiProposals.length > 0 || this.ui.aiPreviewEnvelope) {
      this.ui.aiProposals = [];
      this.ui.aiPreviewEnvelope = null;
      this.ui.aiPreviewGuard = null;
      this.ui.aiPreviewEstimate = null;
    }
  }

  private recompute(): void {
    this.alignment = alignTracks(
      this.data.sourceCues,
      this.data.targetCues,
      this.data.overrides,
      this.data.thresholds.matchOverlapThreshold,
    );
    this.issues = runQaChecks({
      sourceCues: this.data.sourceCues,
      targetCues: this.data.targetCues,
      alignment: this.alignment,
      thresholds: this.data.thresholds,
      glossary: this.data.glossary,
      ignoredIssues: this.data.ignoredIssues,
    });
    this.rows = this.buildBilingualRows();
    // Prune non-existent target selections
    const validTargetIds = new Set(this.data.targetCues.map((c) => c.id));
    for (const id of [...this.ui.selectedTargetCueIds]) {
      if (!validTargetIds.has(id)) this.ui.selectedTargetCueIds.delete(id);
    }
    const maxPage = Math.max(0, Math.ceil(this.rows.length / this.ui.pageSize) - 1);
    if (this.ui.pageIndex > maxPage) this.ui.pageIndex = maxPage;
  }

  private buildBilingualRows(): BilingualRow[] {
    const srcIdx = new Map(this.data.sourceCues.map((c, i) => [c.id, i + 1]));
    const tgtIdx = new Map(this.data.targetCues.map((c, i) => [c.id, i + 1]));
    const tgtById = new Map(this.data.targetCues.map((c) => [c.id, c]));
    const linksBySrc = new Map<string, typeof this.alignment.links>();
    const linkedTargetIds = new Set<string>();

    for (const l of this.alignment.links) {
      const arr = linksBySrc.get(l.sourceId) ?? [];
      arr.push(l);
      linksBySrc.set(l.sourceId, arr);
      linkedTargetIds.add(l.targetId);
    }

    const ambiguousSrcSet = new Set(this.alignment.ambiguousSourceIds);
    const out: BilingualRow[] = [];

    for (const s of this.data.sourceCues) {
      const links = linksBySrc.get(s.id) ?? [];
      const cands = this.alignment.candidatesBySource[s.id] ?? [];
      if (links.length === 0) {
        out.push({
          rowKey: `s:${s.id}`,
          sortMs: Number.isFinite(s.startMs) ? s.startMs : Number.MAX_SAFE_INTEGER,
          sourceCue: s,
          targetCue: null,
          sourceIndex: srcIdx.get(s.id) ?? null,
          targetIndex: null,
          linkMode: ambiguousSrcSet.has(s.id) ? 'ambiguous' : 'unpaired_source',
          linkScore: cands[0]?.score ?? null,
          overlapMs: cands[0]?.overlapMs ?? 0,
          candidateCount: cands.length,
        });
      } else {
        for (const l of links) {
          const t = tgtById.get(l.targetId) ?? null;
          out.push({
            rowKey: `p:${s.id}:${l.targetId}`,
            sortMs: Number.isFinite(s.startMs) ? s.startMs : Number.MAX_SAFE_INTEGER,
            sourceCue: s,
            targetCue: t,
            sourceIndex: srcIdx.get(s.id) ?? null,
            targetIndex: t ? tgtIdx.get(t.id) ?? null : null,
            linkMode: l.mode,
            linkScore: l.score,
            overlapMs: l.overlapMs,
            candidateCount: cands.length,
          });
        }
      }
    }

    for (const t of this.data.targetCues) {
      if (linkedTargetIds.has(t.id)) continue;
      const cands = this.alignment.candidatesByTarget[t.id] ?? [];
      out.push({
        rowKey: `t:${t.id}`,
        sortMs: Number.isFinite(t.startMs) ? t.startMs : Number.MAX_SAFE_INTEGER,
        sourceCue: null,
        targetCue: t,
        sourceIndex: null,
        targetIndex: tgtIdx.get(t.id) ?? null,
        linkMode: 'unpaired_target',
        linkScore: cands[0]?.score ?? null,
        overlapMs: cands[0]?.overlapMs ?? 0,
        candidateCount: cands.length,
      });
    }

    out.sort(
      (a, b) =>
        a.sortMs - b.sortMs ||
        (a.sourceIndex ?? 999999) - (b.sourceIndex ?? 999999) ||
        (a.targetIndex ?? 999999) - (b.targetIndex ?? 999999),
    );
    return out;
  }

  private commit(
    mutator: (draft: EditableDataModel) => void,
    label: string,
    markDirty = true,
    preserveAiBatch = false,
  ): void {
    const next = structuredClone(this.data);
    mutator(next);
    next.projectVersion += 1;
    this.data = next;
    this.history.push(this.data, label);
    if (markDirty) this.ui.dirty = true;
    if (!preserveAiBatch) {
      this.invalidatePendingAi();
    }
    this.recompute();
    this.emit();
  }

  loadDemoSample(): void {
    const srcParsed = parseSubtitleText(SAMPLE_SOURCE_EN_SRT, SAMPLE_SOURCE_FILENAME, 'source', 'srt');
    const tgtParsed = parseSubtitleText(SAMPLE_TARGET_ZH_VTT, SAMPLE_TARGET_FILENAME, 'target', 'vtt');
    const fresh = makeEmptyModel();
    fresh.projectName = 'Sample: Broadcast Cut (EN → ZH)';
    fresh.isSampleProject = true;
    fresh.sourceFileName = srcParsed.fileName;
    fresh.targetFileName = tgtParsed.fileName;
    fresh.sourceFormat = 'srt';
    fresh.targetFormat = 'vtt';
    fresh.sourceRawOriginal = srcParsed.rawText;
    fresh.targetRawOriginal = tgtParsed.rawText;
    fresh.sourceCues = srcParsed.cues;
    fresh.targetCues = tgtParsed.cues;
    fresh.thresholds = { ...SAMPLE_THRESHOLDS };

    this.data = fresh;
    this.history.reset(this.data);
    this.ui.dirty = false;
    this.ui.activeCueId = fresh.sourceCues[0]?.id ?? null;
    this.ui.activeTrack = 'source';
    this.ui.activeIssueId = null;
    this.ui.selectedTargetCueIds.clear();
    this.ui.pageIndex = 0;
    this.invalidatePendingAi();
    this.recompute();
    void this.bridge.setWindowTitle(`CueCheck — ${fresh.projectName}`);
    this.notify(
      'info',
      this.ui.uiLanguage === 'zh-CN'
        ? '已载入内置示例（与个人项目隔离）：共检测到 3 处典型问题。'
        : 'Loaded isolated sample project: 3 QA issues detected.',
    );
  }

  startBlankProject(): void {
    this.data = makeEmptyModel();
    this.history.reset(this.data);
    this.ui.dirty = false;
    this.ui.activeCueId = null;
    this.ui.activeIssueId = null;
    this.ui.selectedTargetCueIds.clear();
    this.ui.pageIndex = 0;
    this.invalidatePendingAi();
    this.recompute();
    void this.bridge.setWindowTitle('CueCheck — Empty Workspace');
    this.notify('info', this.ui.uiLanguage === 'zh-CN' ? '已新建空白工作区。' : 'Opened empty workspace.');
  }

  importTrackFromBytes(bytes: Uint8Array, fileName: string, track: TrackId): ParsedTrackFile {
    const parsed = parseSubtitleBytes(bytes, fileName, track);
    this.applyParsedTrack(parsed, track);
    return parsed;
  }

  importTrackFromText(rawText: string, fileName: string, track: TrackId): ParsedTrackFile {
    const parsed = parseSubtitleText(rawText, fileName, track);
    this.applyParsedTrack(parsed, track);
    return parsed;
  }

  private applyParsedTrack(parsed: ParsedTrackFile, track: TrackId): void {
    this.commit((d) => {
      // Switching away from sample isolates personal project automatically
      if (d.isSampleProject) {
        d.isSampleProject = false;
        d.projectId = `proj_${Date.now().toString(36)}`;
        d.projectName = parsed.fileName.replace(/\.(srt|vtt)$/i, '') || 'Untitled Project';
        if (track === 'source') {
          d.targetCues = [];
          d.targetFileName = '';
          d.targetRawOriginal = '';
        } else {
          d.sourceCues = [];
          d.sourceFileName = '';
          d.sourceRawOriginal = '';
        }
        d.overrides = { manualLinks: [], excludedPairs: [] };
        d.ignoredIssues = [];
      } else if (d.projectName === 'Untitled Project') {
        d.projectName = parsed.fileName.replace(/\.(srt|vtt)$/i, '') || 'Untitled Project';
      }

      if (track === 'source') {
        d.sourceFileName = parsed.fileName;
        d.sourceFormat = parsed.format;
        d.sourceRawOriginal = parsed.rawText;
        d.sourceCues = parsed.cues;
        d.sourceParseErrors = parsed.parseErrors;
        d.sourceUnsupportedMeta = parsed.unsupportedMetadata;
        d.sourceLossyConverted = false;
      } else {
        d.targetFileName = parsed.fileName;
        d.targetFormat = parsed.format;
        d.targetRawOriginal = parsed.rawText;
        d.targetCues = parsed.cues;
        d.targetParseErrors = parsed.parseErrors;
        d.targetUnsupportedMeta = parsed.unsupportedMetadata;
        d.targetLossyConverted = false;
      }
      // Clear stale manual overrides pointing to replaced track
      d.overrides = { manualLinks: [], excludedPairs: [] };
    }, `import ${track}: ${parsed.fileName}`);

    this.ui.pageIndex = 0;
    if (parsed.unsupportedMetadata.length > 0) {
      this.ui.metadataTrackTarget = track;
      this.ui.modal = 'metadata_warning';
      this.emit();
    }
    const errSuffix = parsed.parseErrors.length > 0 ? ` (${parsed.parseErrors.length} parse error(s))` : '';
    this.notify(
      parsed.parseErrors.length > 0 ? 'warning' : 'success',
      `Imported ${parsed.fileName}: ${parsed.cues.length} cues${errSuffix}.`,
    );
  }

  confirmLossyPlainTextCopy(track: TrackId): void {
    const raw = track === 'source' ? this.data.sourceRawOriginal : this.data.targetRawOriginal;
    const fileName = track === 'source' ? this.data.sourceFileName : this.data.targetFileName;
    const format = track === 'source' ? this.data.sourceFormat : this.data.targetFormat;
    const parsed = parseSubtitleText(raw, fileName, track, format);
    const lossy = convertToLossyPlainText(parsed);
    this.commit((d) => {
      if (track === 'source') {
        d.sourceCues = lossy.cues;
        d.sourceUnsupportedMeta = [];
        d.sourceLossyConverted = true;
      } else {
        d.targetCues = lossy.cues;
        d.targetUnsupportedMeta = [];
        d.targetLossyConverted = true;
      }
    }, `lossy plain-text copy (${track})`);
    this.ui.modal = null;
    this.notify('info', `Created plain-text working copy for ${track} track; raw original snapshot remains intact.`);
  }

  updateCueText(track: TrackId, cueId: string, newText: string): void {
    const list = track === 'source' ? this.data.sourceCues : this.data.targetCues;
    const existing = list.find((c) => c.id === cueId);
    if (!existing || existing.text === newText) return;
    this.commit((d) => {
      const arr = track === 'source' ? d.sourceCues : d.targetCues;
      const cue = arr.find((c) => c.id === cueId);
      if (cue) {
        cue.text = newText;
        cue.version += 1;
      }
    }, `edit text (${track})`);
  }

  updateCueTime(track: TrackId, cueId: string, startMs: number, endMs: number): { ok: boolean; error?: string } {
    const list = track === 'source' ? this.data.sourceCues : this.data.targetCues;
    const existing = list.find((c) => c.id === cueId);
    if (!existing) return { ok: false, error: 'Cue not found.' };
    if (existing.locked) {
      const msg =
        this.ui.uiLanguage === 'zh-CN'
          ? '该条时间码已锁定，无法修改。请先解锁后再调整时间。'
          : 'This cue timecode is locked. Unlock it before changing timing.';
      this.notify('warning', msg);
      return { ok: false, error: msg };
    }
    if (existing.startMs === startMs && existing.endMs === endMs && !existing.timecodeInvalid) {
      return { ok: true };
    }
    this.commit((d) => {
      const arr = track === 'source' ? d.sourceCues : d.targetCues;
      const cue = arr.find((c) => c.id === cueId);
      if (cue) {
        cue.startMs = Math.round(startMs);
        cue.endMs = Math.round(endMs);
        cue.timecodeInvalid = undefined;
        cue.timecodeError = undefined;
        cue.version += 1;
      }
    }, `edit time (${track})`);
    return { ok: true };
  }

  toggleCueLock(track: TrackId, cueId: string): void {
    this.commit((d) => {
      const arr = track === 'source' ? d.sourceCues : d.targetCues;
      const cue = arr.find((c) => c.id === cueId);
      if (cue) {
        cue.locked = !cue.locked;
        cue.version += 1;
      }
    }, `toggle lock (${track})`);
  }

  addCue(track: TrackId, startMs: number, endMs: number, text = ''): string {
    const id = nextCueId(track);
    this.commit((d) => {
      const arr = track === 'source' ? d.sourceCues : d.targetCues;
      const cue: CueRecord = {
        id,
        track,
        externalId: String(arr.length + 1),
        startMs: Math.max(0, Math.round(startMs)),
        endMs: Math.max(Math.round(startMs) + 100, Math.round(endMs)),
        originalStartMs: Math.max(0, Math.round(startMs)),
        originalEndMs: Math.max(Math.round(startMs) + 100, Math.round(endMs)),
        originalText: text,
        text,
        locked: false,
        version: 1,
      };
      arr.push(cue);
      arr.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
    }, `add cue (${track})`);
    this.ui.activeCueId = id;
    this.ui.activeTrack = track;
    this.emit();
    return id;
  }

  addTargetForSource(sourceCueId: string, initialText = ''): string | null {
    const src = this.data.sourceCues.find((c) => c.id === sourceCueId);
    if (!src) return null;
    const newId = this.addCue('target', src.startMs, src.endMs, initialText);
    // Explicitly bind so it aligns immediately even with tight overlaps
    this.manualBind(sourceCueId, newId);
    return newId;
  }

  deleteCue(track: TrackId, cueId: string): void {
    this.commit((d) => {
      if (track === 'source') {
        d.sourceCues = d.sourceCues.filter((c) => c.id !== cueId);
      } else {
        d.targetCues = d.targetCues.filter((c) => c.id !== cueId);
      }
      d.overrides.manualLinks = d.overrides.manualLinks.filter(
        (l) => l.sourceId !== cueId && l.targetId !== cueId,
      );
      d.overrides.excludedPairs = d.overrides.excludedPairs.filter(
        (p) => p.sourceId !== cueId && p.targetId !== cueId,
      );
    }, `delete cue (${track})`);
  }

  splitCue(track: TrackId, cueId: string): void {
    const arr = track === 'source' ? this.data.sourceCues : this.data.targetCues;
    const res = splitCueAt(arr, cueId);
    if (!res.ok) {
      this.notify('warning', res.error || 'Cannot split cue.');
      return;
    }
    this.commit((d) => {
      if (track === 'source') d.sourceCues = res.cues;
      else d.targetCues = res.cues;
    }, `split cue (${track})`);
  }

  mergeCueWithNext(track: TrackId, cueId: string): void {
    const arr = track === 'source' ? this.data.sourceCues : this.data.targetCues;
    const idx = arr.findIndex((c) => c.id === cueId);
    if (idx === -1 || idx + 1 >= arr.length) {
      this.notify('warning', 'No next cue on this track to merge with.');
      return;
    }
    const nextCue = arr[idx + 1]!;
    const res = mergeCues(arr, cueId, nextCue.id);
    if (!res.ok) {
      this.notify('warning', res.error || 'Cannot merge cues.');
      return;
    }
    this.commit((d) => {
      if (track === 'source') d.sourceCues = res.cues;
      else d.targetCues = res.cues;
    }, `merge cues (${track})`);
  }

  revertSingleCue(track: TrackId, cueId: string): void {
    this.commit((d) => {
      if (track === 'source') d.sourceCues = revertCueToOriginal(d.sourceCues, cueId);
      else d.targetCues = revertCueToOriginal(d.targetCues, cueId);
    }, `revert cue (${track})`);
  }

  manualBind(sourceId: string, targetId: string): void {
    this.commit((d) => {
      d.overrides.excludedPairs = d.overrides.excludedPairs.filter(
        (p) => !(p.sourceId === sourceId && p.targetId === targetId),
      );
      const exists = d.overrides.manualLinks.some((l) => l.sourceId === sourceId && l.targetId === targetId);
      if (!exists) {
        d.overrides.manualLinks.push({ sourceId, targetId });
      }
    }, 'manual bind');
  }

  manualUnbind(sourceId: string, targetId: string): void {
    this.commit((d) => {
      d.overrides.manualLinks = d.overrides.manualLinks.filter(
        (l) => !(l.sourceId === sourceId && l.targetId === targetId),
      );
      const exists = d.overrides.excludedPairs.some((p) => p.sourceId === sourceId && p.targetId === targetId);
      if (!exists) {
        d.overrides.excludedPairs.push({ sourceId, targetId });
      }
    }, 'manual unbind');
  }

  getBatchShiftPreview(): BatchShiftPreview {
    const list = this.ui.batchShiftTrack === 'source' ? this.data.sourceCues : this.data.targetCues;
    const ids =
      this.ui.batchShiftScope === 'selected' && this.ui.batchShiftTrack === 'target' && this.ui.selectedTargetCueIds.size > 0
        ? [...this.ui.selectedTargetCueIds]
        : list.map((c) => c.id);
    return previewBatchShift(list, ids, this.ui.batchShiftDeltaMs);
  }

  executeBatchShift(): boolean {
    const track = this.ui.batchShiftTrack;
    const list = track === 'source' ? this.data.sourceCues : this.data.targetCues;
    const ids =
      this.ui.batchShiftScope === 'selected' && track === 'target' && this.ui.selectedTargetCueIds.size > 0
        ? [...this.ui.selectedTargetCueIds]
        : list.map((c) => c.id);
    const res = applyBatchShift(list, ids, this.ui.batchShiftDeltaMs, {
      unlockedOnly: this.ui.batchShiftUnlockedOnly,
    });
    if (!res.ok) {
      this.notify('error', res.error || 'Batch shift blocked.');
      return false;
    }
    this.commit((d) => {
      if (track === 'source') d.sourceCues = res.cues;
      else d.targetCues = res.cues;
    }, `batch shift ${this.ui.batchShiftDeltaMs}ms (${track})`);
    this.ui.modal = null;
    this.notify('success', `Shifted ${res.shiftedCount} ${track} cue(s) by ${this.ui.batchShiftDeltaMs} ms.`);
    return true;
  }

  updateThresholds(patch: Partial<QaThresholds>): void {
    this.commit((d) => {
      d.thresholds = { ...d.thresholds, ...patch };
    }, 'update QA thresholds');
  }

  addGlossaryEntry(entry: Omit<GlossaryEntry, 'id'>): void {
    this.commit((d) => {
      d.glossary.push({
        ...entry,
        id: `gl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      });
      d.glossaryVersion += 1;
    }, 'add glossary term');
  }

  removeGlossaryEntry(id: string): void {
    this.commit((d) => {
      d.glossary = d.glossary.filter((g) => g.id !== id);
      d.glossaryVersion += 1;
    }, 'remove glossary term');
  }

  importGlossaryJson(rawJson: string): void {
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) throw new Error('Glossary JSON must be an array.');
    const entries: GlossaryEntry[] = parsed
      .filter((x) => x && typeof x.sourceTerm === 'string' && typeof x.targetTerm === 'string')
      .map((x, idx) => ({
        id: String(x.id || `gl_imp_${idx}_${Date.now().toString(36)}`),
        sourceTerm: x.sourceTerm.trim(),
        targetTerm: x.targetTerm.trim(),
        aliases: Array.isArray(x.aliases) ? x.aliases.map(String) : [],
        caseSensitive: Boolean(x.caseSensitive),
        protected: Boolean(x.protected),
      }));
    this.commit((d) => {
      d.glossary = entries;
      d.glossaryVersion += 1;
    }, 'import glossary');
    this.notify('success', `Imported ${entries.length} glossary term(s).`);
  }

  ignoreIssue(signature: string, reason: string, scope: 'cue' | 'pair'): void {
    this.commit((d) => {
      if (!d.ignoredIssues.some((r) => r.signature === signature)) {
        d.ignoredIssues.push({
          signature,
          reason: reason.trim() || 'Reviewed and accepted by editor',
          scope,
          createdAt: new Date().toISOString(),
        });
      }
    }, 'ignore issue');
  }

  restoreIgnoredIssue(signature: string): void {
    this.commit((d) => {
      d.ignoredIssues = d.ignoredIssues.filter((r) => r.signature !== signature);
    }, 'restore ignored issue');
  }

  swapLanguages(): void {
    this.commit((d) => {
      const tmp = d.sourceLanguage;
      d.sourceLanguage = d.targetLanguage;
      d.targetLanguage = tmp;
    }, 'swap language labels');
  }

  undo(): void {
    if (!this.history.canUndo()) return;
    this.data = this.history.undo();
    this.ui.dirty = true;
    this.invalidatePendingAi();
    this.recompute();
    this.emit();
    this.notify('info', this.ui.uiLanguage === 'zh-CN' ? '已撤销上一步操作。' : 'Undid last change.');
  }

  redo(): void {
    if (!this.history.canRedo()) return;
    this.data = this.history.redo();
    this.ui.dirty = true;
    this.invalidatePendingAi();
    this.recompute();
    this.emit();
    this.notify('info', this.ui.uiLanguage === 'zh-CN' ? '已重做操作。' : 'Redid change.');
  }

  buildProjectSnapshot(): ProjectSnapshot {
    return {
      schemaVersion: 1,
      projectId: this.data.projectId,
      projectName: this.data.projectName,
      savedAt: new Date().toISOString(),
      sourceLanguage: this.data.sourceLanguage,
      targetLanguage: this.data.targetLanguage,
      sourceFileName: this.data.sourceFileName,
      targetFileName: this.data.targetFileName,
      sourceFormat: this.data.sourceFormat,
      targetFormat: this.data.targetFormat,
      sourceRawOriginal: this.data.sourceRawOriginal,
      targetRawOriginal: this.data.targetRawOriginal,
      sourceCues: this.data.sourceCues,
      targetCues: this.data.targetCues,
      overrides: this.data.overrides,
      thresholds: this.data.thresholds,
      glossary: this.data.glossary,
      ignoredIssues: this.data.ignoredIssues,
      isSampleProject: this.data.isSampleProject,
    };
  }

  async saveProjectLocally(): Promise<string> {
    const jsonStr = serializeProjectJson(this.buildProjectSnapshot());
    const where = await this.bridge.saveProjectString(jsonStr);
    this.ui.dirty = false;
    this.ui.lastSavedAt = new Date().toISOString();
    this.ui.storageModeLabel = where;
    this.notify(
      'success',
      this.ui.uiLanguage === 'zh-CN'
        ? '项目已保存至本地会话存储（不含视频和凭据）。'
        : 'Project saved to local storage (no video or credentials stored).',
    );
    return jsonStr;
  }

  restoreFromProjectJson(rawJson: string): void {
    const snap = parseProjectJson(rawJson);
    const model = makeEmptyModel();
    model.projectId = snap.projectId;
    model.projectName = snap.projectName;
    model.isSampleProject = snap.isSampleProject;
    model.sourceLanguage = snap.sourceLanguage;
    model.targetLanguage = snap.targetLanguage;
    model.sourceFileName = snap.sourceFileName;
    model.targetFileName = snap.targetFileName;
    model.sourceFormat = snap.sourceFormat;
    model.targetFormat = snap.targetFormat;
    model.sourceRawOriginal = snap.sourceRawOriginal;
    model.targetRawOriginal = snap.targetRawOriginal;
    model.sourceCues = snap.sourceCues;
    model.targetCues = snap.targetCues;
    model.overrides = snap.overrides;
    model.thresholds = snap.thresholds;
    model.glossary = snap.glossary;
    model.ignoredIssues = snap.ignoredIssues;

    this.data = model;
    this.history.reset(this.data);
    this.ui.dirty = false;
    this.ui.lastSavedAt = snap.savedAt;
    this.ui.activeCueId = model.sourceCues[0]?.id ?? model.targetCues[0]?.id ?? null;
    this.ui.activeIssueId = null;
    this.ui.selectedTargetCueIds.clear();
    this.ui.pageIndex = 0;
    this.invalidatePendingAi();
    this.recompute();
    void this.bridge.setWindowTitle(`CueCheck — ${model.projectName}`);
    this.notify(
      'success',
      this.ui.uiLanguage === 'zh-CN'
        ? `已恢复项目“${model.projectName}”（原文 ${model.sourceCues.length} 条，译文 ${model.targetCues.length} 条）。`
        : `Restored project "${model.projectName}" (${model.sourceCues.length} source, ${model.targetCues.length} target cues).`,
    );
  }

  // ---- AI Assist workflow (strictly opt-in, selected cues with existing translations only) ----

  prepareAiPreview(): boolean {
    const eligibleIds = [...this.ui.selectedTargetCueIds].filter((id) => {
      const cue = this.data.targetCues.find((c) => c.id === id);
      return Boolean(cue && cue.text.trim().length > 0);
    });
    if (eligibleIds.length === 0) {
      this.notify(
        'warning',
        this.ui.uiLanguage === 'zh-CN'
          ? '请先勾选至少一条已有译文的字幕（空译文请直接人工补写，不发送空请求）。'
          : 'Select at least one target cue with existing text first (0 requests sent).',
      );
      return false;
    }

    const { envelope, guardContext } = buildAiRequestPayload({
      mode: this.ui.aiMode,
      selectedTargetCueIds: eligibleIds,
      sourceCues: this.data.sourceCues,
      targetCues: this.data.targetCues,
      links: this.alignment.links,
      sourceLanguage: this.data.sourceLanguage,
      targetLanguage: this.data.targetLanguage,
      uiLanguage: this.ui.uiLanguage,
      maxChars: this.data.thresholds.targetMaxCharsPerLine,
      glossary: this.data.glossary,
      includeAdjacentContext: this.ui.aiIncludeContext,
      projectVersion: this.data.projectVersion,
      glossaryVersion: this.data.glossaryVersion,
    });

    const estimate = estimateAiEnergy(envelope);
    this.ui.aiPreviewEnvelope = envelope;
    this.ui.aiPreviewGuard = guardContext;
    this.ui.aiPreviewEstimate = estimate;
    this.ui.aiLastError = '';
    this.ui.modal = estimate.requiresHighCostModal ? 'ai_high_cost' : 'ai_preview';
    this.emit();
    return true;
  }

  async confirmAndRunAi(): Promise<void> {
    const envelope = this.ui.aiPreviewEnvelope;
    const guardContext = this.ui.aiPreviewGuard;
    if (!envelope || !guardContext) return;
    if (this.ui.aiRunning || this.bridge.isBusy()) {
      this.notify('warning', 'AI request already in progress.');
      return;
    }

    this.ui.modal = null;
    this.ui.aiRunning = true;
    this.ui.aiRunningSinceMs = Date.now();
    this.ui.aiLastError = '';
    this.ui.aiStatusMessage =
      this.ui.uiLanguage === 'zh-CN' ? '正在调用 Anna 模型校对所选片段…' : 'Running Anna AI on selected cues…';
    const controller = new AbortController();
    this.ui.aiAbortController = controller;
    this.emit();

    const dedupeKey = `${guardContext.mode}:${Object.keys(guardContext.itemsByOpaqueId).sort().join(',')}`;
    const res = await this.bridge.completeSubtitleAssist(envelope, dedupeKey, controller.signal, 30000);

    this.ui.aiRunning = false;
    this.ui.aiRunningSinceMs = null;
    this.ui.aiAbortController = null;
    this.ui.aiStatusMessage = '';

    if (!res.ok) {
      this.ui.aiLastError = res.errorMessage || 'AI request failed.';
      this.notify('warning', this.ui.aiLastError);
      return;
    }

    const currentCueVersions: Record<string, number> = {};
    for (const c of this.data.targetCues) currentCueVersions[c.id] = c.version;

    const validated = validateAiResponse({
      rawText: res.rawText || '',
      stopReason: res.stopReason,
      guardContext,
      currentState: {
        projectVersion: this.data.projectVersion,
        glossaryVersion: this.data.glossaryVersion,
        cueVersions: currentCueVersions,
      },
    });

    if (!validated.ok) {
      this.ui.aiLastError = validated.error || 'AI response rejected by local validation guard.';
      this.ui.aiProposals = [];
      this.notify('warning', this.ui.aiLastError);
      return;
    }

    this.ui.aiProposals = validated.proposals;
    const validCount = validated.proposals.filter((p) => p.valid).length;
    const blockedCount = validated.proposals.length - validCount;
    this.notify(
      blockedCount > 0 ? 'warning' : 'success',
      this.ui.uiLanguage === 'zh-CN'
        ? `收到 ${validated.proposals.length} 条建议：${validCount} 条通过校验，${blockedCount} 条被安全规则拦截。`
        : `Received ${validated.proposals.length} suggestion(s): ${validCount} passed guardrails, ${blockedCount} blocked.`,
    );
  }

  cancelRunningAi(): void {
    if (this.ui.aiAbortController) {
      this.ui.aiAbortController.abort();
    }
  }

  acceptAiProposal(proposalId: string): void {
    const p = this.ui.aiProposals.find((x) => x.id === proposalId);
    if (!p || !p.valid || p.status !== 'pending') return;
    const currentCue = this.data.targetCues.find((c) => c.id === p.cueId);
    if (!currentCue || currentCue.text !== p.originalTranslation) {
      this.notify(
        'warning',
        this.ui.uiLanguage === 'zh-CN'
          ? '该句已在本地修改，已拦截旧 AI 建议以防覆盖。'
          : 'This cue was already modified locally; stale AI proposal blocked.',
      );
      this.ui.aiProposals = this.ui.aiProposals.filter((x) => x.id !== proposalId);
      this.emit();
      return;
    }

    // Preserve sibling pending proposals from the same AI batch so users can review & accept item-by-item
    this.ui.aiProposals = this.ui.aiProposals.map((x) =>
      x.id === proposalId ? { ...x, status: 'accepted' as const } : x,
    );
    this.commit(
      (d) => {
        const cue = d.targetCues.find((c) => c.id === p.cueId);
        if (cue) {
          cue.text = p.candidate;
          cue.version += 1;
        }
      },
      `accept AI edit (${p.id})`,
      true,
      true,
    );
  }

  rejectAiProposal(proposalId: string): void {
    this.ui.aiProposals = this.ui.aiProposals.map((x) =>
      x.id === proposalId ? { ...x, status: 'rejected' as const } : x,
    );
    this.emit();
  }

  jumpToCue(track: TrackId, cueId: string, issueId?: string): void {
    this.ui.activeCueId = cueId;
    this.ui.activeTrack = track;
    if (issueId !== undefined) this.ui.activeIssueId = issueId;

    const rowIdx = this.rows.findIndex(
      (r) => (track === 'source' && r.sourceCue?.id === cueId) || (track === 'target' && r.targetCue?.id === cueId),
    );
    if (rowIdx !== -1) {
      this.ui.pageIndex = Math.floor(rowIdx / this.ui.pageSize);
    }

    const cue = (track === 'source' ? this.data.sourceCues : this.data.targetCues).find((c) => c.id === cueId);
    if (cue && this.video.getObjectUrl()) {
      this.video.setLoopRange({ startMs: cue.startMs, endMs: cue.endMs });
      this.video.seekToCueTime(cue.startMs, false);
    }
    this.emit();
  }

  getFilteredIssues(): QaIssue[] {
    return this.issues.filter((i) => {
      if (!this.ui.showIgnoredIssues && i.ignored) return false;
      if (this.ui.issueSeverityFilter !== 'all' && i.severity !== this.ui.issueSeverityFilter) return false;
      if (this.ui.issueTrackFilter !== 'all' && i.track !== this.ui.issueTrackFilter) return false;
      if (this.ui.issueTypeFilter !== 'all' && i.type !== this.ui.issueTypeFilter) return false;
      return true;
    });
  }

  stepIssue(direction: 1 | -1): void {
    const list = this.getFilteredIssues();
    if (list.length === 0) return;
    const curIdx = list.findIndex((i) => i.id === this.ui.activeIssueId);
    const nextIdx =
      curIdx === -1
        ? direction === 1
          ? 0
          : list.length - 1
        : (curIdx + direction + list.length) % list.length;
    const target = list[nextIdx]!;
    const track: TrackId = target.track === 'source' ? 'source' : 'target';
    this.jumpToCue(track, target.cueId, target.id);
  }
}
