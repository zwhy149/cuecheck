import type { CueRecord } from '../core/types.js';
import { isValidCueInterval } from '../core/timecode.js';

export interface VideoOverlayState {
  currentTimeMs: number;
  effectiveCueTimeMs: number;
  activeSourceText: string;
  activeTargetText: string;
  activeSourceIds: string[];
  activeTargetIds: string[];
}

/**
 * Pure local ObjectURL video sync controller.
 * Never uploads, never transcodes, always revokes old ObjectURLs on reload/close,
 * and keeps preview offset strictly separate from subtitle track timestamps.
 */
export class LocalVideoController {
  private videoEl: HTMLVideoElement | null = null;
  private objectUrl: string | null = null;
  public fileName = '';
  public loaded = false;
  public errorMessage = '';
  public playbackRate = 1;
  public previewOffsetMs = 0;
  public loopEnabled = false;
  public loopRange: { startMs: number; endMs: number } | null = null;
  private auditionStopAtMs: number | null = null;
  private rafId: number | null = null;
  private onTickCallback: ((ms: number) => void) | null = null;

  attachElement(videoEl: HTMLVideoElement | null, onTick: (ms: number) => void): void {
    this.videoEl = videoEl;
    this.onTickCallback = onTick;
    if (!videoEl) return;

    if (this.objectUrl && videoEl.src !== this.objectUrl) {
      videoEl.src = this.objectUrl;
    }
    videoEl.playbackRate = this.playbackRate;

    videoEl.onloadedmetadata = () => {
      this.loaded = true;
      this.errorMessage = '';
      this.onTickCallback?.(this.getCurrentTimeMs());
    };
    videoEl.onerror = () => {
      this.loaded = false;
      this.errorMessage =
        'This video format or codec cannot be played by the browser. Subtitle editing and export remain 100% available.';
      this.onTickCallback?.(0);
    };
    videoEl.ontimeupdate = () => this.handleTimeSync();
    videoEl.onseeked = () => this.handleTimeSync();
    videoEl.onplay = () => this.startRaf();
    videoEl.onpause = () => this.stopRaf();
    videoEl.onended = () => this.stopRaf();
  }

  loadFile(file: File): void {
    this.unload();
    this.fileName = file.name;
    this.errorMessage = '';
    this.objectUrl = URL.createObjectURL(file);
    if (this.videoEl) {
      this.videoEl.src = this.objectUrl;
      this.videoEl.playbackRate = this.playbackRate;
      this.videoEl.load();
    }
  }

  unload(): void {
    this.stopRaf();
    if (this.videoEl) {
      this.videoEl.pause();
      this.videoEl.removeAttribute('src');
      this.videoEl.load();
    }
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
    this.fileName = '';
    this.loaded = false;
    this.errorMessage = '';
    this.loopRange = null;
    this.auditionStopAtMs = null;
  }

  getObjectUrl(): string | null {
    return this.objectUrl;
  }

  getCurrentTimeMs(): number {
    if (!this.videoEl || !Number.isFinite(this.videoEl.currentTime)) return 0;
    return Math.round(this.videoEl.currentTime * 1000);
  }

  setPlaybackRate(rate: number): void {
    this.playbackRate = rate;
    if (this.videoEl) {
      this.videoEl.playbackRate = rate;
    }
  }

  setPreviewOffsetMs(offsetMs: number): void {
    this.previewOffsetMs = Math.round(offsetMs || 0);
    this.onTickCallback?.(this.getCurrentTimeMs());
  }

  seekToCueTime(cueStartMs: number, autoPlay = false): void {
    this.auditionStopAtMs = null;
    if (!this.videoEl || !this.objectUrl) return;
    const videoMs = Math.max(0, cueStartMs - this.previewOffsetMs);
    const targetSec = videoMs / 1000;
    if (Number.isFinite(this.videoEl.duration) && this.videoEl.duration > 0) {
      this.videoEl.currentTime = Math.min(targetSec, Math.max(0, this.videoEl.duration - 0.05));
    } else {
      this.videoEl.currentTime = targetSec;
    }
    if (autoPlay) {
      void this.videoEl.play().catch(() => {});
    }
    this.onTickCallback?.(this.getCurrentTimeMs());
  }

  auditionCue(startMs: number, endMs: number, padMs = 1000): void {
    if (!this.videoEl || !this.objectUrl) return;
    const preStart = Math.max(0, startMs - padMs - this.previewOffsetMs);
    this.auditionStopAtMs = Math.max(preStart + 200, endMs + padMs - this.previewOffsetMs);
    this.videoEl.currentTime = preStart / 1000;
    void this.videoEl.play().catch(() => {});
  }

  togglePlayPause(): void {
    if (!this.videoEl || !this.objectUrl) return;
    if (this.videoEl.paused) {
      void this.videoEl.play().catch(() => {});
    } else {
      this.videoEl.pause();
    }
  }

  setLoopRange(range: { startMs: number; endMs: number } | null): void {
    this.loopRange = range;
  }

  private handleTimeSync(): void {
    if (!this.videoEl) return;
    const rawMs = this.getCurrentTimeMs();
    const cueMs = rawMs + this.previewOffsetMs;

    if (this.auditionStopAtMs !== null && rawMs >= this.auditionStopAtMs) {
      this.auditionStopAtMs = null;
      this.videoEl.pause();
    } else if (this.loopEnabled && this.loopRange && !this.videoEl.paused) {
      if (cueMs >= this.loopRange.endMs) {
        const backVideoMs = Math.max(0, this.loopRange.startMs - this.previewOffsetMs);
        this.videoEl.currentTime = backVideoMs / 1000;
      }
    }
    this.onTickCallback?.(rawMs);
  }

  private startRaf(): void {
    this.stopRaf();
    const step = () => {
      if (!this.videoEl || this.videoEl.paused || this.videoEl.ended) {
        this.rafId = null;
        return;
      }
      this.handleTimeSync();
      this.rafId = requestAnimationFrame(step);
    };
    this.rafId = requestAnimationFrame(step);
  }

  private stopRaf(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  computeOverlay(sourceCues: CueRecord[], targetCues: CueRecord[]): VideoOverlayState {
    const currentTimeMs = this.getCurrentTimeMs();
    const effectiveCueTimeMs = currentTimeMs + this.previewOffsetMs;

    const activeSrc = sourceCues.filter(
      (c) => isValidCueInterval(c) && effectiveCueTimeMs >= c.startMs && effectiveCueTimeMs < c.endMs,
    );
    const activeTgt = targetCues.filter(
      (c) => isValidCueInterval(c) && effectiveCueTimeMs >= c.startMs && effectiveCueTimeMs < c.endMs,
    );

    return {
      currentTimeMs,
      effectiveCueTimeMs,
      activeSourceText: activeSrc.map((c) => c.text).filter(Boolean).join('\n'),
      activeTargetText: activeTgt.map((c) => c.text).filter(Boolean).join('\n'),
      activeSourceIds: activeSrc.map((c) => c.id),
      activeTargetIds: activeTgt.map((c) => c.id),
    };
  }
}
