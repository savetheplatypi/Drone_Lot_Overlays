import React, { useEffect, useState } from 'react';
import {
  Compass,
  Download,
  FilePlus2,
  Film,
  FolderOpen,
  HelpCircle,
  Layers,
  MapPin,
  PanelRightClose,
  PanelRightOpen,
  Redo2,
  Save,
  Settings,
  Sparkles,
  Type,
  Undo2,
} from 'lucide-react';
import type { AnimatedLabel, LotFeature, LotProject } from '@shared/schema/project.schema';
import { useProjectStore } from './store/projectStore';
import { buildLabelFromKmlPoint, computeCameraFacingYawDeg } from './utils/kmlLabels';
import {
  autoCalibrateTrackWithProgress,
  checkEngineHealth,
  fetchTelemetryPreview,
  generatePreviewProxyWithProgress,
  parseKmlFile,
  pollTrackStatus,
  probeVideoFile,
  startTrackingJob,
} from './services/sidecarClient';
import { VideoViewport } from './components/VideoViewport';
import { SatelliteAlignPane } from './components/SatelliteAlignPane';
import { LotInspector } from './components/LotInspector';
import { LabelInspector } from './components/LabelInspector';
import { TimelineBar } from './components/TimelineBar';
import { ExportDialog } from './components/ExportDialog';
import { HelpModal } from './components/HelpModal';
import { SettingsModal } from './components/SettingsModal';

