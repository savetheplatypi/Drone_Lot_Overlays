import { useProjectStore } from '../store/projectStore';
import {
  autoCalibrateTrackWithProgress,
  fetchTelemetryPreview,
  generatePreviewProxyWithProgress,
  getFrameExtractUrl,
  probeVideoFile,
} from './sidecarClient';

export function formatCalibrationSummary(cal: {
  applied?: boolean;
  confidence?: number;
  visualMatchCount?: number;
  sampledFrames?: number[];
  posOffsetEnu?: [number, number, number];
  yprOffsetDeg?: [number, number, number];
  intrinsics?: { fx: number; width: number };
}): string {
  const off = cal.posOffsetEnu;
  const ypr = cal.yprOffsetDeg;
  if (cal.applied && off && ypr) {
    const mmEq = cal.intrinsics
      ? ` · ${((cal.intrinsics.fx / Math.max(1, cal.intrinsics.width)) * 36.0).toFixed(1)}mm`
      : '';
    const confPct = cal.confidence != null ? ` · ${Math.round(cal.confidence * 100)}% conf` : '';
    return `Auto-calibrated across ${cal.sampledFrames?.length ?? 6} angles (${cal.visualMatchCount ?? 0} landmarks${confPct} · alt ${off[2] >= 0 ? '+' : ''}${off[2]}m, yaw ${ypr[0] >= 0 ? '+' : ''}${ypr[0]}°${mmEq}) at 75% smoothing.`;
  }
  return 'Auto-aligned with 3-axis gimbal DJI telemetry (EGM96 geoid-locked, 75% smoothing). Drag lot directly to fine-tune.';
}

interface QueueEntry {
  binId: string;
  clipId: string;
  autoTrack: boolean;
  autostartIfActive: boolean;
}

class ClipQueueService {
  private sessionId = 0;
  private queue: QueueEntry[] = [];
  private processing = false;
  private currentClipId: string | null = null;
  private statusListener: ((msg: string) => void) | null = null;

  public setStatusListener(fn: ((msg: string) => void) | null): void {
    this.statusListener = fn;
  }

  public getSessionId(): number {
    return this.sessionId;
  }

  public invalidateSession(): void {
    this.sessionId += 1;
    this.queue = [];
    this.currentClipId = null;
  }

  /**
   * Enqueue one or more clips for immediate metadata probe + thumbnail fetch,
   * followed by sequential background proxy generation and DJI/satellite auto-tracking.
   */
  public enqueueClips(
    items: Array<{ binId: string; clipId: string }>,
    opts: { prioritizeFirst?: boolean; autoTrack?: boolean; autostartIfActive?: boolean } = {}
  ): void {
    const { prioritizeFirst = false, autoTrack = true, autostartIfActive = true } = opts;
    const sid = this.sessionId;

    for (let i = 0; i < items.length; i++) {
      const { binId, clipId } = items[i];
      // Kick off fast non-blocking thumbnail + probe immediately so bin cards populate at once
      void this.probeAndThumb(binId, clipId, sid);

      if (this.currentClipId === clipId) continue;
      const existingIdx = this.queue.findIndex((q) => q.clipId === clipId);
      const entry: QueueEntry = {
        binId,
        clipId,
        autoTrack,
        autostartIfActive,
      };
      if (existingIdx >= 0) {
        this.queue[existingIdx] = entry;
      } else if (prioritizeFirst && i === 0) {
        this.queue.unshift(entry);
      } else {
        this.queue.push(entry);
      }
    }

    if (!this.processing) {
      void this.drainQueue();
    }
  }

