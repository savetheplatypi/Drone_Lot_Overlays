import { create } from 'zustand';
import type {
  AnimatedLabel,
  CameraTrackData,
  KmlBin,
  KmlPointFeature,
  LandmarkCorrespondence,
  LotFeature,
  LotProject,
  ManualNudge,
  MapProviderSettings,
  ProjectClip,
  SourceVideoMeta,
  Wgs84Origin,
} from '@shared/schema/project.schema';
import type { TerrainHeightGrid } from '../three/TerrainMeshLayer';
import { computeCameraFacingYawDeg } from '../utils/kmlLabels';
import {
  applyStyleTemplateToLotsAndLabels,
  buildDefaultClipOverrides,
  createEmptyClip,
  ensureProjectBins,
  extractBinStyleTemplate,
  fileStemFromPath,
  flushActiveIntoBins,
  makeBinId,
  materializeClipFromBin,
  normalizePathKey,
  UNASSIGNED_BIN_NAME,
  type ClipRuntimeState,
} from '../utils/projectBins';

export interface LotStyleClipboard {
  style: LotFeature['style'];
  animationPreset: LotFeature['animation']['preset'];
  transitionFrames: number;
}

export interface LabelStyleClipboard {
  mode: AnimatedLabel['mode'];
  fontFamily: string;
  fontWeight: number;
  fontItalic: boolean;
  fontSize: number;
  fontColor: string;
  accentColor: string;
  dotColor: string;
  scale: number;
  autoScaleByDistance?: boolean;
  rotationDeg: number;
  pitchDeg?: number;
  rollDeg?: number;
  clampToGround?: boolean;
  hoverHeightZ: number;
  animationPreset: AnimatedLabel['animation']['preset'];
  transitionFrames: number;
}

const DEFAULT_MAP_SETTINGS: MapProviderSettings = {
  satelliteProvider: 'esri',
  demProvider: 'usgs_3dep_and_terrarium',
};

const DEFAULT_NUDGE: ManualNudge = {
  offsetEnu: [0, 0, 0],
  rotationDeg: [0, 0, 0],
  scale: 1.0,
};

function createEmptyProject(): LotProject {
  return {
    version: '1.1',
    name: 'Untitled Lot Project',
    cameraMode: 'tracked_video',
    originWgs84: null,
    kmlSourcePath: null,
    sourceVideo: null,
    cameraTrack: null,
    lots: [],
    labels: [],
    timelineOrder: [],
    kmlBins: [],
    activeBinId: null,
    activeClipId: null,
    mapSettings: { ...DEFAULT_MAP_SETTINGS },
  };
}

function defaultClipRuntime(): ClipRuntimeState {
  return {
    proxyVideoPath: null,
    thumbnailUrl: null,
    phase: 'idle',
    progress: 0,
    message: '',
    error: null,
  };
}

/**
 * Compute the canonical unified top-to-bottom timeline order mixing Lots & Labels freely.
 * Each entry is `"lot:<id>"` or `"label:<id>"`.
 */
export function getUnifiedTimelineOrder(project: LotProject): string[] {
  const validLotKeys = new Set(project.lots.map((l) => `lot:${l.id}`));
  const validLabelKeys = new Set(project.labels.map((lb) => `label:${lb.id}`));
  const out: string[] = [];
  const seen = new Set<string>();

  for (const key of project.timelineOrder ?? []) {
    if ((validLotKeys.has(key) || validLabelKeys.has(key)) && !seen.has(key)) {
      out.push(key);
      seen.add(key);
    }
  }
  for (const l of project.lots) {
    const k = `lot:${l.id}`;
    if (!seen.has(k)) {
      out.push(k);
      seen.add(k);
    }
  }
  for (const lb of project.labels) {
    const k = `label:${lb.id}`;
    if (!seen.has(k)) {
      out.push(k);
      seen.add(k);
    }
  }
  return out;
}

export interface PendingLandmarkPick {
  lat: number;
  lon: number;
}

export interface AppState {
  project: LotProject;
  undoStack: LotProject[];
  redoStack: LotProject[];
  projectFilePath: string | null;
  hasUnsavedChanges: boolean;
  cleanStateNonce: number;
  proxyVideoPath: string | null;
  proxyLoading: boolean;
  proxyProgress: number;
  proxyMessage: string;
  activeTrackJobId: string | null;
  currentFrame: number;
  /** Monotonic counter bumped only on explicit user scrub/step (not playback ticks) */
  seekNonce: number;
  isPlaying: boolean;
  trimStartFrame: number;
  trimEndFrame: number;
  /** When non-null, timeline & playback are cropped/trimmed to [start, end] ("Trim Comp to Work Area") */
  trimmedViewRange: { start: number; end: number } | null;
  selectedLotId: string | null;
  selectedLotIds: string[];
  selectedLabelId: string | null;
  selectedLabelIds: string[];
  /** Unified multi-selected timeline keys ("lot:<id>" | "label:<id>") for Shift/Ctrl/Ctrl+A + [ / ] batch trim */
  selectedTimelineKeys: string[];
  /** Multi-selected clip IDs in the Left Media Bin (for Batch Export, Move, or Remove) */
  selectedClipIds: string[];
  /** Which timeline target I/O keyboard shortcuts trim: 'work_range' | 'lot' | 'label' */
  timelineFocus: 'work_range' | 'lot' | 'label';
  /** When set, the next click on the video viewport completes this satellite<->video landmark pair */
  pendingLandmark: PendingLandmarkPick | null;
  /** Right-hand sidebar active tab */
  inspectorTab: 'align' | 'lots' | 'labels';
  /** Tracking job status banner */
  trackProgress: { active: boolean; progress: number; message: string; error?: string | null };
  /** Loaded custom/system fonts */
  availableFonts: string[];
  /** Copied lot style clipboard for 1-click Copy Style / Paste Style */
  copiedLotStyle: LotStyleClipboard | null;
  /** Original KML lots snapshot for instant 1-click Restore KML */
  kmlLotsBackup: LotFeature[];
  /** Copied label style clipboard for 1-click Copy Style / Paste Style */
  copiedLabelStyle: LabelStyleClipboard | null;
  /** Shared 3D DEM heightfield grid for terrain depth occlusion & interior lot draping */
  terrainGrid: TerrainHeightGrid | null;
  /** Per-bin cached 3D DEM heightfield grids so switching KML bins & batch export are instant */
  terrainGridByBin: Record<string, TerrainHeightGrid>;
  /** Non-serialized per-clip runtime state (proxies, thumbnails, queue phase & progress) */
  clipRuntime: Record<string, ClipRuntimeState>;

  // Actions
  setProject: (proj: LotProject, filePath?: string | null) => void;
  resetProject: () => void;
  getSnapshotForSave: () => LotProject;
  markProjectSaved: () => void;
  setHasUnsavedChanges: (dirty: boolean) => void;
  setProjectFilePath: (filePath: string | null) => void;

  // Multi-KML Bins & Multi-Clip Management
  createKmlBin: (opts: {
    kmlPath: string;
    origin: Wgs84Origin;
    lots: LotFeature[];
    points?: KmlPointFeature[];
    autoLabels?: AnimatedLabel[];
    inheritStyleFromBinId?: string | null;
    absorbUnassigned?: boolean;
  }) => { binId: string; movedClipIds: string[] };
  ensureUnassignedBin: () => string;
  addClipsToBin: (
    binId: string,
    videoPaths: string[],
    activateFirst?: boolean
  ) => { addedClips: ProjectClip[]; activatedClipId: string | null };
  selectBin: (binId: string) => void;
  selectClip: (binId: string, clipId: string) => void;
  setSelectedClipIds: (ids: string[]) => void;
  moveClipToBin: (
    clipId: string,
    fromBinId: string,
    toBinId: string
  ) => { moved: boolean; needsRetrack: boolean };
  removeClip: (binId: string, clipId: string) => void;
  removeClips: (clipIds: string[]) => void;
  removeKmlBin: (binId: string) => void;
  renameKmlBin: (binId: string, name: string) => void;
  applyBinStylesToBin: (sourceBinId: string, targetBinId: string) => void;
  setClipRuntime: (clipId: string, patch: Partial<ClipRuntimeState>) => void;
  updateClipMetadata: (binId: string, clipId: string, meta: SourceVideoMeta) => void;
  updateClipCameraTrack: (
    binId: string,
    clipId: string,
    track: CameraTrackData,
    jobId?: string | null,
    originOverride?: Wgs84Origin | null
  ) => void;
  setTerrainGridForBin: (binId: string, grid: TerrainHeightGrid | null) => void;
  setTimelineFocus: (focus: 'work_range' | 'lot' | 'label') => void;
  setSourceVideo: (meta: SourceVideoMeta, proxyPath?: string | null) => void;
  setProxyVideoPath: (proxyPath: string | null) => void;
  setProxyLoading: (loading: boolean) => void;
  setProxyProgress: (progress: number, message?: string) => void;
  setKmlData: (
    kmlPath: string,
    origin: Wgs84Origin,
    lots: LotFeature[],
    points?: KmlPointFeature[],
    autoLabels?: AnimatedLabel[]
  ) => void;
  setKmlPoints: (points: KmlPointFeature[]) => void;
  setCameraTrack: (track: CameraTrackData, jobId?: string | null, originOverride?: Wgs84Origin | null) => void;
  setCurrentFrame: (frame: number, isUserSeek?: boolean) => void;
  setIsPlaying: (playing: boolean) => void;
  setTrimRange: (start: number, end: number) => void;
  trimCompToWorkArea: () => void;
  releaseTrimmedComp: () => void;
  setInspectorTab: (tab: 'align' | 'lots' | 'labels') => void;
  setTrackProgress: (p: { active: boolean; progress: number; message: string; error?: string | null }) => void;

  // Lots
  selectLot: (id: string | null, preserveMulti?: boolean) => void;
  setSelectedLotIds: (ids: string[]) => void;
  updateLot: (id: string, patch: Partial<LotFeature>) => void;
  setLotsVisibility: (ids: string[], visible: boolean) => void;
  updateLotStyle: (id: string, patch: Partial<LotFeature['style']>) => void;
  updateLotAnimation: (id: string, patch: Partial<LotFeature['animation']>) => void;
  copyLotStyle: (id: string) => void;
  pasteLotStyle: (idOrIds: string | string[]) => void;
  removeLots: (ids: string[]) => void;
  restoreKmlLots: (fallbackLots?: LotFeature[]) => void;
  moveLotOrder: (id: string, direction: 'up' | 'down') => void;

  // Labels
  selectLabel: (id: string | null, preserveMulti?: boolean) => void;
  setSelectedLabelIds: (ids: string[]) => void;
  addLabel: (label: AnimatedLabel) => void;
  duplicateLabel: (id: string) => void;
  copyLabelStyle: (id: string) => void;
  pasteLabelStyle: (idOrIds: string | string[]) => void;
  updateLabel: (id: string, patch: Partial<AnimatedLabel>) => void;
  setLabelsVisibility: (ids: string[], visible: boolean) => void;
  updateLabelAnimation: (id: string, patch: Partial<AnimatedLabel['animation']>) => void;
  removeLabel: (id: string) => void;
  removeLabels: (ids: string[]) => void;
  moveLabelOrder: (id: string, direction: 'up' | 'down') => void;
  /** Unified move up/down mixing lots and labels freely ("lot:<id>" | "label:<id>") */
  moveTimelineItem: (key: string, direction: 'up' | 'down') => void;
  /** Reorder a timeline item directly to a target visible index (for drag-and-drop stacking) */
  reorderTimelineItem: (key: string, targetVisibleIndex: number) => void;
  setSelectedTimelineKeys: (keys: string[]) => void;
  selectAllTimelineTracks: () => number;
  trimTimelineKeysInOut: (
    keys: string[],
    edge: 'in' | 'out',
    frame: number,
    maxFrame: number
  ) => number;

