import { create } from 'zustand';
import type {
  AnimatedLabel,
  CameraTrackData,
  KmlPointFeature,
  LandmarkCorrespondence,
  LotFeature,
  LotProject,
  ManualNudge,
  MapProviderSettings,
  SourceVideoMeta,
  Wgs84Origin,
} from '@shared/schema/project.schema';
import type { TerrainHeightGrid } from '../three/TerrainMeshLayer';
import { computeCameraFacingYawDeg } from '../utils/kmlLabels';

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
    version: '1.0',
    name: 'Untitled Lot Project',
    cameraMode: 'tracked_video',
    originWgs84: null,
    kmlSourcePath: null,
    sourceVideo: null,
    cameraTrack: null,
    lots: [],
    labels: [],
    timelineOrder: [],
    mapSettings: { ...DEFAULT_MAP_SETTINGS },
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

  // Actions
  setProject: (proj: LotProject, filePath?: string | null) => void;
  resetProject: () => void;
  setProjectFilePath: (filePath: string | null) => void;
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

export const useProjectStore = create<AppState>((set) => ({
  project: createEmptyProject(),
  undoStack: [],
  redoStack: [],
  projectFilePath: null,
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

  setProject: (proj, filePath = null) =>
    set((s) => {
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
      return {
        project: proj,
        undoStack: [],
        redoStack: [],
        projectFilePath: filePath,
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
      timelineFocus: 'work_range',
      pendingLandmark: null,
      inspectorTab: 'align',
      trackProgress: { active: false, progress: 0, message: '' },
      kmlLotsBackup: [],
      terrainGrid: null,
    })),
  setProjectFilePath: (filePath) => set({ projectFilePath: filePath }),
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
      return {
        activeTrackJobId: jobId ?? s.activeTrackJobId,
        project: {
          ...s.project,
          originWgs84: s.project.originWgs84 ?? originOverride ?? null,
          cameraTrack: track,
          labels: nextLabels,
        },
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
      timelineFocus: id ? 'lot' : 'work_range',
    })),
  setSelectedLotIds: (ids) => set({ selectedLotIds: ids }),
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
      timelineFocus: id ? 'label' : 'work_range',
    })),
  setSelectedLabelIds: (ids) => set({ selectedLabelIds: ids }),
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
  setTerrainGrid: (grid) => set({ terrainGrid: grid }),
  requestPinAutoSolve: () => set((s) => ({ pinAutoSolveNonce: s.pinAutoSolveNonce + 1 })),

  pushUndoSnapshot: () =>
    set((s) => ({
      undoStack: [...s.undoStack.slice(-39), s.project],
      redoStack: [],
    })),
  undo: () =>
    set((s) => {
      if (s.undoStack.length === 0) return s;
      const prev = s.undoStack[s.undoStack.length - 1];
      return {
        project: prev,
        undoStack: s.undoStack.slice(0, -1),
        redoStack: [...s.redoStack.slice(-39), s.project],
      };
    }),
  redo: () =>
    set((s) => {
      if (s.redoStack.length === 0) return s;
      const next = s.redoStack[s.redoStack.length - 1];
      return {
        project: next,
        undoStack: [...s.undoStack.slice(-39), s.project],
        redoStack: s.redoStack.slice(0, -1),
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
