import React, { useEffect, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Compass,
  Download,
  FilePlus2,
  Film,
  FolderOpen,
  HelpCircle,
  Layers,
  MapPin,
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
  parseKmlFile,
  pollTrackStatus,
  startTrackingJob,
} from './services/sidecarClient';
import { clipQueueService, formatCalibrationSummary } from './services/clipQueueService';
import { VideoViewport } from './components/VideoViewport';
import { SatelliteAlignPane } from './components/SatelliteAlignPane';
import { LotInspector } from './components/LotInspector';
import { LabelInspector } from './components/LabelInspector';
import { TimelineBar } from './components/TimelineBar';
import { ExportDialog } from './components/ExportDialog';
import { HelpModal } from './components/HelpModal';
import { SettingsModal } from './components/SettingsModal';
import { extractDroppedPaths, MediaBinPanel } from './components/MediaBinPanel';
import { ImportDropModal, type PendingVideoDrop } from './components/ImportDropModal';

const BINS_ONBOARDED_KEY = 'dlo_bins_onboarded_v1';

export const App: React.FC = () => {
  const {
    project,
    undoStack,
    redoStack,
    projectFilePath,
    hasUnsavedChanges,
    proxyLoading,
    proxyProgress,
    proxyMessage,
    trimStartFrame,
    trimEndFrame,
    inspectorTab,
    trackProgress,
    setProject,
    resetProject,
    markProjectSaved,
    setProjectFilePath,
    createKmlBin,
    ensureUnassignedBin,
    addClipsToBin,
    selectClip,
    moveClipToBin,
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
  const [binWidth, setBinWidth] = useState(256);
  const [binOpen, setBinOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(370);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [pendingDrop, setPendingDrop] = useState<PendingVideoDrop | null>(null);
  const [viewportDragOver, setViewportDragOver] = useState(false);

  useEffect(() => {
    clipQueueService.setStatusListener((msg) => setStatusBanner(msg));
    return () => clipQueueService.setStatusListener(null);
  }, []);

  // Automatically track unsaved project edits (ignoring playback ticks, proxy hydration, and pure clip switching)
  useEffect(() => {
    const unsub = useProjectStore.subscribe((state, prev) => {
      if (state.cleanStateNonce !== prev.cleanStateNonce) return;
      if (state.hasUnsavedChanges) return;

      const projectMutated =
        state.project !== prev.project ||
        state.trimStartFrame !== prev.trimStartFrame ||
        state.trimEndFrame !== prev.trimEndFrame ||
        state.trimmedViewRange !== prev.trimmedViewRange;
      if (!projectMutated) return;

      const countClips = (bins?: typeof state.project.kmlBins) =>
        (bins ?? []).reduce((sum, b) => sum + b.clips.length, 0);

      const switchedViewOnly =
        (state.project.activeClipId !== prev.project.activeClipId ||
          state.project.activeBinId !== prev.project.activeBinId) &&
        (state.project.kmlBins?.length ?? 0) === (prev.project.kmlBins?.length ?? 0) &&
        countClips(state.project.kmlBins) === countClips(prev.project.kmlBins) &&
        state.undoStack.length === prev.undoStack.length;
      if (switchedViewOnly) return;

      const hasContent = Boolean(
        state.project.sourceVideo ||
          state.project.lots.length > 0 ||
          state.project.labels.length > 0 ||
          (state.project.kmlBins && state.project.kmlBins.length > 0)
      );
      if (hasContent) {
        state.setHasUnsavedChanges(true);
      }
    });
    return unsub;
  }, []);

  // Sync dirty state + project name to Electron main process for native Save/Don't Save/Cancel close prompt
  useEffect(() => {
    const label = projectFilePath
      ? projectFilePath.split(/[\\/]/).pop() ?? project.name
      : project.name;
    window.lotDesktop?.setDirtyState(hasUnsavedChanges, label);
  }, [hasUnsavedChanges, projectFilePath, project.name]);

  // Listen for "Save" choice in Electron's native close confirmation dialog
  useEffect(() => {
    if (!window.lotDesktop?.onRequestSaveBeforeClose) return;
    return window.lotDesktop.onRequestSaveBeforeClose(() => {
      void (async () => {
        const saved = await handleSaveProjectRef.current();
        window.lotDesktop?.confirmCloseAfterSave(saved);
      })();
    });
  }, []);

  const handleStartBinResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = binWidth;
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      setBinWidth(Math.max(200, Math.min(420, startW + dx)));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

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
        setPendingDrop(null);
        return;
      }

      // Delete / Backspace removes the currently selected Lot(s) or Label(s) (Undoable with Ctrl+Z)
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'Delete' || e.key === 'Backspace')) {
        const st = useProjectStore.getState();

        // If multi-selected across timeline (mixed lots & labels), delete all selected timeline items cleanly
        if (st.selectedTimelineKeys.length > 1) {
          const validLotSet = new Set(st.project.lots.map((l) => l.id));
          const validLabelSet = new Set(st.project.labels.map((lb) => lb.id));
          const lotTargets = st.selectedTimelineKeys
            .filter((k) => k.startsWith('lot:'))
            .map((k) => k.slice(4))
            .filter((id) => validLotSet.has(id));
          const labelTargets = st.selectedTimelineKeys
            .filter((k) => k.startsWith('label:'))
            .map((k) => k.slice(6))
            .filter((id) => validLabelSet.has(id));
          if (lotTargets.length > 0 || labelTargets.length > 0) {
            e.preventDefault();
            if (labelTargets.length > 0) st.removeLabels(labelTargets);
            if (lotTargets.length > 0) st.removeLots(lotTargets);
            st.setSelectedTimelineKeys([]);
            const total = lotTargets.length + labelTargets.length;
            setStatusBanner(`Deleted ${total} selected track${total === 1 ? '' : 's'} (Ctrl+Z to undo)`);
            return;
          }
        }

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

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        const st = useProjectStore.getState();
        if (st.project.lots.length > 0 || st.project.labels.length > 0) {
          e.preventDefault();
          const count = st.selectAllTimelineTracks();
          if (count > 0) {
            setStatusBanner(
              `Selected all ${count} visible timeline track${count === 1 ? '' : 's'} (press [ or ] to set In/Out to playhead)`
            );
          }
          return;
        }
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

          // Batch trim ALL selected timeline tracks (Shift+Click / Ctrl+Click / Ctrl+A) in one atomic undoable step!
          const validLotSet = new Set(st.project.lots.map((l) => l.id));
          const validLabelSet = new Set(st.project.labels.map((lb) => lb.id));
          const validTimelineKeys = st.selectedTimelineKeys.filter(
            (k) =>
              (k.startsWith('lot:') && validLotSet.has(k.slice(4))) ||
              (k.startsWith('label:') && validLabelSet.has(k.slice(6)))
          );
          if (validTimelineKeys.length > 1) {
            const count = st.trimTimelineKeysInOut(
              validTimelineKeys,
              isIn ? 'in' : 'out',
              f,
              maxF
            );
            if (count > 0) {
              setStatusBanner(
                `Set ${isIn ? 'In' : 'Out'} -> F${f} on ${count} selected tracks`
              );
            }
            return;
          }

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

  const enqueueAddedClips = (
    binId: string,
    videoPaths: string[],
    activateFirst = true
  ) => {
    if (videoPaths.length === 0) return;
    const { addedClips, activatedClipId } = addClipsToBin(binId, videoPaths, activateFirst);
    if (addedClips.length > 0) {
      clipQueueService.enqueueClips(
        addedClips.map((c) => ({ binId, clipId: c.id })),
        { prioritizeFirst: true, autoTrack: true, autostartIfActive: true }
      );
      setStatusBanner(
        addedClips.length === 1
          ? `Added "${addedClips[0].name}" — building preview & auto-aligning...`
          : `Added ${addedClips.length} clips — processing active clip first, then ${addedClips.length - 1} in background queue...`
      );
    } else if (activatedClipId) {
      clipQueueService.prioritizeClip(binId, activatedClipId, true);
      setStatusBanner('Clip is already in this KML bin — selected it.');
    }
  };

  const importKmlFiles = async (
    kmlPaths: string[],
    opts: { inheritStyleFromBinId?: string | null; accompanyingVideoPaths?: string[] } = {}
  ) => {
    if (kmlPaths.length === 0) return;
    const { inheritStyleFromBinId = null, accompanyingVideoPaths = [] } = opts;

    let lastCreatedBinId: string | null = null;
    for (let i = 0; i < kmlPaths.length; i++) {
      const kmlPath = kmlPaths[i];
      setStatusBanner(
        `Parsing KML/KMZ (${i + 1}/${kmlPaths.length}) & draping lot polygons onto 3D mountain elevation (DEM)...`
      );
      try {
        const curState = useProjectStore.getState();
        const parsed = await parseKmlFile(
          kmlPath,
          curState.project.mapSettings.demProvider,
          curState.project.mapSettings.mapboxToken
        );
        const outFrame = curState.project.sourceVideo
          ? Math.max(curState.trimEndFrame, curState.project.sourceVideo.frameCount - 1)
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
        const facingYaw = computeCameraFacingYawDeg(
          curState.project.cameraTrack?.frames,
          curState.currentFrame
        );
        const autoLabels: AnimatedLabel[] = kmlPts.map((pt) =>
          buildLabelFromKmlPoint(pt, lots, {
            inFrame,
            outFrame,
            fps: curState.project.sourceVideo?.fps ?? 30,
            facingYawDeg: facingYaw,
          })
        );

        const existingBins = curState.project.kmlBins ?? [];
        const hasRealKmlAlready = existingBins.some(
          (b) => b.kmlSourcePath !== null || b.lots.length > 0
        );
        const defaultStyleSource =
          inheritStyleFromBinId !== undefined
            ? inheritStyleFromBinId
            : hasRealKmlAlready
              ? existingBins.find(
                  (b) =>
                    b.id === curState.project.activeBinId &&
                    (b.kmlSourcePath !== null || b.lots.length > 0)
                )?.id ??
                existingBins.find((b) => b.kmlSourcePath !== null || b.lots.length > 0)?.id ??
                null
              : null;

        const { binId, movedClipIds } = createKmlBin({
          kmlPath,
          origin: parsed.originWgs84,
          lots,
          points: kmlPts,
          autoLabels,
          inheritStyleFromBinId: defaultStyleSource,
          absorbUnassigned: !hasRealKmlAlready && i === 0,
        });
        lastCreatedBinId = binId;

        setStatusBanner(
          `Added KML bin with ${lots.length} lot(s)${autoLabels.length ? ` & ${autoLabels.length} KML label(s)` : ''}${defaultStyleSource ? ' (matched existing project styles)' : ''}.`
        );

        // If Unassigned clips were just adopted into this first KML bin, enqueue them for auto-alignment!
        if (movedClipIds.length > 0) {
          clipQueueService.enqueueClips(
            movedClipIds.map((clipId) => ({ binId, clipId })),
            { prioritizeFirst: true, autoTrack: true, autostartIfActive: true }
          );
        }
      } catch (err) {
        setStatusBanner(`KML Error: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (lastCreatedBinId && accompanyingVideoPaths.length > 0) {
      enqueueAddedClips(lastCreatedBinId, accompanyingVideoPaths, true);
    }
  };

  const handleIncomingVideos = (
    targetBinId: string | null,
    videoPaths: string[],
    droppedDirectlyOnBin: boolean
  ) => {
    if (videoPaths.length === 0) return;
    const st = useProjectStore.getState();
    const bins = st.project.kmlBins ?? [];
    const realKmlBins = bins.filter((b) => b.kmlSourcePath !== null || b.lots.length > 0);
    const onboarded = (() => {
      try {
        return window.localStorage.getItem(BINS_ONBOARDED_KEY) === '1';
      } catch {
        return false;
      }
    })();

    // Show smart KML picker + mini-walkthrough when:
    // 1. No KML exists yet, OR
    // 2. First time dropping/importing videos onto a project with KMLs, OR
    // 3. Dropped onto empty space / viewport when 2+ KML bins exist
    const shouldPrompt =
      realKmlBins.length === 0 ||
      !onboarded ||
      (!droppedDirectlyOnBin && realKmlBins.length > 1);

    if (shouldPrompt) {
      setPendingDrop({
        videoPaths,
        suggestedBinId: targetBinId,
        isFirstTime: !onboarded,
      });
      return;
    }

    const chosenBinId =
      (targetBinId && bins.some((b) => b.id === targetBinId) ? targetBinId : null) ??
      (st.project.activeBinId && realKmlBins.some((b) => b.id === st.project.activeBinId)
        ? st.project.activeBinId
        : realKmlBins[0].id);

    enqueueAddedClips(chosenBinId, videoPaths, true);
  };

  const handleOpenVideos = async (targetBinId?: string | null) => {
    if (!window.lotDesktop) return;
    const paths = await window.lotDesktop.openVideosDialog();
    if (!paths || paths.length === 0) return;
    handleIncomingVideos(
      targetBinId ?? useProjectStore.getState().project.activeBinId ?? null,
      paths,
      Boolean(targetBinId)
    );
  };

  const handleOpenKml = async () => {
    if (!window.lotDesktop) return;
    const kmlPath = await window.lotDesktop.openKmlDialog();
    if (!kmlPath) return;
    const st = useProjectStore.getState();
    const realBins = (st.project.kmlBins ?? []).filter(
      (b) => b.kmlSourcePath !== null || b.lots.length > 0
    );
    const activeRealBin =
      realBins.find((b) => b.id === st.project.activeBinId) ?? realBins[0] ?? null;
    await importKmlFiles([kmlPath], {
      inheritStyleFromBinId: activeRealBin?.id ?? null,
    });
  };

  const handleSelectClip = (binId: string, clipId: string) => {
    selectClip(binId, clipId);
    clipQueueService.prioritizeClip(binId, clipId, true);
  };

  const handleClipMoved = (clipId: string, fromBinId: string, toBinId: string) => {
    const { moved, needsRetrack } = moveClipToBin(clipId, fromBinId, toBinId);
    if (moved) {
      const dstBin = (useProjectStore.getState().project.kmlBins ?? []).find(
        (b) => b.id === toBinId
      );
      setStatusBanner(
        needsRetrack
          ? `Moved clip to "${dstBin?.name ?? 'KML Bin'}" — re-aligning against new KML...`
          : `Moved clip to "${dstBin?.name ?? 'KML Bin'}".`
      );
      if (needsRetrack) {
        clipQueueService.enqueueClips([{ binId: toBinId, clipId }], {
          prioritizeFirst: true,
          autoTrack: true,
          autostartIfActive: true,
        });
      }
    }
  };

  const markBinsOnboardedIfRequested = (rememberDirect: boolean) => {
    if (!rememberDirect) return;
    try {
      window.localStorage.setItem(BINS_ONBOARDED_KEY, '1');
    } catch {
      // Ignore storage errors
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

  const handleSaveProject = async (): Promise<boolean> => {
    if (!window.lotDesktop) return false;
    const st = useProjectStore.getState();
    const target =
      st.projectFilePath || (await window.lotDesktop.saveProjectDialog(`${st.project.name}.lotproj`));
    if (!target) return false;
    const payload: LotProject = st.getSnapshotForSave();
    await window.lotDesktop.writeJsonFile(target, payload);
    setProjectFilePath(target);
    markProjectSaved();
    const totalClips = (payload.kmlBins ?? []).reduce((sum, b) => sum + b.clips.length, 0);
    const totalBins = (payload.kmlBins ?? []).length;
    setStatusBanner(
      `Project saved to ${target} (${totalBins} bin${totalBins === 1 ? '' : 's'}, ${totalClips} clip${totalClips === 1 ? '' : 's'})`
    );
    return true;
  };
  const handleSaveProjectRef = React.useRef(handleSaveProject);
  handleSaveProjectRef.current = handleSaveProject;

  const handleNewProject = () => {
    const st = useProjectStore.getState();
    if (
      st.hasUnsavedChanges &&
      !window.confirm('You have unsaved changes. Start a new blank project and discard them?')
    ) {
      return;
    }
    sessionIdRef.current += 1;
    clipQueueService.invalidateSession();
    resetProject();
    setPendingDrop(null);
    setExportOpen(false);
    setStatusBanner(null);
  };
  const handleNewProjectRef = React.useRef(handleNewProject);
  handleNewProjectRef.current = handleNewProject;

  const handleOpenProject = async () => {
    if (!window.lotDesktop) return;
    const st = useProjectStore.getState();
    if (
      st.hasUnsavedChanges &&
      !window.confirm('You have unsaved changes. Open another project and discard them?')
    ) {
      return;
    }
    const file = await window.lotDesktop.openProjectDialog();
    if (!file) return;
    const sid = ++sessionIdRef.current;
    clipQueueService.invalidateSession();
    const loaded = (await window.lotDesktop.readJsonFile(file)) as LotProject;
    setProject(loaded, file);
    clipQueueService.hydrateOpenedProject();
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

  const hasAnyTrackedClip = Boolean(
    (project.sourceVideo && project.cameraTrack?.frames?.length) ||
      (project.kmlBins ?? []).some((b) =>
        b.clips.some((c) => Boolean(c.sourceVideo && c.cameraTrack?.frames?.length))
      )
  );

  return (
    <div
      className="h-screen w-screen flex flex-col bg-[#0e1015] text-slate-100 overflow-hidden"
      onDragOver={(e) => {
        e.preventDefault();
      }}
      onDrop={(e) => {
        e.preventDefault();
      }}
    >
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
            disabled={!engineOnline}
            onClick={() => handleOpenVideos()}
            className={`relative overflow-hidden flex items-center gap-1.5 px-3 py-1.5 rounded border font-medium transition ${
              proxyLoading
                ? 'bg-sky-950/70 border-sky-500/60 text-sky-100'
                : 'bg-surface border-border hover:bg-slate-700 disabled:opacity-40'
            }`}
            title="Import one or more drone video clips (or drag & drop from Explorer/Finder)"
          >
            {proxyLoading && (
              <span
                style={{ width: `${Math.round(proxyProgress * 100)}%` }}
                className="absolute inset-y-0 left-0 bg-sky-500/35 transition-all duration-200 pointer-events-none"
              />
            )}
            <Film className="w-3.5 h-3.5 text-sky-400 relative z-10" />
            <span className="relative z-10">
              {proxyLoading ? `Proxy ${Math.round(proxyProgress * 100)}%` : '1. Load Videos'}
            </span>
          </button>

          <button
            disabled={!engineOnline}
            onClick={handleOpenKml}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-surface border border-border hover:bg-slate-700 disabled:opacity-40 font-medium"
            title="Load a KML or KMZ lot boundary file as a new bin in this project"
          >
            <MapPin className="w-3.5 h-3.5 text-emerald-400" />
            2. Add KML/KMZ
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
            disabled={!hasAnyTrackedClip}
            onClick={() => setExportOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-red-600 hover:bg-red-500 disabled:bg-slate-700 disabled:text-slate-400 text-white font-semibold"
            title="Export Alpha .mov, Baked Preview .mp4, PNG Sequence, or Batch Queue"
          >
            <Download className="w-3.5 h-3.5" />
            4. Export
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
            onClick={() => void handleSaveProject()}
            className={`relative p-1.5 rounded border transition ${
              hasUnsavedChanges
                ? 'bg-amber-500/15 border-amber-400/60 hover:bg-amber-500/25 text-amber-200'
                : 'bg-surface border-border hover:bg-slate-700 text-slate-300'
            }`}
            title={hasUnsavedChanges ? 'Save .lotproj (unsaved changes · Ctrl+S)' : 'Save .lotproj (Ctrl+S)'}
          >
            <Save className="w-4 h-4" />
            {hasUnsavedChanges && (
              <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-amber-400 ring-2 ring-[#14171d]" />
            )}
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
            title="Help, Disclaimers, Licenses & Shortcuts (?)"
          >
            <HelpCircle className="w-4 h-4" />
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

      {/* Main Split Workspace: [Left Media Bin + Center Viewport over Full-Width Timeline] + [Right Inspector] */}
      <div className="flex-1 flex min-h-0">
        <div className="flex-1 flex flex-col min-w-0">
          <div className="flex-1 flex min-h-0">
            {binOpen ? (
              <>
                <MediaBinPanel
                  width={binWidth}
                  engineOnline={engineOnline}
                  onImportVideos={handleIncomingVideos}
                  onImportKmlPaths={(kmlPaths, videoPaths) => {
                    void importKmlFiles(kmlPaths, { accompanyingVideoPaths: videoPaths });
                  }}
                  onBrowseVideos={(targetBinId) => {
                    void handleOpenVideos(targetBinId);
                  }}
                  onBrowseKml={() => {
                    void handleOpenKml();
                  }}
                  onSelectClip={handleSelectClip}
                  onClipMoved={handleClipMoved}
                  onExportSelected={() => setExportOpen(true)}
                />
                {/* Draggable Vertical Splitter Handle + Hover Collapse Arrow for Left Media Bin */}
                <div
                  onPointerDown={handleStartBinResize}
                  title="Drag left/right to resize Media Bins (click arrow to collapse)"
                  className="relative w-2 shrink-0 bg-[#14171d] hover:bg-emerald-500/45 active:bg-emerald-500/80 border-r border-border cursor-col-resize transition-colors flex items-center justify-center group z-20"
                >
                  <div className="w-0.5 h-10 rounded-full bg-slate-600 group-hover:opacity-0 transition-opacity" />
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      setBinOpen(false);
                    }}
                    title="Hide Media Bins"
                    className="absolute left-1/2 -translate-x-1/2 w-5 h-10 rounded-md bg-[#181d28] border border-emerald-400/65 hover:bg-emerald-600 hover:border-emerald-300 text-slate-200 hover:text-white shadow-lg flex items-center justify-center opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                </div>
              </>
            ) : (
              /* Slim Hover Strip to Expand Collapsed Left Media Bin */
              <div
                onClick={() => setBinOpen(true)}
                title="Show Media Bins"
                className="relative w-2 shrink-0 bg-[#12151c] hover:bg-emerald-500/20 border-r border-border/60 transition-colors flex items-center justify-center group z-20 cursor-pointer"
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setBinOpen(true);
                  }}
                  title="Show Media Bins"
                  className="absolute left-0 w-5 h-11 rounded-r-md bg-[#181d28]/95 border border-l-0 border-slate-600/80 group-hover:border-emerald-400/70 group-hover:bg-emerald-600 text-slate-300 group-hover:text-white shadow-lg flex items-center justify-center opacity-20 group-hover:opacity-100 focus:opacity-100 transition-all cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Center Viewport with Drag-and-Drop Overlay Support */}
            <div
              className={`flex-1 flex min-w-0 min-h-0 relative ${
                viewportDragOver ? 'ring-2 ring-inset ring-emerald-400/80' : ''
              }`}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes('Files')) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'copy';
                  setViewportDragOver(true);
                }
              }}
              onDragLeave={(e) => {
                if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                setViewportDragOver(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setViewportDragOver(false);
                if (!engineOnline) return;
                const { videoPaths, kmlPaths } = extractDroppedPaths(e.dataTransfer);
                if (kmlPaths.length > 0) {
                  void importKmlFiles(kmlPaths, { accompanyingVideoPaths: videoPaths });
                } else if (videoPaths.length > 0) {
                  handleIncomingVideos(project.activeBinId ?? null, videoPaths, false);
                }
              }}
            >
              <VideoViewport />
              {viewportDragOver && (
                <div className="absolute inset-3 z-40 pointer-events-none rounded-xl border-2 border-dashed border-emerald-400 bg-emerald-950/55 backdrop-blur-[1px] flex items-center justify-center">
                  <div className="px-4 py-2.5 rounded-lg bg-[#12151c]/95 border border-emerald-400/60 text-emerald-100 text-xs font-semibold shadow-xl">
                    Drop drone video(s) or KML/KMZ files to import into project
                  </div>
                </div>
              )}
            </div>
          </div>

          <TimelineBar />
        </div>

        {/* Draggable Vertical Splitter Handle + Hover Collapse/Expand Arrow for Right Inspector */}
        {sidebarOpen ? (
          <div
            onPointerDown={handleStartSidebarResize}
            title="Drag left/right to resize Inspector & Satellite Map (click arrow to collapse)"
            className="relative w-2 shrink-0 bg-[#14171d] hover:bg-red-500/45 active:bg-red-500/80 border-l border-border cursor-col-resize transition-colors flex items-center justify-center group z-20"
          >
            <div className="w-0.5 h-10 rounded-full bg-slate-600 group-hover:opacity-0 transition-opacity" />
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setSidebarOpen(false);
              }}
              title="Hide Right Inspector"
              className="absolute left-1/2 -translate-x-1/2 w-5 h-10 rounded-md bg-[#181d28] border border-red-400/65 hover:bg-red-600 hover:border-red-300 text-slate-200 hover:text-white shadow-lg flex items-center justify-center opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <div
            onClick={() => setSidebarOpen(true)}
            title="Show Right Inspector"
            className="relative w-2 shrink-0 bg-[#12151c] hover:bg-red-500/20 border-l border-border/60 transition-colors flex items-center justify-center group z-20 cursor-pointer"
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setSidebarOpen(true);
              }}
              title="Show Right Inspector"
              className="absolute right-0 w-5 h-11 rounded-l-md bg-[#181d28]/95 border border-r-0 border-slate-600/80 group-hover:border-red-400/70 group-hover:bg-red-600 text-slate-300 group-hover:text-white shadow-lg flex items-center justify-center opacity-20 group-hover:opacity-100 focus:opacity-100 transition-all cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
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

      <ImportDropModal
        pending={pendingDrop}
        bins={project.kmlBins ?? []}
        activeBinId={project.activeBinId ?? null}
        onCancel={() => setPendingDrop(null)}
        onAssignExistingBin={(binId, rememberDirect) => {
          if (!pendingDrop) return;
          markBinsOnboardedIfRequested(rememberDirect);
          const paths = pendingDrop.videoPaths;
          setPendingDrop(null);
          enqueueAddedClips(binId, paths, true);
        }}
        onLoadNewKml={async (inheritStyleFromBinId, rememberDirect) => {
          if (!pendingDrop || !window.lotDesktop) return;
          const kmlPath = await window.lotDesktop.openKmlDialog();
          if (!kmlPath) return;
          markBinsOnboardedIfRequested(rememberDirect);
          const paths = pendingDrop.videoPaths;
          setPendingDrop(null);
          await importKmlFiles([kmlPath], {
            inheritStyleFromBinId,
            accompanyingVideoPaths: paths,
          });
        }}
        onAssignUnassigned={(rememberDirect) => {
          if (!pendingDrop) return;
          markBinsOnboardedIfRequested(rememberDirect);
          const paths = pendingDrop.videoPaths;
          setPendingDrop(null);
          const unBinId = ensureUnassignedBin();
          enqueueAddedClips(unBinId, paths, true);
        }}
      />
      <ExportDialog open={exportOpen} onClose={() => setExportOpen(false)} />
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <HelpModal open={helpOpen} onClose={() => setHelpOpen(false)} />
    </div>
  );
};