  // Alignment & Nudge
  setPendingLandmark: (pt: PendingLandmarkPick | null) => void;
  addLandmark: (lm: LandmarkCorrespondence) => void;
  updateLandmark: (id: string, patch: Partial<LandmarkCorrespondence>) => void;
  setLandmarks: (lms: LandmarkCorrespondence[]) => void;
  removeLandmark: (id: string) => void;
  clearLandmarks: () => void;
  updateManualNudge: (patch: Partial<ManualNudge>) => void;
  resetManualNudge: () => void;
  setTrackSmoothing: (strength: number) => void;
  setFocalLengthMmEq: (mmEq: number) => void;
  setTerrainGrid: (grid: TerrainHeightGrid | null) => void;
  /** Monotonic trigger to request auto-solving alignment after dragging a landmark pin */
  pinAutoSolveNonce: number;
  requestPinAutoSolve: () => void;

  // Undo / Redo (Ctrl+Z / Ctrl+Y)
  pushUndoSnapshot: () => void;
  undo: () => void;
  redo: () => void;

  // Settings & Fonts
  updateMapSettings: (patch: Partial<MapProviderSettings>) => void;
  setAvailableFonts: (fonts: string[]) => void;
  addAvailableFont: (family: string) => void;
}

export const useProjectStore = create<AppState>((set, get) => ({
  project: createEmptyProject(),
  undoStack: [],
  redoStack: [],
  projectFilePath: null,
  hasUnsavedChanges: false,
  cleanStateNonce: 0,
  proxyVideoPath: null,
  proxyLoading: false,
  proxyProgress: 0,
  proxyMessage: '',
  activeTrackJobId: null,
  currentFrame: 0,
  seekNonce: 0,
  isPlaying: false,
  trimStartFrame: 0,
  trimEndFrame: 300,
  trimmedViewRange: null,
  selectedLotId: null,
  selectedLotIds: [],
  selectedLabelId: null,
  selectedLabelIds: [],
  selectedTimelineKeys: [],
  selectedClipIds: [],
  timelineFocus: 'work_range',
  pendingLandmark: null,
  pinAutoSolveNonce: 0,
  inspectorTab: 'align',
  trackProgress: { active: false, progress: 0, message: '' },
  availableFonts: ['Georgia', 'Times New Roman', 'Garamond', 'Segoe UI', 'Arial', 'Helvetica Neue'],
  copiedLotStyle: null,
  kmlLotsBackup: [],
  copiedLabelStyle: null,
  terrainGrid: null,
  terrainGridByBin: {},
  clipRuntime: {},

  setProject: (rawProj, filePath = null) =>
    set((s) => {
      const proj = ensureProjectBins(rawProj);
      const maxF = proj.sourceVideo ? Math.max(1, proj.sourceVideo.frameCount - 1) : 300;
      const restoredFrame = Math.max(0, Math.min(maxF, Math.round(proj.savedFrame ?? 0)));
      const restoredIn = Math.max(0, Math.min(maxF - 1, Math.round(proj.savedTrimStartFrame ?? 0)));
      const restoredOut = Math.max(
        restoredIn + 1,
        Math.min(maxF, Math.round(proj.savedTrimEndFrame ?? maxF))
      );
      const rawTrimView = proj.savedTrimmedViewRange;
      const restoredTrimView =
        rawTrimView &&
        Number.isFinite(rawTrimView.start) &&
        Number.isFinite(rawTrimView.end) &&
        rawTrimView.end > rawTrimView.start
          ? {
              start: Math.max(0, Math.min(maxF - 1, Math.round(rawTrimView.start))),
              end: Math.max(1, Math.min(maxF, Math.round(rawTrimView.end))),
            }
          : null;
      const clampedFrame = restoredTrimView
        ? Math.max(restoredTrimView.start, Math.min(restoredTrimView.end, restoredFrame))
        : restoredFrame;
      const firstLotId = proj.lots[0]?.id ?? null;
      const firstLabelId = proj.labels[0]?.id ?? null;
      const activeBin = (proj.kmlBins ?? []).find((b) => b.id === proj.activeBinId) ?? null;

      // Seed initial clipRuntime statuses for all clips in the opened project
      const nextRuntime: Record<string, ClipRuntimeState> = {};
      for (const b of proj.kmlBins ?? []) {
        for (const c of b.clips) {
          const tracked = Boolean(c.cameraTrack && c.cameraTrack.frames.length > 0);
          nextRuntime[c.id] = {
            proxyVideoPath: null,
            thumbnailUrl: null,
            phase: tracked ? 'ready' : c.sourceVideo ? 'needs_track' : 'idle',
            progress: tracked ? 1 : 0,
            message: tracked ? 'Tracked' : '',
            error: null,
          };
        }
      }

      return {
        project: proj,
        undoStack: [],
        redoStack: [],
        projectFilePath: filePath,
        hasUnsavedChanges: false,
        cleanStateNonce: s.cleanStateNonce + 1,
        proxyVideoPath: null,
        proxyLoading: false,
        proxyProgress: 0,
        proxyMessage: '',
        trackProgress: { active: false, progress: 0, message: '' },
        currentFrame: clampedFrame,
        seekNonce: s.seekNonce + 1,
        isPlaying: false,
        trimStartFrame: restoredIn,
        trimEndFrame: restoredOut,
        trimmedViewRange:
          restoredTrimView && restoredTrimView.end > restoredTrimView.start
            ? restoredTrimView
            : null,
        selectedLotId: firstLotId,
        selectedLotIds: firstLotId ? [firstLotId] : [],
        selectedLabelId: firstLabelId,
        selectedLabelIds: firstLabelId ? [firstLabelId] : [],
        selectedTimelineKeys: firstLabelId
          ? [`label:${firstLabelId}`]
          : firstLotId
            ? [`lot:${firstLotId}`]
            : [],
        selectedClipIds: proj.activeClipId ? [proj.activeClipId] : [],
        kmlLotsBackup: activeBin?.kmlLotsBackup ?? [],
        terrainGrid: null,
        terrainGridByBin: {},
        clipRuntime: nextRuntime,
        timelineFocus: 'work_range',
      };
    }),
  resetProject: () =>
    set((s) => ({
      project: {
        ...createEmptyProject(),
        mapSettings: { ...s.project.mapSettings },
      },
      undoStack: [],
      redoStack: [],
      projectFilePath: null,
      hasUnsavedChanges: false,
      cleanStateNonce: s.cleanStateNonce + 1,
      proxyVideoPath: null,
      proxyLoading: false,
      proxyProgress: 0,
      proxyMessage: '',
      activeTrackJobId: null,
      currentFrame: 0,
      seekNonce: s.seekNonce + 1,
      isPlaying: false,
      trimStartFrame: 0,
      trimEndFrame: 300,
      trimmedViewRange: null,
      selectedLotId: null,
      selectedLotIds: [],
      selectedLabelId: null,
      selectedLabelIds: [],
      selectedTimelineKeys: [],
      selectedClipIds: [],
      timelineFocus: 'work_range',
      pendingLandmark: null,
      inspectorTab: 'align',
      trackProgress: { active: false, progress: 0, message: '' },
      kmlLotsBackup: [],
      terrainGrid: null,
      terrainGridByBin: {},
      clipRuntime: {},
    })),
  getSnapshotForSave: () => {
    const s = get();
    const flushed = flushActiveIntoBins(s.project, {
      currentFrame: s.currentFrame,
      trimStartFrame: s.trimStartFrame,
      trimEndFrame: s.trimEndFrame,
      trimmedViewRange: s.trimmedViewRange,
      kmlLotsBackup: s.kmlLotsBackup,
    });
    return {
      ...flushed,
      version: '1.1',
      savedFrame: s.currentFrame,
      savedTrimStartFrame: s.trimStartFrame,
      savedTrimEndFrame: s.trimEndFrame,
      savedTrimmedViewRange: s.trimmedViewRange,
    };
  },
  markProjectSaved: () =>
    set((s) => ({
      hasUnsavedChanges: false,
      cleanStateNonce: s.cleanStateNonce + 1,
    })),
  setHasUnsavedChanges: (dirty) => set({ hasUnsavedChanges: dirty }),
  setProjectFilePath: (filePath) => set({ projectFilePath: filePath }),

  createKmlBin: ({
    kmlPath,
    origin,
    lots,
    points = [],
    autoLabels = [],
    inheritStyleFromBinId = null,
    absorbUnassigned = false,
  }) => {
    const binId = makeBinId();
    let movedClipIds: string[] = [];

    set((s) => {
      const flushed = flushActiveIntoBins(s.project, {
        currentFrame: s.currentFrame,
        trimStartFrame: s.trimStartFrame,
        trimEndFrame: s.trimEndFrame,
        trimmedViewRange: s.trimmedViewRange,
        kmlLotsBackup: s.kmlLotsBackup,
      });
      const existingBins = [...(flushed.kmlBins ?? [])];

      // Optional cross-KML style inheritance from an existing KML bin
      let finalLots = lots;
      let finalLabels = autoLabels;
      if (inheritStyleFromBinId) {
        const srcBin = existingBins.find((b) => b.id === inheritStyleFromBinId);
        if (srcBin) {
          const tpl = extractBinStyleTemplate(srcBin);
          const styled = applyStyleTemplateToLotsAndLabels(lots, autoLabels, tpl);
          finalLots = styled.lots;
          finalLabels = styled.labels;
        }
      }

      // Optionally absorb clips from the temporary "Unassigned" bin (when user loaded video first, then KML)
      let adoptedClips: ProjectClip[] = [];
      let nextBins = existingBins;
      if (absorbUnassigned) {
        const unIdx = existingBins.findIndex(
          (b) => b.kmlSourcePath === null && b.lots.length === 0
        );
        if (unIdx >= 0) {
          const unBin = existingBins[unIdx];
          adoptedClips = unBin.clips.map((c) => {
            const maxF = c.sourceVideo ? Math.max(1, c.sourceVideo.frameCount - 1) : 300;
            const defaults = buildDefaultClipOverrides(finalLots, finalLabels, maxF);
            return {
              ...c,
              lotOverrides: defaults.lotOverrides,
              labelOverrides: defaults.labelOverrides,
              timelineOrder: [
                ...finalLabels.map((lb) => `label:${lb.id}`),
                ...finalLots.map((l) => `lot:${l.id}`),
              ],
            };
          });
          movedClipIds = adoptedClips.map((c) => c.id);
          nextBins = existingBins.filter((_, i) => i !== unIdx);
        }
      }

      const newBin: KmlBin = {
        id: binId,
        name: fileStemFromPath(kmlPath) || 'KML Lot Group',
        kmlSourcePath: kmlPath,
        originWgs84: origin,
        lots: finalLots,
        labels: finalLabels,
        kmlPoints: points,
        kmlLotsBackup: finalLots.map((l) => ({
          ...l,
          style: { ...l.style },
          animation: { ...l.animation },
        })),
        clips: adoptedClips,
      };
      nextBins = [...nextBins, newBin];

      const activeClip =
        adoptedClips.find((c) => c.id === flushed.activeClipId) ?? adoptedClips[0] ?? null;
      const mat = materializeClipFromBin(newBin, activeClip);
      const firstVisLot = mat.lots.find((l) => l.visible) ?? mat.lots[0] ?? null;
      const firstVisLabel = mat.labels.find((lb) => lb.visible !== false) ?? mat.labels[0] ?? null;
      const activeRt = activeClip ? s.clipRuntime[activeClip.id] : undefined;

      return {
        undoStack: [...s.undoStack.slice(-39), flushed],
        redoStack: [],
        currentFrame: mat.savedFrame,
        seekNonce: s.seekNonce + 1,
        isPlaying: false,
        trimStartFrame: mat.trimStartFrame,
        trimEndFrame: mat.trimEndFrame,
        trimmedViewRange: mat.trimmedViewRange,
        proxyVideoPath: activeRt?.proxyVideoPath ?? null,
        proxyLoading: activeRt?.phase === 'proxying',
        proxyProgress: activeRt?.phase === 'proxying' ? activeRt.progress : 0,
        proxyMessage: activeRt?.phase === 'proxying' ? activeRt.message : '',
        trackProgress:
          activeRt?.phase === 'tracking'
            ? { active: true, progress: activeRt.progress, message: activeRt.message }
            : { active: false, progress: 0, message: '' },
        selectedLotId: firstVisLot?.id ?? null,
        selectedLotIds: firstVisLot ? [firstVisLot.id] : [],
        selectedLabelId: firstVisLabel?.id ?? null,
        selectedLabelIds: firstVisLabel ? [firstVisLabel.id] : [],
        kmlLotsBackup: mat.kmlLotsBackup,
        terrainGrid: s.terrainGridByBin[binId] ?? null,
        project: {
          ...flushed,
          version: '1.1',
          kmlBins: nextBins,
          activeBinId: binId,
          activeClipId: activeClip?.id ?? null,
          originWgs84: mat.originWgs84,
          kmlSourcePath: mat.kmlSourcePath,
          sourceVideo: mat.sourceVideo,
          cameraTrack: mat.cameraTrack,
          lots: mat.lots,
          labels: mat.labels,
          kmlPoints: mat.kmlPoints,
          timelineOrder: mat.timelineOrder,
        },
      };
    });

    return { binId, movedClipIds };
  },

  ensureUnassignedBin: () => {
    const curr = get().project.kmlBins ?? [];
    const existing = curr.find((b) => b.kmlSourcePath === null && b.lots.length === 0);
    if (existing) return existing.id;

    const binId = makeBinId();
    set((s) => {
      const flushed = flushActiveIntoBins(s.project, {
        currentFrame: s.currentFrame,
        trimStartFrame: s.trimStartFrame,
        trimEndFrame: s.trimEndFrame,
        trimmedViewRange: s.trimmedViewRange,
        kmlLotsBackup: s.kmlLotsBackup,
      });
      const newBin: KmlBin = {
        id: binId,
        name: UNASSIGNED_BIN_NAME,
        kmlSourcePath: null,
        originWgs84: null,
        lots: [],
        labels: [],
        kmlPoints: [],
        kmlLotsBackup: [],
        clips: [],
      };
      return {
        project: {
          ...flushed,
          version: '1.1',
          kmlBins: [...(flushed.kmlBins ?? []), newBin],
          activeBinId: flushed.activeBinId ?? binId,
        },
      };
    });
    return binId;
  },

  addClipsToBin: (binId, videoPaths, activateFirst = true) => {
    const addedClips: ProjectClip[] = [];
    let activatedClipId: string | null = null;

    set((s) => {
      const flushed = flushActiveIntoBins(s.project, {
        currentFrame: s.currentFrame,
        trimStartFrame: s.trimStartFrame,
        trimEndFrame: s.trimEndFrame,
        trimmedViewRange: s.trimmedViewRange,
        kmlLotsBackup: s.kmlLotsBackup,
      });
      const bins = [...(flushed.kmlBins ?? [])];
      const bIdx = bins.findIndex((b) => b.id === binId);
      if (bIdx < 0) return s;

      const bin = bins[bIdx];
      const existingPathKeys = new Set(bin.clips.map((c) => normalizePathKey(c.videoPath)));
      const newClips: ProjectClip[] = [];
      let firstMatchedExistingId: string | null = null;

      for (const vp of videoPaths) {
        const key = normalizePathKey(vp);
        if (existingPathKeys.has(key)) {
          if (!firstMatchedExistingId) {
            firstMatchedExistingId =
              bin.clips.find((c) => normalizePathKey(c.videoPath) === key)?.id ?? null;
          }
          continue;
        }
        existingPathKeys.add(key);
        const clip = createEmptyClip(vp);
        const defaults = buildDefaultClipOverrides(bin.lots, bin.labels, 300);
        clip.lotOverrides = defaults.lotOverrides;
        clip.labelOverrides = defaults.labelOverrides;
        clip.timelineOrder = [
          ...bin.labels.map((lb) => `label:${lb.id}`),
          ...bin.lots.map((l) => `lot:${l.id}`),
        ];
        newClips.push(clip);
        addedClips.push(clip);
      }

      const updatedBin: KmlBin = {
        ...bin,
        clips: [...bin.clips, ...newClips],
      };
      bins[bIdx] = updatedBin;

      const nextRuntime = { ...s.clipRuntime };
      for (const c of newClips) {
        nextRuntime[c.id] = {
          ...defaultClipRuntime(),
          phase: 'probing',
          message: 'Queued...',
        };
      }

      const shouldActivate =
        activateFirst || !flushed.activeClipId || flushed.activeBinId !== binId;
      const targetClipId = shouldActivate
        ? newClips[0]?.id ?? firstMatchedExistingId ?? flushed.activeClipId ?? null
        : flushed.activeClipId ?? null;
      const targetBinId = shouldActivate ? binId : flushed.activeBinId ?? binId;
      activatedClipId = targetClipId;

      const activeBin = bins.find((b) => b.id === targetBinId) ?? updatedBin;
      const activeClip = activeBin.clips.find((c) => c.id === targetClipId) ?? null;
      const mat = materializeClipFromBin(activeBin, activeClip);
      const activeRt = activeClip ? nextRuntime[activeClip.id] : undefined;
      const switched =
        targetBinId !== flushed.activeBinId || targetClipId !== flushed.activeClipId;

      return {
        undoStack: newClips.length > 0 ? [...s.undoStack.slice(-39), flushed] : s.undoStack,
        redoStack: newClips.length > 0 ? [] : s.redoStack,
        clipRuntime: nextRuntime,
        currentFrame: switched ? mat.savedFrame : s.currentFrame,
        seekNonce: switched ? s.seekNonce + 1 : s.seekNonce,
        isPlaying: switched ? false : s.isPlaying,
        trimStartFrame: switched ? mat.trimStartFrame : s.trimStartFrame,
        trimEndFrame: switched ? mat.trimEndFrame : s.trimEndFrame,
        trimmedViewRange: switched ? mat.trimmedViewRange : s.trimmedViewRange,
        proxyVideoPath: switched ? (activeRt?.proxyVideoPath ?? null) : s.proxyVideoPath,
        proxyLoading: switched ? activeRt?.phase === 'proxying' : s.proxyLoading,
        proxyProgress: switched && activeRt?.phase === 'proxying' ? activeRt.progress : switched ? 0 : s.proxyProgress,
        proxyMessage: switched && activeRt?.phase === 'proxying' ? activeRt.message : switched ? '' : s.proxyMessage,
        trackProgress: switched
          ? activeRt?.phase === 'tracking'
            ? { active: true, progress: activeRt.progress, message: activeRt.message }
            : { active: false, progress: 0, message: '' }
          : s.trackProgress,
        kmlLotsBackup: mat.kmlLotsBackup,
        terrainGrid: s.terrainGridByBin[activeBin.id] ?? (switched ? null : s.terrainGrid),
        project: {
          ...flushed,
          version: '1.1',
          kmlBins: bins,
          activeBinId: activeBin.id,
          activeClipId: activeClip?.id ?? null,
          originWgs84: mat.originWgs84,
          kmlSourcePath: mat.kmlSourcePath,
          sourceVideo: mat.sourceVideo,
          cameraTrack: mat.cameraTrack,
          lots: mat.lots,
          labels: mat.labels,
          kmlPoints: mat.kmlPoints,
          timelineOrder: mat.timelineOrder,
        },
      };
    });

    return { addedClips, activatedClipId };
  },

  selectBin: (binId) =>
    set((s) => {
      const flushed = flushActiveIntoBins(s.project, {
        currentFrame: s.currentFrame,
        trimStartFrame: s.trimStartFrame,
        trimEndFrame: s.trimEndFrame,
        trimmedViewRange: s.trimmedViewRange,
        kmlLotsBackup: s.kmlLotsBackup,
      });
      const bins = flushed.kmlBins ?? [];
      const targetBin = bins.find((b) => b.id === binId);
      if (!targetBin) return s;
      if (flushed.activeBinId === binId) return s;

      const targetClip = targetBin.clips[0] ?? null;
      const mat = materializeClipFromBin(targetBin, targetClip);
      const rt = targetClip ? s.clipRuntime[targetClip.id] : undefined;
      const firstLot = mat.lots.find((l) => l.visible) ?? mat.lots[0] ?? null;
      const firstLabel = mat.labels.find((lb) => lb.visible !== false) ?? mat.labels[0] ?? null;

      return {
        currentFrame: mat.savedFrame,
        seekNonce: s.seekNonce + 1,
        isPlaying: false,
        trimStartFrame: mat.trimStartFrame,
        trimEndFrame: mat.trimEndFrame,
        trimmedViewRange: mat.trimmedViewRange,
        proxyVideoPath: rt?.proxyVideoPath ?? null,
        proxyLoading: rt?.phase === 'proxying',
        proxyProgress: rt?.phase === 'proxying' ? rt.progress : 0,
        proxyMessage: rt?.phase === 'proxying' ? rt.message : '',
        trackProgress:
          rt?.phase === 'tracking'
            ? { active: true, progress: rt.progress, message: rt.message }
            : { active: false, progress: 0, message: '' },
        selectedLotId: firstLot?.id ?? null,
        selectedLotIds: firstLot ? [firstLot.id] : [],
        selectedLabelId: firstLabel?.id ?? null,
        selectedLabelIds: firstLabel ? [firstLabel.id] : [],
        kmlLotsBackup: mat.kmlLotsBackup,
        terrainGrid: s.terrainGridByBin[binId] ?? null,
        pendingLandmark: null,
        project: {
          ...flushed,
          activeBinId: binId,
          activeClipId: targetClip?.id ?? null,
          originWgs84: mat.originWgs84,
          kmlSourcePath: mat.kmlSourcePath,
          sourceVideo: mat.sourceVideo,
          cameraTrack: mat.cameraTrack,
          lots: mat.lots,
          labels: mat.labels,
          kmlPoints: mat.kmlPoints,
          timelineOrder: mat.timelineOrder,
        },
      };
    }),

  selectClip: (binId, clipId) =>
    set((s) => {
      if (s.project.activeBinId === binId && s.project.activeClipId === clipId) return s;
      const flushed = flushActiveIntoBins(s.project, {
        currentFrame: s.currentFrame,
        trimStartFrame: s.trimStartFrame,
        trimEndFrame: s.trimEndFrame,
        trimmedViewRange: s.trimmedViewRange,
        kmlLotsBackup: s.kmlLotsBackup,
      });
      const bins = flushed.kmlBins ?? [];
      const targetBin = bins.find((b) => b.id === binId);
      const targetClip = targetBin?.clips.find((c) => c.id === clipId) ?? null;
      if (!targetBin || !targetClip) return s;

      const sameBin = flushed.activeBinId === binId;
      const mat = materializeClipFromBin(targetBin, targetClip);
      const rt = s.clipRuntime[clipId];
      const keepLot =
        sameBin && s.selectedLotId && mat.lots.some((l) => l.id === s.selectedLotId)
          ? s.selectedLotId
          : (mat.lots.find((l) => l.visible)?.id ?? mat.lots[0]?.id ?? null);
      const keepLabel =
        sameBin && s.selectedLabelId && mat.labels.some((lb) => lb.id === s.selectedLabelId)
          ? s.selectedLabelId
          : (mat.labels.find((lb) => lb.visible !== false)?.id ?? mat.labels[0]?.id ?? null);

      return {
        currentFrame: mat.savedFrame,
        seekNonce: s.seekNonce + 1,
        isPlaying: false,
        trimStartFrame: mat.trimStartFrame,
        trimEndFrame: mat.trimEndFrame,
        trimmedViewRange: mat.trimmedViewRange,
        proxyVideoPath: rt?.proxyVideoPath ?? null,
        proxyLoading: rt?.phase === 'proxying',
        proxyProgress: rt?.phase === 'proxying' ? rt.progress : 0,
        proxyMessage: rt?.phase === 'proxying' ? rt.message : '',
        trackProgress:
          rt?.phase === 'tracking'
            ? { active: true, progress: rt.progress, message: rt.message }
            : { active: false, progress: 0, message: '' },
        selectedLotId: keepLot,
        selectedLotIds: keepLot ? [keepLot] : [],
        selectedLabelId: keepLabel,
        selectedLabelIds: keepLabel ? [keepLabel] : [],
        selectedTimelineKeys: keepLabel
          ? [`label:${keepLabel}`]
          : keepLot
            ? [`lot:${keepLot}`]
            : [],
        selectedClipIds: [clipId],
        kmlLotsBackup: mat.kmlLotsBackup,
        terrainGrid: sameBin ? s.terrainGrid : (s.terrainGridByBin[binId] ?? null),
        pendingLandmark: null,
        project: {
          ...flushed,
          activeBinId: binId,
          activeClipId: clipId,
          originWgs84: mat.originWgs84,
          kmlSourcePath: mat.kmlSourcePath,
          sourceVideo: mat.sourceVideo,
          cameraTrack: mat.cameraTrack,
          lots: mat.lots,
          labels: mat.labels,
          kmlPoints: mat.kmlPoints,
          timelineOrder: mat.timelineOrder,
        },
      };
    }),

  setSelectedClipIds: (ids) => set({ selectedClipIds: ids }),

  moveClipToBin: (clipId, fromBinId, toBinId) => {
    let moved = false;
    let needsRetrack = false;
    if (fromBinId === toBinId) return { moved: false, needsRetrack: false };

    set((s) => {
      const flushed = flushActiveIntoBins(s.project, {
        currentFrame: s.currentFrame,
        trimStartFrame: s.trimStartFrame,
        trimEndFrame: s.trimEndFrame,
        trimmedViewRange: s.trimmedViewRange,
        kmlLotsBackup: s.kmlLotsBackup,
      });
      const bins = [...(flushed.kmlBins ?? [])];
      const srcIdx = bins.findIndex((b) => b.id === fromBinId);
      const dstIdx = bins.findIndex((b) => b.id === toBinId);
      if (srcIdx < 0 || dstIdx < 0) return s;

      const srcBin = bins[srcIdx];
      const dstBin = bins[dstIdx];
      const clip = srcBin.clips.find((c) => c.id === clipId);
      if (!clip) return s;

      const originChanged =
        (srcBin.originWgs84?.lat ?? null) !== (dstBin.originWgs84?.lat ?? null) ||
        (srcBin.originWgs84?.lon ?? null) !== (dstBin.originWgs84?.lon ?? null);
      const maxF = clip.sourceVideo ? Math.max(1, clip.sourceVideo.frameCount - 1) : 300;
      const defaults = buildDefaultClipOverrides(dstBin.lots, dstBin.labels, maxF);

      const movedClip: ProjectClip = {
        ...clip,
        cameraTrack: originChanged ? null : clip.cameraTrack,
        lotOverrides: defaults.lotOverrides,
        labelOverrides: defaults.labelOverrides,
        timelineOrder: [
          ...dstBin.labels.map((lb) => `label:${lb.id}`),
          ...dstBin.lots.map((l) => `lot:${l.id}`),
        ],
      };

      bins[srcIdx] = { ...srcBin, clips: srcBin.clips.filter((c) => c.id !== clipId) };
      bins[dstIdx] = { ...dstBin, clips: [...dstBin.clips, movedClip] };

      // Clean up empty Unassigned bin automatically once its last clip is moved into a real KML bin
      const cleanedBins = bins.filter(
        (b) => !(b.id === fromBinId && b.kmlSourcePath === null && b.lots.length === 0 && b.clips.length === 0)
      );

      moved = true;
      needsRetrack = originChanged || !movedClip.cameraTrack;

      const wasActive = flushed.activeClipId === clipId;
      const nextActiveBinId = wasActive ? toBinId : flushed.activeBinId;
      const nextActiveClipId = wasActive ? clipId : flushed.activeClipId;
      const activeBin = cleanedBins.find((b) => b.id === nextActiveBinId) ?? null;
      const activeClip = activeBin?.clips.find((c) => c.id === nextActiveClipId) ?? null;
      const mat = materializeClipFromBin(activeBin, activeClip);

      const nextRuntime = { ...s.clipRuntime };
      if (originChanged && nextRuntime[clipId]) {
        nextRuntime[clipId] = {
          ...nextRuntime[clipId],
          phase: 'idle',
          progress: 0,
          message: 'Re-aligning to new KML...',
        };
      }

      return {
        undoStack: [...s.undoStack.slice(-39), flushed],
        redoStack: [],
        clipRuntime: nextRuntime,
        isPlaying: wasActive ? false : s.isPlaying,
        seekNonce: wasActive ? s.seekNonce + 1 : s.seekNonce,
        kmlLotsBackup: mat.kmlLotsBackup,
        terrainGrid: nextActiveBinId ? (s.terrainGridByBin[nextActiveBinId] ?? null) : null,
        project: {
          ...flushed,
          kmlBins: cleanedBins,
          activeBinId: nextActiveBinId,
          activeClipId: nextActiveClipId,
          originWgs84: mat.originWgs84,
          kmlSourcePath: mat.kmlSourcePath,
          sourceVideo: mat.sourceVideo,
          cameraTrack: mat.cameraTrack,
          lots: mat.lots,
          labels: mat.labels,
          kmlPoints: mat.kmlPoints,
          timelineOrder: mat.timelineOrder,
        },
      };
    });

    return { moved, needsRetrack };
  },

  removeClip: (binId, clipId) =>
    set((s) => {
      const flushed = flushActiveIntoBins(s.project, {
        currentFrame: s.currentFrame,
        trimStartFrame: s.trimStartFrame,
        trimEndFrame: s.trimEndFrame,
        trimmedViewRange: s.trimmedViewRange,
        kmlLotsBackup: s.kmlLotsBackup,
      });
      const bins = [...(flushed.kmlBins ?? [])];
      const bIdx = bins.findIndex((b) => b.id === binId);
      if (bIdx < 0) return s;

      const updatedClips = bins[bIdx].clips.filter((c) => c.id !== clipId);
      bins[bIdx] = { ...bins[bIdx], clips: updatedClips };

      const nextRuntime = { ...s.clipRuntime };
      delete nextRuntime[clipId];
      const nextSelectedClips = s.selectedClipIds.filter((id) => id !== clipId);

      const wasActive = flushed.activeClipId === clipId;
      if (!wasActive) {
        return {
          undoStack: [...s.undoStack.slice(-39), flushed],
          redoStack: [],
          clipRuntime: nextRuntime,
          selectedClipIds: nextSelectedClips,
          project: { ...flushed, kmlBins: bins },
        };
      }

      // Select fallback clip in same bin, or first clip in any bin, or null
      const fallbackClip = updatedClips[0] ?? null;
      const activeBin = bins[bIdx];
      const mat = materializeClipFromBin(activeBin, fallbackClip);
      const rt = fallbackClip ? nextRuntime[fallbackClip.id] : undefined;

      return {
        undoStack: [...s.undoStack.slice(-39), flushed],
        redoStack: [],
        clipRuntime: nextRuntime,
        selectedClipIds: fallbackClip ? [fallbackClip.id] : [],
        currentFrame: mat.savedFrame,
        seekNonce: s.seekNonce + 1,
        isPlaying: false,
        trimStartFrame: mat.trimStartFrame,
        trimEndFrame: mat.trimEndFrame,
        trimmedViewRange: mat.trimmedViewRange,
        proxyVideoPath: rt?.proxyVideoPath ?? null,
        proxyLoading: rt?.phase === 'proxying',
        proxyProgress: rt?.phase === 'proxying' ? rt.progress : 0,
        proxyMessage: rt?.phase === 'proxying' ? rt.message : '',
        trackProgress:
          rt?.phase === 'tracking'
            ? { active: true, progress: rt.progress, message: rt.message }
            : { active: false, progress: 0, message: '' },
        project: {
          ...flushed,
          kmlBins: bins,
          activeBinId: activeBin.id,
          activeClipId: fallbackClip?.id ?? null,
          originWgs84: mat.originWgs84,
          kmlSourcePath: mat.kmlSourcePath,
          sourceVideo: mat.sourceVideo,
          cameraTrack: mat.cameraTrack,
          lots: mat.lots,
          labels: mat.labels,
          kmlPoints: mat.kmlPoints,
          timelineOrder: mat.timelineOrder,
        },
      };
    }),

  removeClips: (clipIds) =>
    set((s) => {
      if (clipIds.length === 0) return s;
      const removeSet = new Set(clipIds);
      const flushed = flushActiveIntoBins(s.project, {
        currentFrame: s.currentFrame,
        trimStartFrame: s.trimStartFrame,
        trimEndFrame: s.trimEndFrame,
        trimmedViewRange: s.trimmedViewRange,
        kmlLotsBackup: s.kmlLotsBackup,
      });
      const bins = (flushed.kmlBins ?? []).map((b) => ({
        ...b,
        clips: b.clips.filter((c) => !removeSet.has(c.id)),
      }));
      const nextRuntime = { ...s.clipRuntime };
      for (const id of removeSet) delete nextRuntime[id];

      const wasActiveRemoved = Boolean(flushed.activeClipId && removeSet.has(flushed.activeClipId));
      const nextSelected = s.selectedClipIds.filter((id) => !removeSet.has(id));

      if (!wasActiveRemoved) {
        return {
          undoStack: [...s.undoStack.slice(-39), flushed],
          redoStack: [],
          clipRuntime: nextRuntime,
          selectedClipIds: nextSelected.length > 0 ? nextSelected : flushed.activeClipId ? [flushed.activeClipId] : [],
          project: { ...flushed, kmlBins: bins },
        };
      }

      const activeBin =
        bins.find((b) => b.id === flushed.activeBinId) ?? bins[0] ?? null;
      const fallbackClip = activeBin?.clips[0] ?? null;
      const mat = materializeClipFromBin(activeBin, fallbackClip);
      const rt = fallbackClip ? nextRuntime[fallbackClip.id] : undefined;

      return {
        undoStack: [...s.undoStack.slice(-39), flushed],
        redoStack: [],
        clipRuntime: nextRuntime,
        selectedClipIds: fallbackClip ? [fallbackClip.id] : [],
        currentFrame: mat.savedFrame,
        seekNonce: s.seekNonce + 1,
        isPlaying: false,
        trimStartFrame: mat.trimStartFrame,
        trimEndFrame: mat.trimEndFrame,
        trimmedViewRange: mat.trimmedViewRange,
        proxyVideoPath: rt?.proxyVideoPath ?? null,
        proxyLoading: rt?.phase === 'proxying',
        proxyProgress: rt?.phase === 'proxying' ? rt.progress : 0,
        proxyMessage: rt?.phase === 'proxying' ? rt.message : '',
        trackProgress:
          rt?.phase === 'tracking'
            ? { active: true, progress: rt.progress, message: rt.message }
            : { active: false, progress: 0, message: '' },
        project: {
          ...flushed,
          kmlBins: bins,
          activeBinId: activeBin?.id ?? null,
          activeClipId: fallbackClip?.id ?? null,
          originWgs84: mat.originWgs84,
          kmlSourcePath: mat.kmlSourcePath,
          sourceVideo: mat.sourceVideo,
          cameraTrack: mat.cameraTrack,
          lots: mat.lots,
          labels: mat.labels,
          kmlPoints: mat.kmlPoints,
          timelineOrder: mat.timelineOrder,
        },
      };
    }),

  removeKmlBin: (binId) =>
    set((s) => {
      const flushed = flushActiveIntoBins(s.project, {
        currentFrame: s.currentFrame,
        trimStartFrame: s.trimStartFrame,
        trimEndFrame: s.trimEndFrame,
        trimmedViewRange: s.trimmedViewRange,
        kmlLotsBackup: s.kmlLotsBackup,
      });
      const bins = flushed.kmlBins ?? [];
      const removed = bins.find((b) => b.id === binId);
      if (!removed) return s;

      const nextBins = bins.filter((b) => b.id !== binId);
      const nextRuntime = { ...s.clipRuntime };
      for (const c of removed.clips) delete nextRuntime[c.id];
      const nextTerrains = { ...s.terrainGridByBin };
      delete nextTerrains[binId];

      const wasActive = flushed.activeBinId === binId;
      if (!wasActive) {
        return {
          undoStack: [...s.undoStack.slice(-39), flushed],
          redoStack: [],
          clipRuntime: nextRuntime,
          terrainGridByBin: nextTerrains,
          project: { ...flushed, kmlBins: nextBins },
        };
      }

      const nextBin = nextBins[0] ?? null;
      const nextClip = nextBin?.clips[0] ?? null;
      const mat = materializeClipFromBin(nextBin, nextClip);
      const rt = nextClip ? nextRuntime[nextClip.id] : undefined;
      const firstLot = mat.lots[0] ?? null;
      const firstLabel = mat.labels[0] ?? null;

      return {
        undoStack: [...s.undoStack.slice(-39), flushed],
        redoStack: [],
        clipRuntime: nextRuntime,
        terrainGridByBin: nextTerrains,
        terrainGrid: nextBin ? (nextTerrains[nextBin.id] ?? null) : null,
        currentFrame: mat.savedFrame,
        seekNonce: s.seekNonce + 1,
        isPlaying: false,
        trimStartFrame: mat.trimStartFrame,
        trimEndFrame: mat.trimEndFrame,
        trimmedViewRange: mat.trimmedViewRange,
        proxyVideoPath: rt?.proxyVideoPath ?? null,
        proxyLoading: rt?.phase === 'proxying',
        proxyProgress: rt?.phase === 'proxying' ? rt.progress : 0,
        proxyMessage: rt?.phase === 'proxying' ? rt.message : '',
        trackProgress: { active: false, progress: 0, message: '' },
        selectedLotId: firstLot?.id ?? null,
        selectedLotIds: firstLot ? [firstLot.id] : [],
        selectedLabelId: firstLabel?.id ?? null,
        selectedLabelIds: firstLabel ? [firstLabel.id] : [],
        kmlLotsBackup: mat.kmlLotsBackup,
        project: {
          ...flushed,
          kmlBins: nextBins,
          activeBinId: nextBin?.id ?? null,
          activeClipId: nextClip?.id ?? null,
          originWgs84: mat.originWgs84,
          kmlSourcePath: mat.kmlSourcePath,
          sourceVideo: mat.sourceVideo,
          cameraTrack: mat.cameraTrack,
          lots: mat.lots,
          labels: mat.labels,
          kmlPoints: mat.kmlPoints,
          timelineOrder: mat.timelineOrder,
        },
      };
    }),

  renameKmlBin: (binId, name) =>
    set((s) => {
      const trimmed = name.trim();
      if (!trimmed) return s;
      const bins = s.project.kmlBins ?? [];
      if (!bins.some((b) => b.id === binId)) return s;
      return {
        project: {
          ...s.project,
          kmlBins: bins.map((b) => (b.id === binId ? { ...b, name: trimmed } : b)),
        },
      };
    }),

  applyBinStylesToBin: (sourceBinId, targetBinId) =>
    set((s) => {
      if (sourceBinId === targetBinId) return s;
      const flushed = flushActiveIntoBins(s.project, {
        currentFrame: s.currentFrame,
        trimStartFrame: s.trimStartFrame,
        trimEndFrame: s.trimEndFrame,
        trimmedViewRange: s.trimmedViewRange,
        kmlLotsBackup: s.kmlLotsBackup,
      });
      const bins = [...(flushed.kmlBins ?? [])];
      const srcBin = bins.find((b) => b.id === sourceBinId);
      const dstIdx = bins.findIndex((b) => b.id === targetBinId);
      if (!srcBin || dstIdx < 0) return s;

      const tpl = extractBinStyleTemplate(srcBin);
      const dstBin = bins[dstIdx];
      const styled = applyStyleTemplateToLotsAndLabels(dstBin.lots, dstBin.labels, tpl);
      const updatedDst: KmlBin = {
        ...dstBin,
        lots: styled.lots,
        labels: styled.labels,
      };
      bins[dstIdx] = updatedDst;

      // If targetBin is currently active, re-materialize so the 3D viewport updates immediately!
      if (flushed.activeBinId === targetBinId) {
        const activeClip =
          updatedDst.clips.find((c) => c.id === flushed.activeClipId) ?? null;
        const mat = materializeClipFromBin(updatedDst, activeClip);
        return {
          undoStack: [...s.undoStack.slice(-39), flushed],
          redoStack: [],
          project: {
            ...flushed,
            kmlBins: bins,
            lots: mat.lots,
            labels: mat.labels,
          },
        };
      }

      return {
        undoStack: [...s.undoStack.slice(-39), flushed],
        redoStack: [],
        project: { ...flushed, kmlBins: bins },
      };
    }),

  setClipRuntime: (clipId, patch) =>
    set((s) => {
      const prev = s.clipRuntime[clipId] ?? defaultClipRuntime();
      const next: ClipRuntimeState = { ...prev, ...patch };
      const nextRuntime = { ...s.clipRuntime, [clipId]: next };
      const isActive = s.project.activeClipId === clipId;

      if (!isActive) {
        return { clipRuntime: nextRuntime };
      }

      return {
        clipRuntime: nextRuntime,
        proxyVideoPath:
          patch.proxyVideoPath !== undefined ? patch.proxyVideoPath : s.proxyVideoPath,
        proxyLoading: next.phase === 'proxying',
        proxyProgress: next.phase === 'proxying' ? next.progress : 0,
        proxyMessage: next.phase === 'proxying' ? next.message : '',
        trackProgress:
          next.phase === 'tracking'
            ? { active: true, progress: next.progress, message: next.message, error: null }
            : next.phase === 'error'
              ? { active: false, progress: 0, message: next.message, error: next.error ?? next.message }
              : next.phase === 'ready'
                ? { active: false, progress: 1, message: next.message }
                : s.trackProgress.active
                  ? { active: false, progress: 0, message: '' }
                  : s.trackProgress,
      };
    }),

  updateClipMetadata: (binId, clipId, meta) =>
    set((s) => {
      const bins = [...(s.project.kmlBins ?? [])];
      const bIdx = bins.findIndex((b) => b.id === binId);
      if (bIdx < 0) return s;
      const bin = bins[bIdx];
      const cIdx = bin.clips.findIndex((c) => c.id === clipId);
      if (cIdx < 0) return s;

      const last = Math.max(1, meta.frameCount - 1);
      const defaultTrimEnd =
        meta.hasEmbeddedDjiTelemetry || meta.srtTelemetryPath
          ? last
          : Math.min(last, Math.round(meta.fps * 15));
      const clip = bin.clips[cIdx];

      const lotOverrides = { ...clip.lotOverrides };
      for (const l of bin.lots) {
        const prev = lotOverrides[l.id];
        lotOverrides[l.id] = {
          ...(prev ?? {}),
          visible: prev ? prev.visible : l.visible,
          inFrame: prev ? Math.min(last - 1, prev.inFrame) : 0,
          outFrame: prev && prev.outFrame !== 300 ? Math.min(last, prev.outFrame) : last,
          animationPreset: prev?.animationPreset ?? l.animation.preset,
          transitionFrames: prev?.transitionFrames ?? l.animation.transitionFrames,
        };
      }
      const labelOverrides = { ...clip.labelOverrides };
      for (const lb of bin.labels) {
        const prev = labelOverrides[lb.id];
        labelOverrides[lb.id] = {
          ...(prev ?? {}),
          visible: prev ? prev.visible : lb.visible !== false,
          inFrame: prev ? Math.min(last - 1, prev.inFrame) : 0,
          outFrame: prev && prev.outFrame !== 300 ? Math.min(last, prev.outFrame) : last,
          scale: prev?.scale !== undefined ? prev.scale : lb.scale,
          rotationDeg: prev?.rotationDeg !== undefined ? prev.rotationDeg : lb.rotationDeg,
          pitchDeg: prev?.pitchDeg !== undefined ? prev.pitchDeg : lb.pitchDeg,
          rollDeg: prev?.rollDeg !== undefined ? prev.rollDeg : lb.rollDeg,
          anchorEnu: prev?.anchorEnu ?? ([...lb.anchorEnu] as [number, number, number]),
          offsetEnu: prev?.offsetEnu ?? ([...lb.offsetEnu] as [number, number, number]),
        };
      }

      const updatedClip: ProjectClip = {
        ...clip,
        sourceVideo: meta,
        trimStartFrame: 0,
        trimEndFrame: clip.sourceVideo ? Math.min(last, clip.trimEndFrame) : defaultTrimEnd,
        lotOverrides,
        labelOverrides,
      };
      const nextClips = [...bin.clips];
      nextClips[cIdx] = updatedClip;
      bins[bIdx] = { ...bin, clips: nextClips };

      const isActive = s.project.activeBinId === binId && s.project.activeClipId === clipId;
      if (!isActive) {
        return { project: { ...s.project, kmlBins: bins } };
      }

      const mat = materializeClipFromBin(bins[bIdx], updatedClip);
      return {
        trimStartFrame: mat.trimStartFrame,
        trimEndFrame: mat.trimEndFrame,
        trimmedViewRange: null,
        project: {
          ...s.project,
          kmlBins: bins,
          sourceVideo: meta,
          lots: mat.lots,
          labels: mat.labels,
        },
      };
    }),

  updateClipCameraTrack: (binId, clipId, track, jobId = null, originOverride = null) =>
    set((s) => {
      const bins = [...(s.project.kmlBins ?? [])];
      const bIdx = bins.findIndex((b) => b.id === binId);
      if (bIdx < 0) return s;
      const bin = bins[bIdx];
      const cIdx = bin.clips.findIndex((c) => c.id === clipId);
      if (cIdx < 0) return s;

      const clip = bin.clips[cIdx];
      const clipHadTrack = Boolean(clip.cameraTrack?.frames?.length);
      let nextLabelOverrides = clip.labelOverrides;
      if (!clipHadTrack && track.frames.length > 0 && bin.labels.length > 0) {
        const yaw = computeCameraFacingYawDeg(track.frames, clip.savedFrame ?? 0);
        // Check if this clip points straight down (nadir: camera forward Z < -0.88 => pitch < -62°)
        const samplePose = track.frames[Math.min(track.frames.length - 1, Math.max(0, clip.savedFrame ?? 0))];
        const fwdZ = samplePose?.rMat && samplePose.rMat.length === 9 ? samplePose.rMat[8] : 0;
        const isNadir = fwdZ < -0.88;
        const maxF = clip.sourceVideo ? Math.max(1, clip.sourceVideo.frameCount - 1) : 300;
        const updated = { ...clip.labelOverrides };
        for (const lb of bin.labels) {
          const prev = updated[lb.id];
          const curRot = prev?.rotationDeg ?? lb.rotationDeg;
          const curPitch = prev?.pitchDeg ?? lb.pitchDeg;
          if (lb.id.startsWith('lbl_kml_') && curRot === 0) {
            updated[lb.id] = {
              ...(prev ?? {
                visible: lb.visible !== false,
                inFrame: 0,
                outFrame: maxF,
                scale: lb.scale,
                rollDeg: lb.rollDeg,
                anchorEnu: [...lb.anchorEnu] as [number, number, number],
                offsetEnu: [...lb.offsetEnu] as [number, number, number],
              }),
              rotationDeg: yaw,
              pitchDeg: isNadir ? 0 : curPitch,
            };
          }
        }
        nextLabelOverrides = updated;
      }

      const updatedClip: ProjectClip = {
        ...clip,
        cameraTrack: track,
        labelOverrides: nextLabelOverrides,
      };
      const nextClips = [...bin.clips];
      nextClips[cIdx] = updatedClip;
      const updatedBin: KmlBin = {
        ...bin,
        originWgs84: bin.originWgs84 ?? originOverride ?? null,
        clips: nextClips,
      };
      bins[bIdx] = updatedBin;

      const isActive = s.project.activeBinId === binId && s.project.activeClipId === clipId;
      if (!isActive) {
        return { project: { ...s.project, kmlBins: bins } };
      }

      const nextActiveLabels = s.project.labels.map((lb) => {
        const ov = nextLabelOverrides[lb.id];
        return ov && !clipHadTrack && lb.id.startsWith('lbl_kml_') && lb.rotationDeg === 0
          ? {
              ...lb,
              rotationDeg: ov.rotationDeg ?? lb.rotationDeg,
              pitchDeg: ov.pitchDeg ?? lb.pitchDeg,
            }
          : lb;
      });

      return {
        activeTrackJobId: jobId ?? s.activeTrackJobId,
        project: {
          ...s.project,
          kmlBins: bins,
          originWgs84: s.project.originWgs84 ?? originOverride ?? null,
          cameraTrack: track,
          labels: nextActiveLabels,
        },
      };
    }),

  setTerrainGridForBin: (binId, grid) =>
    set((s) => {
      const nextMap = { ...s.terrainGridByBin };
      if (grid) {
        nextMap[binId] = grid;
      } else {
        delete nextMap[binId];
      }
      return {
        terrainGridByBin: nextMap,
        terrainGrid: s.project.activeBinId === binId ? grid : s.terrainGrid,
      };
    }),
  setTimelineFocus: (focus) => set({ timelineFocus: focus }),

  setSourceVideo: (meta, proxyPath = null) =>
    set((s) => {
      const last = Math.max(1, meta.frameCount - 1);
      // Sync existing lot/label outFrames so KML items loaded before video span the full clip
      const updatedLots = s.project.lots.map((l) => ({
        ...l,
        animation: { ...l.animation, outFrame: Math.min(last, Math.max(l.animation.outFrame, last)) },
      }));
      const updatedLabels = s.project.labels.map((lb) => ({
        ...lb,
        animation: {
          ...lb.animation,
          outFrame: Math.min(last, Math.max(lb.animation.outFrame, last)),
        },
      }));
      return {
        proxyVideoPath: proxyPath,
        currentFrame: 0,
        isPlaying: false,
        trimStartFrame: 0,
        trimEndFrame:
          meta.hasEmbeddedDjiTelemetry || meta.srtTelemetryPath
            ? last
            : Math.min(last, Math.round(meta.fps * 15)),
        trimmedViewRange: null,
        project: {
          ...s.project,
          sourceVideo: meta,
          lots: updatedLots,
          labels: updatedLabels,
        },
      };
    }),

  setProxyVideoPath: (proxyPath) => set({ proxyVideoPath: proxyPath }),
  setProxyLoading: (loading) =>
    set((s) => ({
      proxyLoading: loading,
      proxyProgress: loading ? s.proxyProgress : 0,
      proxyMessage: loading ? s.proxyMessage : '',
    })),
  setProxyProgress: (progress, message) =>
    set((s) => ({
      proxyProgress: Math.max(0, Math.min(1, progress)),
      proxyMessage: message ?? s.proxyMessage,
    })),

  setKmlData: (kmlPath, origin, lots, points = [], autoLabels) =>
    set((s) => {
      const nextLabels = autoLabels !== undefined ? autoLabels : s.project.labels;
      const firstVisLot = lots.find((l) => l.visible) ?? lots[0] ?? null;
      const firstVisLabel = nextLabels.find((lb) => lb.visible !== false) ?? nextLabels[0] ?? null;
      const nextOrder = [
        ...nextLabels.map((lb) => `label:${lb.id}`),
        ...lots.map((l) => `lot:${l.id}`),
      ];
      return {
        selectedLotId: firstVisLot?.id ?? null,
        selectedLotIds: firstVisLot ? [firstVisLot.id] : [],
        selectedLabelId: firstVisLabel?.id ?? null,
        selectedLabelIds: firstVisLabel ? [firstVisLabel.id] : [],
        kmlLotsBackup: lots.map((l) => ({
          ...l,
          style: { ...l.style },
          animation: { ...l.animation },
        })),
        project: {
          ...s.project,
          kmlSourcePath: kmlPath,
          originWgs84: origin,
          lots,
          labels: nextLabels,
          kmlPoints: points,
          timelineOrder: nextOrder,
        },
      };
    }),
  setKmlPoints: (points) =>
    set((s) => ({
      project: {
        ...s.project,
        kmlPoints: points,
      },
    })),

  setCameraTrack: (track, jobId = null, originOverride = null) =>
    set((s) => {
      // If KML labels were auto-imported before the camera track loaded (rotationDeg === 0),
      // orient them toward the drone camera automatically so they face the viewer cleanly!
      const hadTrack = Boolean(s.project.cameraTrack?.frames?.length);
      let nextLabels = s.project.labels;
      if (!hadTrack && track.frames.length > 0 && s.project.labels.length > 0) {
        const yaw = computeCameraFacingYawDeg(track.frames, s.currentFrame);
        nextLabels = s.project.labels.map((lb) =>
          lb.id.startsWith('lbl_kml_') && lb.rotationDeg === 0 ? { ...lb, rotationDeg: yaw } : lb
        );
      }
      const nextProj = flushActiveIntoBins(
        {
          ...s.project,
          originWgs84: s.project.originWgs84 ?? originOverride ?? null,
          cameraTrack: track,
          labels: nextLabels,
        },
        {
          currentFrame: s.currentFrame,
          trimStartFrame: s.trimStartFrame,
          trimEndFrame: s.trimEndFrame,
          trimmedViewRange: s.trimmedViewRange,
          kmlLotsBackup: s.kmlLotsBackup,
        }
      );
      const nextRuntime = { ...s.clipRuntime };
      if (s.project.activeClipId && track.frames.length > 0) {
        const prevRt = nextRuntime[s.project.activeClipId] ?? defaultClipRuntime();
        nextRuntime[s.project.activeClipId] = {
          ...prevRt,
          phase: 'ready',
          progress: 1,
          message: 'Tracked',
          error: null,
        };
      }
      return {
        activeTrackJobId: jobId ?? s.activeTrackJobId,
        clipRuntime: nextRuntime,
        project: nextProj,
      };
    }),

  setCurrentFrame: (frame, isUserSeek = true) =>
    set((s) => ({
      currentFrame: Math.max(0, Math.round(frame)),
      seekNonce: isUserSeek ? s.seekNonce + 1 : s.seekNonce,
    })),
  setIsPlaying: (playing) => set({ isPlaying: playing }),
  setTrimRange: (start, end) =>
    set({ trimStartFrame: Math.max(0, Math.round(start)), trimEndFrame: Math.max(1, Math.round(end)) }),
  trimCompToWorkArea: () =>
    set((s) => {
      const maxF = s.project.sourceVideo
        ? Math.max(1, s.project.sourceVideo.frameCount - 1)
        : Math.max(1, s.trimEndFrame);
      const start = Math.max(0, Math.min(maxF - 1, Math.round(s.trimStartFrame)));
      const end = Math.max(start + 1, Math.min(maxF, Math.round(s.trimEndFrame)));
      const clampedFrame = Math.max(start, Math.min(end, s.currentFrame));
      const frameMoved = clampedFrame !== s.currentFrame;
      return {
        trimmedViewRange: { start, end },
        currentFrame: clampedFrame,
        seekNonce: frameMoved ? s.seekNonce + 1 : s.seekNonce,
      };
    }),
  releaseTrimmedComp: () => set({ trimmedViewRange: null }),
  setInspectorTab: (tab) =>
    set((s) => ({
      inspectorTab: tab,
      timelineFocus:
        tab === 'align'
          ? 'work_range'
          : tab === 'lots' && s.selectedLotId
            ? 'lot'
            : tab === 'labels' && s.selectedLabelId
              ? 'label'
              : s.timelineFocus,
    })),
  setTrackProgress: (p) => set({ trackProgress: p }),

  selectLot: (id, preserveMulti = false) =>
    set((s) => ({
      selectedLotId: id,
      selectedLotIds: preserveMulti ? s.selectedLotIds : id ? [id] : [],
      selectedTimelineKeys: preserveMulti
        ? s.selectedTimelineKeys
        : id
          ? [`lot:${id}`]
          : [],
      timelineFocus: id ? 'lot' : 'work_range',
    })),
  setSelectedLotIds: (ids) =>
    set({
      selectedLotIds: ids,
      selectedTimelineKeys: ids.map((id) => `lot:${id}`),
    }),
  updateLot: (id, patch) =>
    set((s) => ({
      project: {
        ...s.project,
        lots: s.project.lots.map((l) => (l.id === id ? { ...l, ...patch } : l)),
      },
    })),
  setLotsVisibility: (ids, visible) =>
    set((s) => {
      if (ids.length === 0) return s;
      const targetSet = new Set(ids);
      return {
        undoStack: [...s.undoStack.slice(-39), s.project],
        redoStack: [],
        project: {
          ...s.project,
          lots: s.project.lots.map((l) => (targetSet.has(l.id) ? { ...l, visible } : l)),
        },
      };
    }),
  updateLotStyle: (id, patch) =>
    set((s) => ({
      project: {
        ...s.project,
        lots: s.project.lots.map((l) =>
          l.id === id ? { ...l, style: { ...l.style, ...patch } } : l
        ),
      },
    })),
  updateLotAnimation: (id, patch) =>
    set((s) => ({
      project: {
        ...s.project,
        lots: s.project.lots.map((l) =>
          l.id === id ? { ...l, animation: { ...l.animation, ...patch } } : l
        ),
      },
    })),
  copyLotStyle: (id) =>
    set((s) => {
      const src = s.project.lots.find((l) => l.id === id);
      if (!src) return s;
      return {
        copiedLotStyle: {
          style: { ...src.style },
          animationPreset: src.animation.preset,
          transitionFrames: src.animation.transitionFrames,
        },
      };
    }),
  pasteLotStyle: (idOrIds) =>
    set((s) => {
      const copied = s.copiedLotStyle;
      if (!copied) return s;
      const ids = Array.isArray(idOrIds) ? idOrIds : [idOrIds];
      if (ids.length === 0) return s;
      const targetSet = new Set(ids);
      const primaryId = ids[ids.length - 1];
      if (!s.project.lots.some((l) => targetSet.has(l.id))) return s;
      return {
        undoStack: [...s.undoStack.slice(-39), s.project],
        redoStack: [],
        selectedLotId: primaryId,
        selectedLotIds: ids,
        timelineFocus: 'lot',
        project: {
          ...s.project,
          lots: s.project.lots.map((l) =>
            targetSet.has(l.id)
              ? {
                  ...l,
                  style: { ...copied.style },
                  animation: {
                    ...l.animation,
                    preset: copied.animationPreset,
                    transitionFrames: copied.transitionFrames,
                  },
                }
              : l
          ),
        },
      };
    }),
  removeLots: (ids) =>
    set((s) => {
      if (ids.length === 0) return s;
      const removeSet = new Set(ids);
      const nextLots = s.project.lots.filter((l) => !removeSet.has(l.id));
      const nextSelected =
        s.selectedLotId && !removeSet.has(s.selectedLotId)
          ? s.selectedLotId
          : (nextLots.find((l) => l.visible)?.id ?? nextLots[0]?.id ?? null);
      return {
        undoStack: [...s.undoStack.slice(-39), s.project],
        redoStack: [],
        selectedLotId: nextSelected,
        selectedLotIds: nextSelected ? [nextSelected] : [],
        project: {
          ...s.project,
          lots: nextLots,
          timelineOrder: (s.project.timelineOrder ?? []).filter(
            (k) => !(k.startsWith('lot:') && removeSet.has(k.slice(4)))
          ),
        },
      };
    }),
  restoreKmlLots: (fallbackLots) =>
    set((s) => {
      const sourcePool =
        fallbackLots && fallbackLots.length > 0 ? fallbackLots : s.kmlLotsBackup;
      if (sourcePool.length === 0) return s;
      const existingNames = new Set(s.project.lots.map((l) => l.name));
      const missing = sourcePool.filter((l) => !existingNames.has(l.name));
      if (missing.length === 0) return s;
      const maxF = s.project.sourceVideo
        ? Math.max(1, s.project.sourceVideo.frameCount - 1)
        : s.trimEndFrame;
      const restored = missing.map((l) => ({
        ...l,
        style: { ...l.style },
        animation: { ...l.animation, inFrame: 0, outFrame: maxF },
      }));
      const nextLots = [...s.project.lots, ...restored];
      const nextOrder = [
        ...getUnifiedTimelineOrder(s.project),
        ...restored.map((l) => `lot:${l.id}`),
      ];
      return {
        undoStack: [...s.undoStack.slice(-39), s.project],
        redoStack: [],
        selectedLotId: restored[0]?.id ?? s.selectedLotId,
        selectedLotIds: restored[0]
          ? [restored[0].id]
          : s.selectedLotId
            ? [s.selectedLotId]
            : [],
        timelineFocus: 'lot',
        project: {
          ...s.project,
          lots: nextLots,
          timelineOrder: nextOrder,
        },
      };
    }),
  moveLotOrder: (id, direction) =>
    set((s) => {
      const idx = s.project.lots.findIndex((l) => l.id === id);
      if (idx < 0) return s;
      // Find nearest sibling in requested direction (skip hidden lots if moving visible ones)
      const step = direction === 'up' ? -1 : 1;
      let target = idx + step;
      while (target >= 0 && target < s.project.lots.length && !s.project.lots[target].visible) {
        target += step;
      }
      if (target < 0 || target >= s.project.lots.length) return s;
      const nextLots = [...s.project.lots];
      const [moved] = nextLots.splice(idx, 1);
      nextLots.splice(target, 0, moved);
      return {
        undoStack: [...s.undoStack.slice(-39), s.project],
        redoStack: [],
        project: { ...s.project, lots: nextLots },
      };
    }),

  selectLabel: (id, preserveMulti = false) =>
    set((s) => ({
      selectedLabelId: id,
      selectedLabelIds: preserveMulti ? s.selectedLabelIds : id ? [id] : [],
      selectedTimelineKeys: preserveMulti
        ? s.selectedTimelineKeys
        : id
          ? [`label:${id}`]
          : [],
      timelineFocus: id ? 'label' : 'work_range',
    })),
  setSelectedLabelIds: (ids) =>
    set({
      selectedLabelIds: ids,
      selectedTimelineKeys: ids.map((id) => `label:${id}`),
    }),
  addLabel: (label) =>
    set((s) => {
      const nextOrder = getUnifiedTimelineOrder(s.project);
      nextOrder.unshift(`label:${label.id}`);
      return {
        undoStack: [...s.undoStack.slice(-39), s.project],
        redoStack: [],
        selectedLabelId: label.id,
        selectedLabelIds: [label.id],
        timelineFocus: 'label',
        project: {
          ...s.project,
          labels: [...s.project.labels, label],
          timelineOrder: nextOrder,
        },
      };
    }),
  duplicateLabel: (id) =>
    set((s) => {
      const idx = s.project.labels.findIndex((lb) => lb.id === id);
      if (idx < 0) return s;
      const orig = s.project.labels[idx];
      const newId = `lbl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
      const copy: AnimatedLabel = {
        ...orig,
        id: newId,
        anchorEnu: [...orig.anchorEnu] as [number, number, number],
        offsetEnu: [...orig.offsetEnu] as [number, number, number],
        animation: { ...orig.animation },
      };
      const nextLabels = [...s.project.labels];
      nextLabels.splice(idx + 1, 0, copy);

      const nextOrder = getUnifiedTimelineOrder(s.project);
      const origOrderIdx = nextOrder.indexOf(`label:${orig.id}`);
      if (origOrderIdx >= 0) {
        nextOrder.splice(origOrderIdx + 1, 0, `label:${newId}`);
      } else {
        nextOrder.unshift(`label:${newId}`);
      }

      return {
        undoStack: [...s.undoStack.slice(-39), s.project],
        redoStack: [],
        selectedLabelId: newId,
        selectedLabelIds: [newId],
        timelineFocus: 'label',
        project: {
          ...s.project,
          labels: nextLabels,
          timelineOrder: nextOrder,
        },
      };
    }),
  copyLabelStyle: (id) =>
    set((s) => {
      const src = s.project.labels.find((lb) => lb.id === id);
      if (!src) return s;
      return {
        copiedLabelStyle: {
          mode: src.mode,
          fontFamily: src.fontFamily,
          fontWeight: src.fontWeight,
          fontItalic: src.fontItalic,
          fontSize: src.fontSize,
          fontColor: src.fontColor,
          accentColor: src.accentColor,
          dotColor: src.dotColor,
          scale: src.scale,
          autoScaleByDistance: src.autoScaleByDistance,
          rotationDeg: src.rotationDeg,
          pitchDeg: src.pitchDeg,
          rollDeg: src.rollDeg,
          clampToGround: src.clampToGround,
          hoverHeightZ: src.offsetEnu[2],
          animationPreset: src.animation.preset,
          transitionFrames: src.animation.transitionFrames,
        },
      };
    }),
  pasteLabelStyle: (idOrIds) =>
    set((s) => {
      const style = s.copiedLabelStyle;
      if (!style) return s;
      const ids = Array.isArray(idOrIds) ? idOrIds : [idOrIds];
      if (ids.length === 0) return s;
      const targetSet = new Set(ids);
      const primaryId = ids[ids.length - 1];
      if (!s.project.labels.some((lb) => targetSet.has(lb.id))) return s;
      return {
        undoStack: [...s.undoStack.slice(-39), s.project],
        redoStack: [],
        selectedLabelId: primaryId,
        selectedLabelIds: ids,
        timelineFocus: 'label',
        project: {
          ...s.project,
          labels: s.project.labels.map((lb) =>
            targetSet.has(lb.id)
              ? {
                  ...lb,
                  mode: style.mode,
                  fontFamily: style.fontFamily,
                  fontWeight: style.fontWeight,
                  fontItalic: style.fontItalic,
                  fontSize: style.fontSize,
                  fontColor: style.fontColor,
                  accentColor: style.accentColor,
                  dotColor: style.dotColor,
                  scale: style.scale,
                  autoScaleByDistance: style.autoScaleByDistance,
                  rotationDeg: style.rotationDeg,
                  pitchDeg: style.pitchDeg,
                  rollDeg: style.rollDeg,
                  clampToGround: style.clampToGround,
                  offsetEnu: [lb.offsetEnu[0], lb.offsetEnu[1], style.hoverHeightZ] as [
                    number,
                    number,
                    number,
                  ],
                  animation: {
                    ...lb.animation,
                    preset: style.animationPreset,
                    transitionFrames: style.transitionFrames,
                  },
                }
              : lb
          ),
        },
      };
    }),
  updateLabel: (id, patch) =>
    set((s) => ({
      project: {
        ...s.project,
        labels: s.project.labels.map((lb) => (lb.id === id ? { ...lb, ...patch } : lb)),
      },
    })),
  setLabelsVisibility: (ids, visible) =>
    set((s) => {
      if (ids.length === 0) return s;
      const targetSet = new Set(ids);
      return {
        undoStack: [...s.undoStack.slice(-39), s.project],
        redoStack: [],
        project: {
          ...s.project,
          labels: s.project.labels.map((lb) => (targetSet.has(lb.id) ? { ...lb, visible } : lb)),
        },
      };
    }),
  updateLabelAnimation: (id, patch) =>
    set((s) => ({
      project: {
        ...s.project,
        labels: s.project.labels.map((lb) =>
          lb.id === id ? { ...lb, animation: { ...lb.animation, ...patch } } : lb
        ),
      },
    })),
  removeLabel: (id) =>
    set((s) => ({
      undoStack: [...s.undoStack.slice(-39), s.project],
      redoStack: [],
      selectedLabelId: s.selectedLabelId === id ? null : s.selectedLabelId,
      selectedLabelIds: s.selectedLabelIds.filter((x) => x !== id),
      project: {
        ...s.project,
        labels: s.project.labels.filter((lb) => lb.id !== id),
      },
    })),
  removeLabels: (ids) =>
    set((s) => {
      if (ids.length === 0) return s;
      const removeSet = new Set(ids);
      const nextLabels = s.project.labels.filter((lb) => !removeSet.has(lb.id));
      const nextSelected =
        s.selectedLabelId && !removeSet.has(s.selectedLabelId)
          ? s.selectedLabelId
          : (nextLabels.find((lb) => lb.visible !== false)?.id ?? nextLabels[0]?.id ?? null);
      return {
        undoStack: [...s.undoStack.slice(-39), s.project],
        redoStack: [],
        selectedLabelId: nextSelected,
        selectedLabelIds: nextSelected ? [nextSelected] : [],
        project: {
          ...s.project,
          labels: nextLabels,
          timelineOrder: (s.project.timelineOrder ?? []).filter(
            (k) => !(k.startsWith('label:') && removeSet.has(k.slice(6)))
          ),
        },
      };
    }),
  moveLabelOrder: (id, direction) =>
    set((s) => {
      const idx = s.project.labels.findIndex((lb) => lb.id === id);
      if (idx < 0) return s;
      const target = direction === 'up' ? idx - 1 : idx + 1;
      if (target < 0 || target >= s.project.labels.length) return s;
      const nextLabels = [...s.project.labels];
      const [moved] = nextLabels.splice(idx, 1);
      nextLabels.splice(target, 0, moved);
      return {
        undoStack: [...s.undoStack.slice(-39), s.project],
        redoStack: [],
        project: { ...s.project, labels: nextLabels },
      };
    }),
  moveTimelineItem: (key, direction) =>
    set((s) => {
      const fullOrder = getUnifiedTimelineOrder(s.project);
      // Filter to visible timeline entries so hidden lots/labels don't act as invisible speedbumps
      const visibleLotIds = new Set(s.project.lots.filter((l) => l.visible).map((l) => l.id));
      const visibleLabelIds = new Set(
        s.project.labels.filter((lb) => lb.visible !== false).map((lb) => lb.id)
      );
      const isVisibleKey = (k: string) =>
        (k.startsWith('label:') && visibleLabelIds.has(k.slice(6))) ||
        (k.startsWith('lot:') && visibleLotIds.has(k.slice(4)));

      const idx = fullOrder.indexOf(key);
      if (idx < 0) return s;
      const step = direction === 'up' ? -1 : 1;
      let target = idx + step;
      while (target >= 0 && target < fullOrder.length && !isVisibleKey(fullOrder[target])) {
        target += step;
      }
      if (target < 0 || target >= fullOrder.length) return s;

      const nextOrder = [...fullOrder];
      const [moved] = nextOrder.splice(idx, 1);
      nextOrder.splice(target, 0, moved);

      // Keep lots & labels arrays in the exact relative order of nextOrder so 3D draw order matches!
      const lotMap = new Map(s.project.lots.map((l) => [l.id, l]));
      const labelMap = new Map(s.project.labels.map((lb) => [lb.id, lb]));
      const nextLots: LotFeature[] = [];
      const nextLabels: AnimatedLabel[] = [];
      for (const k of nextOrder) {
        if (k.startsWith('lot:')) {
          const item = lotMap.get(k.slice(4));
          if (item) nextLots.push(item);
        } else if (k.startsWith('label:')) {
          const item = labelMap.get(k.slice(6));
          if (item) nextLabels.push(item);
        }
      }

      return {
        undoStack: [...s.undoStack.slice(-39), s.project],
        redoStack: [],
        project: {
          ...s.project,
          lots: nextLots,
          labels: nextLabels,
          timelineOrder: nextOrder,
        },
      };
    }),
  reorderTimelineItem: (key, targetVisibleIndex) =>
    set((s) => {
      const fullOrder = getUnifiedTimelineOrder(s.project);
      const visibleLotIds = new Set(s.project.lots.filter((l) => l.visible).map((l) => l.id));
      const visibleLabelIds = new Set(
        s.project.labels.filter((lb) => lb.visible !== false).map((lb) => lb.id)
      );
      const isVisibleKey = (k: string) =>
        (k.startsWith('label:') && visibleLabelIds.has(k.slice(6))) ||
        (k.startsWith('lot:') && visibleLotIds.has(k.slice(4)));

      const visibleKeys = fullOrder.filter(isVisibleKey);
      const fromVisIdx = visibleKeys.indexOf(key);
      if (fromVisIdx < 0) return s;
      const clampedTarget = Math.max(0, Math.min(visibleKeys.length - 1, targetVisibleIndex));
      if (clampedTarget === fromVisIdx) return s;

      // Reorder within visible keys, then re-merge with any hidden lots
      const reorderedVis = [...visibleKeys];
      const [moved] = reorderedVis.splice(fromVisIdx, 1);
      reorderedVis.splice(clampedTarget, 0, moved);

      let visCursor = 0;
      const nextOrder = fullOrder.map((k) => (isVisibleKey(k) ? reorderedVis[visCursor++] : k));

      const lotMap = new Map(s.project.lots.map((l) => [l.id, l]));
      const labelMap = new Map(s.project.labels.map((lb) => [lb.id, lb]));
      const nextLots: LotFeature[] = [];
      const nextLabels: AnimatedLabel[] = [];
      for (const k of nextOrder) {
        if (k.startsWith('lot:')) {
          const item = lotMap.get(k.slice(4));
          if (item) nextLots.push(item);
        } else if (k.startsWith('label:')) {
          const item = labelMap.get(k.slice(6));
          if (item) nextLabels.push(item);
        }
      }

      return {
        undoStack: [...s.undoStack.slice(-39), s.project],
        redoStack: [],
        project: {
          ...s.project,
          lots: nextLots,
          labels: nextLabels,
          timelineOrder: nextOrder,
        },
      };
    }),

  setSelectedTimelineKeys: (keys) =>
    set((s) => {
      const unique = Array.from(new Set(keys));
      const lotIds = unique
        .filter((k) => k.startsWith('lot:'))
        .map((k) => k.slice(4));
      const labelIds = unique
        .filter((k) => k.startsWith('label:'))
        .map((k) => k.slice(6));
      const lastKey = unique[unique.length - 1] ?? null;
      return {
        selectedTimelineKeys: unique,
        selectedLotIds: lotIds,
        selectedLabelIds: labelIds,
        selectedLotId: lotIds.length > 0 ? lotIds[lotIds.length - 1] : s.selectedLotId,
        selectedLabelId:
          labelIds.length > 0 ? labelIds[labelIds.length - 1] : s.selectedLabelId,
        timelineFocus: lastKey
          ? lastKey.startsWith('label:')
            ? 'label'
            : 'lot'
          : 'work_range',
      };
    }),

  selectAllTimelineTracks: () => {
    const s = get();
    const lotMap = new Map(s.project.lots.map((l) => [l.id, l]));
    const labelMap = new Map(s.project.labels.map((lb) => [lb.id, lb]));
    const visibleKeys = getUnifiedTimelineOrder(s.project).filter((k) => {
      if (k.startsWith('lot:')) return Boolean(lotMap.get(k.slice(4))?.visible);
      if (k.startsWith('label:')) {
        const lb = labelMap.get(k.slice(6));
        return Boolean(lb && lb.visible !== false);
      }
      return false;
    });
    if (visibleKeys.length === 0) return 0;
    s.setSelectedTimelineKeys(visibleKeys);
    return visibleKeys.length;
  },

  trimTimelineKeysInOut: (keys, edge, frame, maxFrame) => {
    let trimmedCount = 0;
    set((s) => {
      const lotIdSet = new Set(
        keys.filter((k) => k.startsWith('lot:')).map((k) => k.slice(4))
      );
      const labelIdSet = new Set(
        keys.filter((k) => k.startsWith('label:')).map((k) => k.slice(6))
      );
      const matchedLots = s.project.lots.filter((l) => lotIdSet.has(l.id)).length;
      const matchedLabels = s.project.labels.filter((lb) => labelIdSet.has(lb.id)).length;
      trimmedCount = matchedLots + matchedLabels;
      if (trimmedCount === 0) return s;

      const flushed = flushActiveIntoBins(s.project, {
        currentFrame: s.currentFrame,
        trimStartFrame: s.trimStartFrame,
        trimEndFrame: s.trimEndFrame,
        trimmedViewRange: s.trimmedViewRange,
        kmlLotsBackup: s.kmlLotsBackup,
      });

      const nextLots = flushed.lots.map((l) => {
        if (!lotIdSet.has(l.id)) return l;
        if (edge === 'in') {
          const nextIn = Math.max(0, Math.min(l.animation.outFrame - 2, frame));
          return { ...l, animation: { ...l.animation, inFrame: nextIn } };
        }
        const nextOut = Math.min(maxFrame, Math.max(l.animation.inFrame + 2, frame));
        return { ...l, animation: { ...l.animation, outFrame: nextOut } };
      });

      const nextLabels = flushed.labels.map((lb) => {
        if (!labelIdSet.has(lb.id)) return lb;
        if (edge === 'in') {
          const nextIn = Math.max(0, Math.min(lb.animation.outFrame - 2, frame));
          return { ...lb, animation: { ...lb.animation, inFrame: nextIn } };
        }
        const nextOut = Math.min(maxFrame, Math.max(lb.animation.inFrame + 2, frame));
        return { ...lb, animation: { ...lb.animation, outFrame: nextOut } };
      });

      return {
        undoStack: [...s.undoStack.slice(-39), flushed],
        redoStack: [],
        project: {
          ...flushed,
          lots: nextLots,
          labels: nextLabels,
        },
      };
    });
    return trimmedCount;
  },

  setPendingLandmark: (pt) => set({ pendingLandmark: pt }),
  addLandmark: (lm) =>
    set((s) => {
      if (!s.project.cameraTrack) return s;
      return {
        undoStack: [...s.undoStack.slice(-39), s.project],
        redoStack: [],
        pendingLandmark: null,
        project: {
          ...s.project,
          cameraTrack: {
            ...s.project.cameraTrack,
            landmarks: [...s.project.cameraTrack.landmarks, lm],
          },
        },
      };
    }),
  updateLandmark: (id, patch) =>
    set((s) => {
      if (!s.project.cameraTrack) return s;
      return {
        project: {
          ...s.project,
          cameraTrack: {
            ...s.project.cameraTrack,
            landmarks: s.project.cameraTrack.landmarks.map((l) =>
              l.id === id ? { ...l, ...patch } : l
            ),
          },
        },
      };
    }),
  setLandmarks: (lms) =>
    set((s) => {
      if (!s.project.cameraTrack) return s;
      return {
        undoStack: [...s.undoStack.slice(-39), s.project],
        redoStack: [],
        pendingLandmark: null,
        project: {
          ...s.project,
          cameraTrack: {
            ...s.project.cameraTrack,
            landmarks: lms,
          },
        },
      };
    }),
  removeLandmark: (id) =>
    set((s) => {
      if (!s.project.cameraTrack) return s;
      return {
        undoStack: [...s.undoStack.slice(-39), s.project],
        redoStack: [],
        project: {
          ...s.project,
          cameraTrack: {
            ...s.project.cameraTrack,
            landmarks: s.project.cameraTrack.landmarks.filter((l) => l.id !== id),
          },
        },
      };
    }),
  clearLandmarks: () =>
    set((s) => {
      if (!s.project.cameraTrack) return s;
      return {
        undoStack: [...s.undoStack.slice(-39), s.project],
        redoStack: [],
        pendingLandmark: null,
        project: {
          ...s.project,
          cameraTrack: { ...s.project.cameraTrack, landmarks: [] },
        },
      };
    }),

  updateManualNudge: (patch) =>
    set((s) => {
      if (!s.project.cameraTrack) return s;
      return {
        project: {
          ...s.project,
          cameraTrack: {
            ...s.project.cameraTrack,
            manualNudge: { ...s.project.cameraTrack.manualNudge, ...patch },
          },
        },
      };
    }),
  resetManualNudge: () =>
    set((s) => {
      if (!s.project.cameraTrack) return s;
      return {
        undoStack: [...s.undoStack.slice(-39), s.project],
        redoStack: [],
        project: {
          ...s.project,
          cameraTrack: { ...s.project.cameraTrack, manualNudge: { ...DEFAULT_NUDGE } },
        },
      };
    }),
  setTrackSmoothing: (strength) =>
    set((s) => {
      if (!s.project.cameraTrack) return s;
      return {
        project: {
          ...s.project,
          cameraTrack: {
            ...s.project.cameraTrack,
            smoothingStrength: Math.max(0, Math.min(1, strength)),
          },
        },
      };
    }),
  setFocalLengthMmEq: (mmEq) =>
    set((s) => {
      if (!s.project.cameraTrack) return s;
      const intr = s.project.cameraTrack.intrinsics;
      const clamped = Math.max(14, Math.min(200, mmEq));
      // 35mm full-frame horizontal width = 36.0mm => fx = (mmEq / 36.0) * width
      const fPx = (clamped / 36.0) * intr.width;
      return {
        project: {
          ...s.project,
          cameraTrack: {
            ...s.project.cameraTrack,
            intrinsics: { ...intr, fx: fPx, fy: fPx },
          },
        },
      };
    }),
  setTerrainGrid: (grid) =>
    set((s) => {
      const binId = s.project.activeBinId;
      if (!binId) return { terrainGrid: grid };
      const nextMap = { ...s.terrainGridByBin };
      if (grid) nextMap[binId] = grid;
      else delete nextMap[binId];
      return { terrainGrid: grid, terrainGridByBin: nextMap };
    }),
  requestPinAutoSolve: () => set((s) => ({ pinAutoSolveNonce: s.pinAutoSolveNonce + 1 })),

  pushUndoSnapshot: () =>
    set((s) => {
      const flushed = flushActiveIntoBins(s.project, {
        currentFrame: s.currentFrame,
        trimStartFrame: s.trimStartFrame,
        trimEndFrame: s.trimEndFrame,
        trimmedViewRange: s.trimmedViewRange,
        kmlLotsBackup: s.kmlLotsBackup,
      });
      return {
        undoStack: [...s.undoStack.slice(-39), flushed],
        redoStack: [],
      };
    }),
  undo: () =>
    set((s) => {
      if (s.undoStack.length === 0) return s;
      const prev = s.undoStack[s.undoStack.length - 1];
      const curFlushed = flushActiveIntoBins(s.project, {
        currentFrame: s.currentFrame,
        trimStartFrame: s.trimStartFrame,
        trimEndFrame: s.trimEndFrame,
        trimmedViewRange: s.trimmedViewRange,
        kmlLotsBackup: s.kmlLotsBackup,
      });
      const switched =
        prev.activeBinId !== s.project.activeBinId ||
        prev.activeClipId !== s.project.activeClipId;
      const rt = prev.activeClipId ? s.clipRuntime[prev.activeClipId] : undefined;
      return {
        project: prev,
        undoStack: s.undoStack.slice(0, -1),
        redoStack: [...s.redoStack.slice(-39), curFlushed],
        proxyVideoPath: switched ? (rt?.proxyVideoPath ?? null) : s.proxyVideoPath,
        terrainGrid: prev.activeBinId ? (s.terrainGridByBin[prev.activeBinId] ?? s.terrainGrid) : null,
        seekNonce: switched ? s.seekNonce + 1 : s.seekNonce,
        isPlaying: switched ? false : s.isPlaying,
      };
    }),
  redo: () =>
    set((s) => {
      if (s.redoStack.length === 0) return s;
      const next = s.redoStack[s.redoStack.length - 1];
      const curFlushed = flushActiveIntoBins(s.project, {
        currentFrame: s.currentFrame,
        trimStartFrame: s.trimStartFrame,
        trimEndFrame: s.trimEndFrame,
        trimmedViewRange: s.trimmedViewRange,
        kmlLotsBackup: s.kmlLotsBackup,
      });
      const switched =
        next.activeBinId !== s.project.activeBinId ||
        next.activeClipId !== s.project.activeClipId;
      const rt = next.activeClipId ? s.clipRuntime[next.activeClipId] : undefined;
      return {
        project: next,
        undoStack: [...s.undoStack.slice(-39), curFlushed],
        redoStack: s.redoStack.slice(0, -1),
        proxyVideoPath: switched ? (rt?.proxyVideoPath ?? null) : s.proxyVideoPath,
        terrainGrid: next.activeBinId ? (s.terrainGridByBin[next.activeBinId] ?? s.terrainGrid) : null,
        seekNonce: switched ? s.seekNonce + 1 : s.seekNonce,
        isPlaying: switched ? false : s.isPlaying,
      };
    }),

  updateMapSettings: (patch) =>
    set((s) => ({
      project: {
        ...s.project,
        mapSettings: { ...s.project.mapSettings, ...patch },
      },
    })),
  setAvailableFonts: (fonts) => set({ availableFonts: fonts }),
  addAvailableFont: (family) =>
    set((s) => ({
      availableFonts: s.availableFonts.includes(family)
        ? s.availableFonts
        : [family, ...s.availableFonts],
    })),
}));