export const App: React.FC = () => {
  const {
    project,
    undoStack,
    redoStack,
    projectFilePath,
    proxyLoading,
    proxyProgress,
    proxyMessage,
    trimStartFrame,
    trimEndFrame,
    inspectorTab,
    trackProgress,
    setProject,
    resetProject,
    setProjectFilePath,
    setSourceVideo,
    setProxyVideoPath,
    setProxyLoading,
    setProxyProgress,
    setKmlData,
    setCameraTrack,
    setInspectorTab,
    setTrackProgress,
    setAvailableFonts,
    undo,
    redo,
  } = useProjectStore();

  const sessionIdRef = React.useRef(0);

  const [engineOnline, setEngineOnline] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(370);
  const [sidebarOpen, setSidebarOpen] = useState(true);

  const handleStartSidebarResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sidebarWidth;
    const onMove = (ev: PointerEvent) => {
      const dx = startX - ev.clientX;
      const maxW = Math.min(820, Math.floor(window.innerWidth * 0.58));
      setSidebarWidth(Math.max(290, Math.min(maxW, startW + dx)));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Poll engine health on startup & load installed system fonts
  useEffect(() => {
    let cancelled = false;
    const ping = async () => {
      try {
        await checkEngineHealth();
        if (!cancelled) setEngineOnline(true);
      } catch {
        if (!cancelled) setTimeout(ping, 1200);
      }
    };
    ping();

    if (window.lotDesktop) {
      window.lotDesktop
        .listSystemFonts()
        .then((fonts) => {
          if (!cancelled && fonts.length) {
            setAvailableFonts(fonts.map((f) => f.family));
          }
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [setAvailableFonts]);

  // Global shortcuts: Spacebar (Play/Pause), Left/Right Arrow (Frame step), Delete (Remove selected), Ctrl+Z / Ctrl+Y (Undo/Redo)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isNonTextInput =
        target?.tagName === 'INPUT' &&
        ['range', 'checkbox', 'radio', 'color', 'button'].includes(
          (target as HTMLInputElement).type
        );
      if (
        target &&
        (target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          (target.tagName === 'INPUT' && !isNonTextInput))
      ) {
        return;
      }

      if (e.key === 'Escape') {
        setHelpOpen(false);
        setSettingsOpen(false);
        return;
      }

      // Delete / Backspace removes the currently selected Lot(s) or Label(s) (Undoable with Ctrl+Z)
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'Delete' || e.key === 'Backspace')) {
        const st = useProjectStore.getState();
        const preferLabels =
          st.timelineFocus === 'label' ||
          (st.timelineFocus !== 'lot' && st.inspectorTab === 'labels');
        const preferLots =
          !preferLabels && (st.timelineFocus === 'lot' || st.inspectorTab === 'lots');

        if (preferLabels) {
          const validIds = new Set(st.project.labels.map((lb) => lb.id));
          const rawTargets =
            st.selectedLabelIds.length > 0
              ? st.selectedLabelIds
              : st.selectedLabelId
                ? [st.selectedLabelId]
                : [];
          const targets = rawTargets.filter((id) => validIds.has(id));
          if (targets.length > 0) {
            e.preventDefault();
            const first = st.project.labels.find((lb) => lb.id === targets[0]);
            st.removeLabels(targets);
            setStatusBanner(
              targets.length === 1 && first
                ? `Deleted label "${first.text}" (Ctrl+Z to undo)`
                : `Deleted ${targets.length} labels (Ctrl+Z to undo)`
            );
            return;
          }
        } else if (preferLots) {
          const validIds = new Set(st.project.lots.map((l) => l.id));
          const rawTargets =
            st.selectedLotIds.length > 0
              ? st.selectedLotIds
              : st.selectedLotId
                ? [st.selectedLotId]
                : [];
          const targets = rawTargets.filter((id) => validIds.has(id));
          if (targets.length > 0) {
            e.preventDefault();
            const first = st.project.lots.find((l) => l.id === targets[0]);
            st.removeLots(targets);
            setStatusBanner(
              targets.length === 1 && first
                ? `Deleted lot "${first.name}" (Ctrl+Z to undo)`
                : `Deleted ${targets.length} lots (Ctrl+Z to undo)`
            );
            return;
          }
        }
        return;
      }

      if (target && target.tagName === 'INPUT') {
        return;
      }

      if (e.key === '?' || e.key === 'F1') {
        e.preventDefault();
        setHelpOpen((v) => !v);
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        const st = useProjectStore.getState();
        if (st.project.sourceVideo) {
          st.setIsPlaying(!st.isPlaying);
        }
        return;
      }

      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const st = useProjectStore.getState();
        if (!st.project.sourceVideo) return;
        st.setIsPlaying(false);
        const step = e.shiftKey ? 10 : 1;
        const minF = st.trimmedViewRange ? st.trimmedViewRange.start : 0;
        const maxF = st.trimmedViewRange
          ? st.trimmedViewRange.end
          : Math.max(1, st.project.sourceVideo.frameCount - 1);
        const nextF =
          e.key === 'ArrowRight'
            ? Math.min(maxF, st.currentFrame + step)
            : Math.max(minF, st.currentFrame - step);
        st.setCurrentFrame(nextF, true);
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveProjectRef.current();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        handleNewProjectRef.current();
        return;
      }

      // NLE Shortcuts:
      // - I / O: always trim the Work Range In / Out to the playhead
      // - [ / ]: After Effects-style trim of the selected Lot or Label's In / Out to the playhead
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const lower = e.key.toLowerCase();
        if (lower === 'i' || lower === 'o') {
          const st = useProjectStore.getState();
          if (!st.project.sourceVideo) return;
          e.preventDefault();
          const f = st.currentFrame;
          const minF = st.trimmedViewRange ? st.trimmedViewRange.start : 0;
          const maxF = st.trimmedViewRange
            ? st.trimmedViewRange.end
            : Math.max(1, st.project.sourceVideo.frameCount - 1);
          if (lower === 'i') {
            const nextIn = Math.max(minF, Math.min(st.trimEndFrame - 2, f));
            st.setTrimRange(nextIn, st.trimEndFrame);
            setStatusBanner(`Work Range In -> F${nextIn}`);
          } else {
            const nextOut = Math.min(maxF, Math.max(st.trimStartFrame + 2, f));
            st.setTrimRange(st.trimStartFrame, nextOut);
            setStatusBanner(`Work Range Out -> F${nextOut}`);
          }
          return;
        }

        if (e.key === '[' || e.key === ']') {
          const st = useProjectStore.getState();
          if (!st.project.sourceVideo) return;
          e.preventDefault();
          const isIn = e.key === '[';
          const f = st.currentFrame;
          const maxF = Math.max(1, st.project.sourceVideo.frameCount - 1);

          const activeLabel =
            (st.timelineFocus === 'label' || st.inspectorTab === 'labels') && st.selectedLabelId
              ? st.project.labels.find((lb) => lb.id === st.selectedLabelId) ?? null
              : null;
          const activeLot =
            !activeLabel &&
            (st.timelineFocus === 'lot' || st.inspectorTab === 'lots') &&
            st.selectedLotId
              ? st.project.lots.find((l) => l.id === st.selectedLotId) ?? null
              : null;

          if (activeLabel) {
            st.pushUndoSnapshot();
            if (isIn) {
              const nextIn = Math.max(0, Math.min(activeLabel.animation.outFrame - 2, f));
              st.updateLabelAnimation(activeLabel.id, { inFrame: nextIn });
              setStatusBanner(`Label "${activeLabel.text}" In -> F${nextIn}`);
            } else {
              const nextOut = Math.min(maxF, Math.max(activeLabel.animation.inFrame + 2, f));
              st.updateLabelAnimation(activeLabel.id, { outFrame: nextOut });
              setStatusBanner(`Label "${activeLabel.text}" Out -> F${nextOut}`);
            }
            return;
          }

          if (activeLot) {
            st.pushUndoSnapshot();
            if (isIn) {
              const nextIn = Math.max(0, Math.min(activeLot.animation.outFrame - 2, f));
              st.updateLotAnimation(activeLot.id, { inFrame: nextIn });
              setStatusBanner(`${activeLot.name} In -> F${nextIn}`);
            } else {
              const nextOut = Math.min(maxF, Math.max(activeLot.animation.inFrame + 2, f));
              st.updateLotAnimation(activeLot.id, { outFrame: nextOut });
              setStatusBanner(`${activeLot.name} Out -> F${nextOut}`);
            }
            return;
          }
        }
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          useProjectStore.getState().redo();
        } else {
          useProjectStore.getState().undo();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        useProjectStore.getState().redo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const formatCalibrationSummary = (cal: {
    applied?: boolean;
    confidence?: number;
    visualMatchCount?: number;
    sampledFrames?: number[];
    posOffsetEnu?: [number, number, number];
    yprOffsetDeg?: [number, number, number];
    intrinsics?: { fx: number; width: number };
  }) => {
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
  };

  const tryInstantTelemetryPreview = async (
    videoPath: string,
    originWgs84?: { lat: number; lon: number; altMeters: number } | null
  ) => {
    const sid = sessionIdRef.current;
    try {
      const prev = await fetchTelemetryPreview(videoPath, originWgs84);
      if (sessionIdRef.current !== sid) return;
      if (prev.available && prev.intrinsics && prev.frames && prev.frames.length > 0) {
        setCameraTrack(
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

        // If KML lots are already loaded, automatically run adaptive multi-angle DJI + Satellite
        // calibration right away with live percentage progress!
        const st = useProjectStore.getState().project;
        const primaryLot = st.lots.find((l) => l.visible) ?? st.lots[0];
        if (primaryLot && st.sourceVideo) {
          setTrackProgress({
            active: true,
            progress: 0.04,
            message: 'DJI 3D Telemetry locked — starting multi-angle satellite auto-calibration...',
          });
          autoCalibrateTrackWithProgress(
            {
              videoPath,
              originWgs84: originWgs84 ?? prev.originWgs84 ?? st.originWgs84,
              lotVerticesWgs84: primaryLot.verticesWgs84,
              startFrame: 0,
              endFrame: Math.max(0, st.sourceVideo.frameCount - 1),
              numSampleFrames: 16,
              satelliteProvider: st.mapSettings.satelliteProvider,
              demProvider: st.mapSettings.demProvider,
              mapboxToken: st.mapSettings.mapboxToken,
            },
            (pct, msg) => {
              if (sessionIdRef.current === sid) {
                setTrackProgress({ active: true, progress: pct, message: msg });
              }
            },
            () => sessionIdRef.current !== sid
          )
            .then((cal) => {
              if (sessionIdRef.current !== sid) return;
              if (cal.available && cal.intrinsics && cal.frames && cal.frames.length > 0) {
                setCameraTrack(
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
                setTrackProgress({ active: false, progress: 1, message: summary });
                setStatusBanner(summary);
                useProjectStore.getState().setIsPlaying(true);
              } else {
                setTrackProgress({ active: false, progress: 0, message: '' });
              }
            })
            .catch(() => {
              if (sessionIdRef.current !== sid) return;
              setTrackProgress({ active: false, progress: 0, message: '' });
              setStatusBanner(
                'DJI 3D Telemetry locked at 75% smoothing. Drag the lot directly to fine-tune.'
              );
            });
        } else {
          setStatusBanner(
            'DJI 3D Telemetry locked at 75% smoothing! Load a KML/KMZ to auto-align lots.'
          );
        }
      }
    } catch {
      // Optional preview; ignore if clip has no DJI telemetry
    }
  };

  const handleOpenVideo = async () => {
    if (!window.lotDesktop) return;
    const videoPath = await window.lotDesktop.openVideoDialog();
    if (!videoPath) return;
    const sid = ++sessionIdRef.current;
    setStatusBanner('Probing video & building seek-friendly 60fps preview proxy...');
    setProxyLoading(true);
    setProxyProgress(0.01, 'Probing video metadata...');
    try {
      const meta = await probeVideoFile(videoPath);
      if (sessionIdRef.current !== sid) return;
      setSourceVideo(meta, null);

      // Kick off instant DJI telemetry preview if KML is already loaded
      const currOrigin = useProjectStore.getState().project.originWgs84;
      if (meta.hasEmbeddedDjiTelemetry || meta.srtTelemetryPath) {
        tryInstantTelemetryPreview(videoPath, currOrigin);
      }

      // Skip proxy generation completely for browser-native 8-bit H.264 clips!
      if (meta.isBrowserPlayable) {
        setProxyVideoPath(videoPath);
        setProxyLoading(false);
        setStatusBanner(
          meta.hasEmbeddedDjiTelemetry
            ? 'Direct playback ready (zero proxy needed — DJI telemetry detected!)'
            : 'Direct playback ready (zero proxy needed).'
        );
        return;
      }

      // Generate GPU-accelerated zero-B-frame proxy with live percentage progress (cached on disk!)
      generatePreviewProxyWithProgress(
        videoPath,
        (pct, msg) => {
          if (sessionIdRef.current === sid) {
            setProxyProgress(pct, msg);
          }
        },
        () => sessionIdRef.current !== sid
      )
        .then((p) => {
          if (sessionIdRef.current !== sid) return;
          setProxyVideoPath(p.proxyPath);
          setProxyLoading(false);
          setStatusBanner(
            meta.hasEmbeddedDjiTelemetry
              ? p.cached
                ? 'Loaded cached 60fps preview (DJI telemetry detected — instant 3D lot preview enabled!)'
                : 'Smooth 60fps preview ready (DJI telemetry detected — instant 3D lot preview enabled!)'
              : 'Smooth 60fps preview ready.'
          );
        })
        .catch(() => {
          if (sessionIdRef.current !== sid) return;
          setProxyLoading(false);
          setStatusBanner('Video loaded (proxy generation failed; check FFmpeg).');
        });
    } catch (err) {
      if (sessionIdRef.current !== sid) return;
      setProxyLoading(false);
      setStatusBanner(`Failed to open video: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleOpenKml = async () => {
    if (!window.lotDesktop) return;
    const kmlPath = await window.lotDesktop.openKmlDialog();
    if (!kmlPath) return;
    setStatusBanner('Parsing KML/KMZ & draping lot polygons onto 3D mountain elevation (DEM)...');
    try {
      const parsed = await parseKmlFile(
        kmlPath,
        project.mapSettings.demProvider,
        project.mapSettings.mapboxToken
      );
      const outFrame = project.sourceVideo
        ? Math.max(trimEndFrame, project.sourceVideo.frameCount - 1)
        : 300;
      const inFrame = 0;
      const lots: LotFeature[] = parsed.lots.map((l) => ({
        ...l,
        animation: {
          inFrame,
          outFrame,
          preset: 'fade',
          transitionFrames: 24,
        },
      }));
      const kmlPts = parsed.points ?? [];
      const curState = useProjectStore.getState();
      const facingYaw = computeCameraFacingYawDeg(
        curState.project.cameraTrack?.frames,
        curState.currentFrame
      );
      const autoLabels: AnimatedLabel[] = kmlPts.map((pt) =>
        buildLabelFromKmlPoint(pt, lots, {
          inFrame,
          outFrame,
          fps: project.sourceVideo?.fps ?? 30,
          facingYawDeg: facingYaw,
        })
      );
      setKmlData(kmlPath, parsed.originWgs84, lots, kmlPts, autoLabels);
      setStatusBanner(
        `Loaded ${lots.length} lot(s)${autoLabels.length ? ` & ${autoLabels.length} KML label(s)` : ''} draped onto 3D terrain elevation.`
      );

      // If a DJI video is already loaded (and not visually SfM-tracked yet), snap instant telemetry preview!
      const st = useProjectStore.getState().project;
      if (
        st.sourceVideo &&
        (st.sourceVideo.hasEmbeddedDjiTelemetry || st.sourceVideo.srtTelemetryPath) &&
        (!st.cameraTrack || !st.cameraTrack.sfmFrames?.length)
      ) {
        await tryInstantTelemetryPreview(st.sourceVideo.path, parsed.originWgs84);
      }
    } catch (err) {
      setStatusBanner(`KML Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleRunTrack = async () => {
    if (!project.sourceVideo) return;
    const video = project.sourceVideo;

    // Fast 1-click path for DJI clips: snap to 3-axis gimbal telemetry (75% smoothing)
    // AND run adaptive multi-angle 3D satellite auto-calibration (6 -> 12 -> 16 angles until high confidence!).
    if (video.hasEmbeddedDjiTelemetry || video.srtTelemetryPath) {
      const sid = sessionIdRef.current;
      setTrackProgress({
        active: true,
        progress: 0.04,
        message: 'Starting adaptive multi-angle DJI + 3D satellite auto-calibration...',
      });
      try {
        const primaryLot = project.lots.find((l) => l.visible) ?? project.lots[0];
        const cal = await autoCalibrateTrackWithProgress(
          {
            videoPath: video.path,
            originWgs84: project.originWgs84,
            lotVerticesWgs84: primaryLot?.verticesWgs84 ?? [],
            startFrame: 0,
            endFrame: Math.max(0, video.frameCount - 1),
            numSampleFrames: 16,
            satelliteProvider: project.mapSettings.satelliteProvider,
            demProvider: project.mapSettings.demProvider,
            mapboxToken: project.mapSettings.mapboxToken,
          },
          (pct, msg) => {
            if (sessionIdRef.current === sid) {
              setTrackProgress({ active: true, progress: pct, message: msg });
            }
          },
          () => sessionIdRef.current !== sid
        );

        if (sessionIdRef.current !== sid) return;
        if (cal.available && cal.intrinsics && cal.frames && cal.frames.length > 0) {
          useProjectStore.getState().pushUndoSnapshot();
          setCameraTrack(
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
          setTrackProgress({ active: false, progress: 1, message: summary });
          setStatusBanner(summary);
          useProjectStore.getState().setIsPlaying(true);
          return;
        }
      } catch (err) {
        if (sessionIdRef.current !== sid) return;
        setTrackProgress({
          active: false,
          progress: 0,
          message: 'Auto-calibration failed',
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }
    }

    // Fallback for non-DJI / stripped clips: full visual 3D camera tracker (pycolmap SfM)
    setTrackProgress({ active: true, progress: 0.02, message: 'Starting visual 3D camera tracker...' });
    try {
      const { jobId } = await startTrackingJob({
        videoPath: video.path,
        startFrame: trimStartFrame,
        endFrame: trimEndFrame,
        originWgs84: project.originWgs84,
        useTelemetryAutoAlign: true,
      });

      const poll = async () => {
        const st = await pollTrackStatus(jobId);
        if (st.status === 'running') {
          setTrackProgress({ active: true, progress: st.progress, message: st.message });
          setTimeout(poll, 600);
          return;
        }
        if (st.status === 'failed') {
          setTrackProgress({
            active: false,
            progress: 0,
            message: st.message,
            error: st.error ?? 'Tracking failed',
          });
          return;
        }
        if (st.status === 'completed' && st.result) {
          useProjectStore.getState().pushUndoSnapshot();
          setCameraTrack(
            {
              status: st.result.status,
              intrinsics: st.result.intrinsics,
              sfmFrames: st.result.sfmFrames,
              frames: st.result.frames,
              landmarks: [],
              manualNudge: { offsetEnu: [0, 0, 0], rotationDeg: [0, 0, 0], scale: 1.0 },
              smoothingStrength: 0.75,
              reprojectionErrorPx: st.result.reprojectionErrorPx,
              telemetryScaleMeters: st.result.telemetryScaleMeters,
            },
            jobId,
            st.result.originWgs84
          );
          setTrackProgress({ active: false, progress: 1, message: st.message });
          setStatusBanner(
            `3D Track complete in ${st.result.elapsedSec}s (${st.result.numKeyframesRegistered}/${st.result.numKeyframesExtracted} keyframes, ${st.result.reprojectionErrorPx}px error).`
          );
          useProjectStore.getState().setIsPlaying(true);
        }
      };
      setTimeout(poll, 500);
    } catch (err) {
      setTrackProgress({
        active: false,
        progress: 0,
        message: 'Failed to start tracking',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleSaveProject = async () => {
    if (!window.lotDesktop) return;
    const st = useProjectStore.getState();
    const target =
      st.projectFilePath || (await window.lotDesktop.saveProjectDialog(`${st.project.name}.lotproj`));
    if (!target) return;
    const payload: LotProject = {
      ...st.project,
      savedFrame: st.currentFrame,
      savedTrimStartFrame: st.trimStartFrame,
      savedTrimEndFrame: st.trimEndFrame,
      savedTrimmedViewRange: st.trimmedViewRange,
    };
    await window.lotDesktop.writeJsonFile(target, payload);
    setProjectFilePath(target);
    setStatusBanner(`Project saved to ${target} (at F${st.currentFrame})`);
  };
  const handleSaveProjectRef = React.useRef(handleSaveProject);
  handleSaveProjectRef.current = handleSaveProject;

  const handleNewProject = () => {
    const st = useProjectStore.getState();
    const hasContent = Boolean(
      st.project.sourceVideo || st.project.lots.length > 0 || st.project.labels.length > 0
    );
    if (
      hasContent &&
      !window.confirm('Start a new blank project? Any unsaved changes will be cleared.')
    ) {
      return;
    }
    sessionIdRef.current += 1;
    resetProject();
    setExportOpen(false);
    setStatusBanner(null);
  };
  const handleNewProjectRef = React.useRef(handleNewProject);
  handleNewProjectRef.current = handleNewProject;

  const handleOpenProject = async () => {
    if (!window.lotDesktop) return;
    const file = await window.lotDesktop.openProjectDialog();
    if (!file) return;
    const sid = ++sessionIdRef.current;
    const loaded = (await window.lotDesktop.readJsonFile(file)) as LotProject;
    setProject(loaded, file);
    if (loaded.sourceVideo?.path) {
      setProxyLoading(true);
      setProxyProgress(0.02, 'Loading 60fps preview proxy...');
      generatePreviewProxyWithProgress(
        loaded.sourceVideo.path,
        (pct, msg) => {
          if (sessionIdRef.current === sid) {
            setProxyProgress(pct, msg);
          }
        },
        () => sessionIdRef.current !== sid
      )
        .then((p) => {
          if (sessionIdRef.current !== sid) return;
          setProxyVideoPath(p.proxyPath);
          setProxyLoading(false);
        })
        .catch(() => {
          if (sessionIdRef.current === sid) setProxyLoading(false);
        });
    }
    if (loaded.kmlSourcePath && (!loaded.kmlPoints || loaded.kmlPoints.length === 0)) {
      parseKmlFile(
        loaded.kmlSourcePath,
        loaded.mapSettings?.demProvider ?? 'usgs_3dep_and_terrarium',
        loaded.mapSettings?.mapboxToken
      )
        .then((parsed) => {
          if (sessionIdRef.current === sid && parsed.points?.length) {
            useProjectStore.getState().setKmlPoints(parsed.points);
          }
        })
        .catch(() => {});
    }
    setStatusBanner(`Opened project ${file}`);
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0e1015] text-slate-100 overflow-hidden">
      {/* Top Workflow Toolbar */}
      <header className="h-12 px-3 bg-[#14171d] border-b border-border flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-red-500 to-rose-700 flex items-center justify-center shadow">
            <Compass className="w-4 h-4 text-white" />
          </div>
          <div>
            <div className="text-xs font-bold tracking-wide text-white leading-none">
              DRONE LOT OVERLAYS
            </div>
            <div className="text-[10px] text-slate-400 flex items-center gap-1.5 mt-0.5">
              <span
                className={`w-1.5 h-1.5 rounded-full ${engineOnline ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'}`}
              />
              {engineOnline ? 'Local 3D Engine Ready' : 'Starting 3D Engine...'}
            </div>
          </div>
        </div>

        {/* Core 4-Step Pipeline Buttons */}
        <div className="flex items-center gap-2 text-xs">
          <button
            disabled={!engineOnline || proxyLoading}
            onClick={handleOpenVideo}
            className={`relative overflow-hidden flex items-center gap-1.5 px-3 py-1.5 rounded border font-medium transition ${
              proxyLoading
                ? 'bg-sky-950/70 border-sky-500/60 text-sky-100'
                : 'bg-surface border-border hover:bg-slate-700 disabled:opacity-40'
            }`}
          >
            {proxyLoading && (
              <span
                style={{ width: `${Math.round(proxyProgress * 100)}%` }}
                className="absolute inset-y-0 left-0 bg-sky-500/35 transition-all duration-200 pointer-events-none"
              />
            )}
            <Film className="w-3.5 h-3.5 text-sky-400 relative z-10" />
            <span className="relative z-10">
              {proxyLoading ? `Proxy ${Math.round(proxyProgress * 100)}%` : '1. Load Video'}
            </span>
          </button>

          <button
            disabled={!engineOnline}
            onClick={handleOpenKml}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-surface border border-border hover:bg-slate-700 disabled:opacity-40 font-medium"
          >
            <MapPin className="w-3.5 h-3.5 text-emerald-400" />
            2. Load KML/KMZ
          </button>

          <button
            disabled={!engineOnline || !project.sourceVideo || trackProgress.active}
            onClick={handleRunTrack}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-700 disabled:text-slate-400 text-white font-semibold"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {trackProgress.active
              ? `Aligning ${Math.round(trackProgress.progress * 100)}%`
              : '3. Auto-Track & Align'}
          </button>

          <button
            disabled={!project.sourceVideo || !project.cameraTrack}
            onClick={() => setExportOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-red-600 hover:bg-red-500 disabled:bg-slate-700 disabled:text-slate-400 text-white font-semibold"
          >
            <Download className="w-3.5 h-3.5" />
            4. Export Alpha .mov
          </button>
        </div>

        {/* Undo/Redo + Project & Settings Icons */}
        <div className="flex items-center gap-1.5">
          <button
            disabled={undoStack.length === 0}
            onClick={undo}
            className="p-1.5 rounded bg-surface border border-border hover:bg-slate-700 disabled:opacity-35 text-slate-300"
            title="Undo (Ctrl+Z)"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            disabled={redoStack.length === 0}
            onClick={redo}
            className="p-1.5 rounded bg-surface border border-border hover:bg-slate-700 disabled:opacity-35 text-slate-300 mr-1"
            title="Redo (Ctrl+Y)"
          >
            <Redo2 className="w-4 h-4" />
          </button>
          <button
            onClick={handleNewProject}
            className="p-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-300"
            title="New Project (Ctrl+N)"
          >
            <FilePlus2 className="w-4 h-4" />
          </button>
          <button
            onClick={handleOpenProject}
            className="p-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-300"
            title="Open .lotproj"
          >
            <FolderOpen className="w-4 h-4" />
          </button>
          <button
            onClick={handleSaveProject}
            className="p-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-300"
            title="Save .lotproj"
          >
            <Save className="w-4 h-4" />
          </button>
          <button
            onClick={() => setSettingsOpen(true)}
            className="p-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-300"
            title="Satellite & DEM Settings"
          >
            <Settings className="w-4 h-4" />
          </button>
          <button
            onClick={() => setHelpOpen(true)}
            className="p-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-300"
            title="Help & Keyboard Shortcuts (?)"
          >
            <HelpCircle className="w-4 h-4" />
          </button>
          <button
            onClick={() => setSidebarOpen((v) => !v)}
            className="p-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-300"
            title={sidebarOpen ? 'Hide Right Panel' : 'Show Right Panel'}
          >
            {sidebarOpen ? (
              <PanelRightClose className="w-4 h-4" />
            ) : (
              <PanelRightOpen className="w-4 h-4" />
            )}
          </button>
        </div>
      </header>

      {/* Live Tracking / Proxy Progress Bar / Status Notification */}
      {(trackProgress.active || proxyLoading || trackProgress.error || statusBanner) && (
        <div className="px-3 py-1 bg-[#181d26] border-b border-border text-[11px] flex items-center justify-between gap-4">
          <span className={trackProgress.error ? 'text-red-300' : 'text-slate-300 truncate'}>
            {trackProgress.active
              ? trackProgress.message
              : proxyLoading
                ? proxyMessage || `Building 60fps preview proxy... ${Math.round(proxyProgress * 100)}%`
                : trackProgress.error || statusBanner}
          </span>
          {(trackProgress.active || proxyLoading) && (
            <div className="w-48 h-1.5 rounded-full bg-slate-800 overflow-hidden shrink-0">
              <div
                style={{
                  width: `${Math.round((trackProgress.active ? trackProgress.progress : proxyProgress) * 100)}%`,
                }}
                className={`h-full transition-all duration-200 ${
                  trackProgress.active ? 'bg-indigo-500' : 'bg-sky-500'
                }`}
              />
            </div>
          )}
        </div>
      )}

      {/* Main Split Workspace: Left Viewport + Resizable Right Inspector */}
      <div className="flex-1 flex min-h-0">
        <div className="flex-1 flex flex-col min-w-0">
          <VideoViewport />
          <TimelineBar />
        </div>

        {/* Draggable Vertical Splitter Handle */}
        {sidebarOpen && (
          <div
            onPointerDown={handleStartSidebarResize}
            title="Drag left/right to resize Inspector & Satellite Map"
            className="w-1.5 shrink-0 bg-[#14171d] hover:bg-red-500/70 active:bg-red-500 border-l border-border cursor-col-resize transition-colors flex items-center justify-center group"
          >
            <div className="w-0.5 h-10 rounded-full bg-slate-600 group-hover:bg-white/80" />
          </div>
        )}

        {/* Right Inspector Sidebar */}
        {sidebarOpen && (
          <aside
            style={{ width: sidebarWidth }}
            className="shrink-0 bg-[#14171d] flex flex-col min-w-0"
          >
            <div className="grid grid-cols-3 border-b border-border text-xs font-semibold">
              {[
                { id: 'align' as const, label: 'Align & Map', icon: MapPin },
                { id: 'lots' as const, label: 'Lots', icon: Layers },
                { id: 'labels' as const, label: 'Labels', icon: Type },
              ].map((tab) => {
                const Icon = tab.icon;
                const active = inspectorTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    onClick={() => setInspectorTab(tab.id)}
                    className={`flex items-center justify-center gap-1.5 py-2.5 border-b-2 transition ${
                      active
                        ? 'border-red-500 text-white bg-[#1a1f28]'
                        : 'border-transparent text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div className="flex-1 min-h-0">
              {inspectorTab === 'align' && <SatelliteAlignPane />}
              {inspectorTab === 'lots' && <LotInspector />}
              {inspectorTab === 'labels' && <LabelInspector />}
            </div>
          </aside>
        )}
      </div>

      <ExportDialog open={exportOpen} onClose={() => setExportOpen(false)} />
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <HelpModal open={helpOpen} onClose={() => setHelpOpen(false)} />
    </div>
  );
};