  /**
   * Moves a queued clip (or newly selected clip missing a proxy/track) to the very front of the queue.
   */
  public prioritizeClip(binId: string, clipId: string, autoTrack = true): void {
    if (this.currentClipId === clipId) return;
    const idx = this.queue.findIndex((q) => q.clipId === clipId);
    if (idx >= 0) {
      const [item] = this.queue.splice(idx, 1);
      item.binId = binId;
      this.queue.unshift(item);
      return;
    }

    const st = useProjectStore.getState();
    const bin = (st.project.kmlBins ?? []).find((b) => b.id === binId);
    const clip = bin?.clips.find((c) => c.id === clipId);
    if (!clip) return;
    const rt = st.clipRuntime[clipId];
    const needsProxy = !rt?.proxyVideoPath;
    const needsTrack =
      autoTrack &&
      !clip.cameraTrack?.frames?.length &&
      Boolean(
        !clip.sourceVideo ||
          clip.sourceVideo.hasEmbeddedDjiTelemetry ||
          clip.sourceVideo.srtTelemetryPath
      );

    if (needsProxy || needsTrack) {
      this.enqueueClips([{ binId, clipId }], {
        prioritizeFirst: true,
        autoTrack,
        autostartIfActive: false,
      });
    }
  }

  /**
   * Fetches thumbnail URLs for all clips in a newly opened `.lotproj` without re-tracking them,
   * and builds the active clip's proxy first (plus remaining clips' proxies in background).
   */
  public hydrateOpenedProject(): void {
    const st = useProjectStore.getState();
    const bins = st.project.kmlBins ?? [];
    const ordered: Array<{ binId: string; clipId: string }> = [];

    // Active clip first!
    if (st.project.activeBinId && st.project.activeClipId) {
      ordered.push({ binId: st.project.activeBinId, clipId: st.project.activeClipId });
    }
    for (const b of bins) {
      for (const c of b.clips) {
        if (c.id === st.project.activeClipId) continue;
        ordered.push({ binId: b.id, clipId: c.id });
      }
    }

    if (ordered.length > 0) {
      this.enqueueClips(ordered, {
        prioritizeFirst: true,
        autoTrack: false,
        autostartIfActive: false,
      });
    }
  }

  private async probeAndThumb(binId: string, clipId: string, sid: number): Promise<void> {
    const st0 = useProjectStore.getState();
    const bin0 = (st0.project.kmlBins ?? []).find((b) => b.id === binId);
    const clip0 = bin0?.clips.find((c) => c.id === clipId);
    if (!clip0) return;

    // Fetch lightweight 320px thumbnail for the bin card
    if (!st0.clipRuntime[clipId]?.thumbnailUrl) {
      getFrameExtractUrl(clip0.videoPath, 0, 320)
        .then((url) => {
          if (this.sessionId !== sid) return;
          useProjectStore.getState().setClipRuntime(clipId, { thumbnailUrl: url });
        })
        .catch(() => {});
    }

    if (!clip0.sourceVideo) {
      try {
        const meta = await probeVideoFile(clip0.videoPath);
        if (this.sessionId !== sid) return;
        useProjectStore.getState().updateClipMetadata(binId, clipId, meta);
      } catch (err) {
        if (this.sessionId !== sid) return;
        useProjectStore.getState().setClipRuntime(clipId, {
          phase: 'error',
          progress: 0,
          message: 'Failed to probe video',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  private async drainQueue(): Promise<void> {
    if (this.processing) return;
    this.processing = true;

    try {
      while (this.queue.length > 0) {
        const entry = this.queue.shift()!;
        const sid = this.sessionId;
        this.currentClipId = entry.clipId;
        await this.processClip(entry, sid);
        this.currentClipId = null;
      }
    } finally {
      this.processing = false;
      this.currentClipId = null;
    }
  }

  private isClipAlive(binId: string, clipId: string, sid: number): boolean {
    if (this.sessionId !== sid) return false;
    const bins = useProjectStore.getState().project.kmlBins ?? [];
    const bin = bins.find((b) => b.id === binId);
    return Boolean(bin?.clips.some((c) => c.id === clipId));
  }

  private async processClip(entry: QueueEntry, sid: number): Promise<void> {
    const { binId, clipId, autoTrack, autostartIfActive } = entry;
    if (!this.isClipAlive(binId, clipId, sid)) return;

    const store = useProjectStore.getState;
    const findClip = () => {
      const bins = store().project.kmlBins ?? [];
      const bin = bins.find((b) => b.id === binId) ?? null;
      const clip = bin?.clips.find((c) => c.id === clipId) ?? null;
      return { bin, clip };
    };

    let { bin, clip } = findClip();
    if (!bin || !clip) return;

    // 1. Ensure metadata is probed
    if (!clip.sourceVideo) {
      store().setClipRuntime(clipId, {
        phase: 'probing',
        progress: 0.02,
        message: 'Probing video metadata...',
        error: null,
      });
      try {
        const meta = await probeVideoFile(clip.videoPath);
        if (!this.isClipAlive(binId, clipId, sid)) return;
        store().updateClipMetadata(binId, clipId, meta);
        ({ bin, clip } = findClip());
      } catch (err) {
        if (!this.isClipAlive(binId, clipId, sid)) return;
        store().setClipRuntime(clipId, {
          phase: 'error',
          progress: 0,
          message: 'Failed to probe video',
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }
    }

    if (!bin || !clip || !clip.sourceVideo) return;
    const meta = clip.sourceVideo;

    // 2. Ensure 60fps seek-friendly proxy (instant skip for browser-native 8-bit H.264!)
    const currRt = store().clipRuntime[clipId];
    if (!currRt?.proxyVideoPath) {
      if (meta.isBrowserPlayable) {
        store().setClipRuntime(clipId, {
          proxyVideoPath: meta.path,
          phase: clip.cameraTrack?.frames?.length ? 'ready' : 'idle',
          progress: clip.cameraTrack?.frames?.length ? 1 : 0,
          message: clip.cameraTrack?.frames?.length ? 'Tracked' : 'Direct playback ready',
        });
      } else {
        store().setClipRuntime(clipId, {
          phase: 'proxying',
          progress: 0.02,
          message: `Building 60fps proxy for ${clip.name}...`,
          error: null,
        });
        try {
          const p = await generatePreviewProxyWithProgress(
            meta.path,
            (pct, msg) => {
              if (this.isClipAlive(binId, clipId, sid)) {
                store().setClipRuntime(clipId, {
                  phase: 'proxying',
                  progress: pct,
                  message: msg,
                });
              }
            },
            () => !this.isClipAlive(binId, clipId, sid)
          );
          if (!this.isClipAlive(binId, clipId, sid)) return;
          store().setClipRuntime(clipId, {
            proxyVideoPath: p.proxyPath,
            phase: clip.cameraTrack?.frames?.length ? 'ready' : 'idle',
            progress: clip.cameraTrack?.frames?.length ? 1 : 0,
            message: clip.cameraTrack?.frames?.length
              ? 'Tracked'
              : p.cached
                ? 'Loaded cached 60fps preview'
                : '60fps preview ready',
          });
        } catch {
          if (!this.isClipAlive(binId, clipId, sid)) return;
          store().setClipRuntime(clipId, {
            phase: clip.cameraTrack?.frames?.length ? 'ready' : 'error',
            progress: 0,
            message: 'Proxy build failed (check FFmpeg)',
            error: 'Proxy generation failed',
          });
        }
      }
    }

    // Refresh references in case user edited or loaded KML while proxying
    ({ bin, clip } = findClip());
    if (!bin || !clip || !clip.sourceVideo) return;

    // 3. Auto-track DJI telemetry + multi-angle 3D satellite calibration
    if (clip.cameraTrack && clip.cameraTrack.frames.length > 0) {
      store().setClipRuntime(clipId, {
        phase: 'ready',
        progress: 1,
        message: 'Tracked',
        error: null,
      });
      return;
    }

    if (!autoTrack) {
      store().setClipRuntime(clipId, {
        phase: 'needs_track',
        progress: 0,
        message: 'Ready to track',
      });
      return;
    }

    const hasDjiTelemetry = Boolean(meta.hasEmbeddedDjiTelemetry || meta.srtTelemetryPath);
    if (!hasDjiTelemetry) {
      store().setClipRuntime(clipId, {
        phase: 'needs_track',
        progress: 0,
        message: 'Non-DJI clip — click 3. Auto-Track & Align',
      });
      return;
    }

    try {
      const prev = await fetchTelemetryPreview(meta.path, bin.originWgs84);
      if (!this.isClipAlive(binId, clipId, sid)) return;

      if (prev.available && prev.intrinsics && prev.frames && prev.frames.length > 0) {
        store().updateClipCameraTrack(
          binId,
          clipId,
          {
            status: 'geo_aligned',
            intrinsics: prev.intrinsics,
            frames: prev.frames,
            landmarks: [],
            manualNudge: { offsetEnu: [0, 0, 0], rotationDeg: [0, 0, 0], scale: 1.0 },
            smoothingStrength: 0.75,
          },
          null,
          prev.originWgs84
        );

        ({ bin, clip } = findClip());
        const primaryLot = bin?.lots.find((l) => l.visible) ?? bin?.lots[0] ?? null;

        if (bin && clip && primaryLot) {
          store().setClipRuntime(clipId, {
            phase: 'tracking',
            progress: 0.05,
            message: `Auto-calibrating ${clip.name} against 3D satellite...`,
            error: null,
          });

          const mapSettings = store().project.mapSettings;
          const cal = await autoCalibrateTrackWithProgress(
            {
              videoPath: meta.path,
              originWgs84: bin.originWgs84 ?? prev.originWgs84,
              lotVerticesWgs84: primaryLot.verticesWgs84,
              startFrame: 0,
              endFrame: Math.max(0, meta.frameCount - 1),
              numSampleFrames: 16,
              satelliteProvider: mapSettings.satelliteProvider,
              demProvider: mapSettings.demProvider,
              mapboxToken: mapSettings.mapboxToken,
            },
            (pct, msg) => {
              if (this.isClipAlive(binId, clipId, sid)) {
                store().setClipRuntime(clipId, {
                  phase: 'tracking',
                  progress: pct,
                  message: msg,
                });
              }
            },
            () => !this.isClipAlive(binId, clipId, sid)
          );

          if (!this.isClipAlive(binId, clipId, sid)) return;

          if (cal.available && cal.intrinsics && cal.frames && cal.frames.length > 0) {
            store().updateClipCameraTrack(
              binId,
              clipId,
              {
                status: 'geo_aligned',
                intrinsics: cal.intrinsics,
                frames: cal.frames,
                landmarks: cal.landmarks ?? [],
                manualNudge: { offsetEnu: [0, 0, 0], rotationDeg: [0, 0, 0], scale: 1.0 },
                smoothingStrength: 0.75,
                reprojectionErrorPx: cal.reprojectionErrorPx ?? null,
              },
              null,
              cal.originWgs84
            );
            const summary = formatCalibrationSummary(cal);
            store().setClipRuntime(clipId, {
              phase: 'ready',
              progress: 1,
              message: summary,
              error: null,
            });
            if (store().project.activeClipId === clipId) {
              this.statusListener?.(summary);
              if (autostartIfActive) {
                store().setIsPlaying(true);
              }
            }
          } else {
            store().setClipRuntime(clipId, {
              phase: 'ready',
              progress: 1,
              message: 'DJI 3D Telemetry locked at 75% smoothing.',
            });
          }
        } else {
          store().setClipRuntime(clipId, {
            phase: 'ready',
            progress: 1,
            message: 'DJI Telemetry locked — assign a KML bin to auto-align lots.',
          });
          if (store().project.activeClipId === clipId) {
            this.statusListener?.(
              'DJI 3D Telemetry locked! Load or drop a KML/KMZ to auto-align lots.'
            );
          }
        }
      } else {
        store().setClipRuntime(clipId, {
          phase: 'needs_track',
          progress: 0,
          message: 'Click 3. Auto-Track & Align',
        });
      }
    } catch {
      if (!this.isClipAlive(binId, clipId, sid)) return;
      const latest = findClip();
      const hasTelemetryTrack = Boolean(latest.clip?.cameraTrack?.frames?.length);
      store().setClipRuntime(clipId, {
        phase: hasTelemetryTrack ? 'ready' : 'needs_track',
        progress: hasTelemetryTrack ? 1 : 0,
        message: hasTelemetryTrack
          ? 'DJI 3D Telemetry locked at 75% smoothing.'
          : 'Auto-calibration failed — click 3. Auto-Track & Align',
      });
    }
  }
}

export const clipQueueService = new ClipQueueService();
