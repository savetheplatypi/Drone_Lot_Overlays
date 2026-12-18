import type {
  AnimatedLabel,
  ClipLabelOverride,
  ClipLotOverride,
  KmlBin,
  LotFeature,
  LotProject,
  ProjectClip,
} from '@shared/schema/project.schema';

export type ClipProcessPhase =
  | 'idle'
  | 'probing'
  | 'proxying'
  | 'tracking'
  | 'ready'
  | 'needs_track'
  | 'error';

export interface ClipRuntimeState {
  proxyVideoPath: string | null;
  thumbnailUrl: string | null;
  phase: ClipProcessPhase;
  progress: number;
  message: string;
  error?: string | null;
}

export interface BinLotStyleTemplate {
  style: LotFeature['style'];
  animationPreset: LotFeature['animation']['preset'];
  transitionFrames: number;
}

export interface BinLabelStyleTemplate {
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
  pitchDeg?: number;
  rollDeg?: number;
  clampToGround?: boolean;
  hoverHeightZ: number;
  animationPreset: AnimatedLabel['animation']['preset'];
  transitionFrames: number;
}

export interface BinStyleTemplate {
  lotStyle: BinLotStyleTemplate | null;
  labelStyle: BinLabelStyleTemplate | null;
}

export const UNASSIGNED_BIN_NAME = 'Unassigned Clips';

export function makeBinId(): string {
  return `bin_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function makeClipId(): string {
  return `clip_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function fileNameFromPath(p: string | null | undefined): string {
  if (!p) return '';
  return p.split(/[\\/]/).pop() ?? p;
}

export function fileStemFromPath(p: string | null | undefined): string {
  const base = fileNameFromPath(p);
  return base.replace(/\.[^.]+$/, '') || base;
}

export function normalizePathKey(p: string): string {
  return p.replace(/\\/g, '/').toLowerCase();
}

export function createEmptyClip(videoPath: string): ProjectClip {
  return {
    id: makeClipId(),
    name: fileNameFromPath(videoPath) || 'Drone Clip',
    videoPath,
    sourceVideo: null,
    cameraTrack: null,
    savedFrame: 0,
    trimStartFrame: 0,
    trimEndFrame: 300,
    trimmedViewRange: null,
    timelineOrder: undefined,
    lotOverrides: {},
    labelOverrides: {},
  };
}

export function extractBinStyleTemplate(bin: KmlBin): BinStyleTemplate {
  const srcLot = bin.lots.find((l) => l.visible) ?? bin.lots[0] ?? null;
  const srcLabel = bin.labels.find((lb) => lb.visible !== false) ?? bin.labels[0] ?? null;

  return {
    lotStyle: srcLot
      ? {
          style: { ...srcLot.style },
          animationPreset: srcLot.animation.preset,
          transitionFrames: srcLot.animation.transitionFrames,
        }
      : null,
    labelStyle: srcLabel
      ? {
          mode: srcLabel.mode,
          fontFamily: srcLabel.fontFamily,
          fontWeight: srcLabel.fontWeight,
          fontItalic: srcLabel.fontItalic,
          fontSize: srcLabel.fontSize,
          fontColor: srcLabel.fontColor,
          accentColor: srcLabel.accentColor,
          dotColor: srcLabel.dotColor,
          scale: srcLabel.scale,
          autoScaleByDistance: srcLabel.autoScaleByDistance,
          pitchDeg: srcLabel.pitchDeg,
          rollDeg: srcLabel.rollDeg,
          clampToGround: srcLabel.clampToGround,
          hoverHeightZ: srcLabel.offsetEnu[2],
          animationPreset: srcLabel.animation.preset,
          transitionFrames: srcLabel.animation.transitionFrames,
        }
      : null,
  };
}

export function applyStyleTemplateToLotsAndLabels(
  lots: LotFeature[],
  labels: AnimatedLabel[],
  template: BinStyleTemplate
): { lots: LotFeature[]; labels: AnimatedLabel[] } {
  const nextLots = template.lotStyle
    ? lots.map((l) => ({
        ...l,
        style: { ...template.lotStyle!.style },
        animation: {
          ...l.animation,
          preset: template.lotStyle!.animationPreset,
          transitionFrames: template.lotStyle!.transitionFrames,
        },
      }))
    : lots;

  const nextLabels = template.labelStyle
    ? labels.map((lb) => ({
        ...lb,
        mode: template.labelStyle!.mode,
        fontFamily: template.labelStyle!.fontFamily,
        fontWeight: template.labelStyle!.fontWeight,
        fontItalic: template.labelStyle!.fontItalic,
        fontSize: template.labelStyle!.fontSize,
        fontColor: template.labelStyle!.fontColor,
        accentColor: template.labelStyle!.accentColor,
        dotColor: template.labelStyle!.dotColor,
        scale: template.labelStyle!.scale,
        autoScaleByDistance: template.labelStyle!.autoScaleByDistance,
        pitchDeg: template.labelStyle!.pitchDeg,
        rollDeg: template.labelStyle!.rollDeg,
        clampToGround: template.labelStyle!.clampToGround,
        offsetEnu: [
          lb.offsetEnu[0],
          lb.offsetEnu[1],
          template.labelStyle!.hoverHeightZ,
        ] as [number, number, number],
        animation: {
          ...lb.animation,
          preset: template.labelStyle!.animationPreset,
          transitionFrames: template.labelStyle!.transitionFrames,
        },
      }))
    : labels;

  return { lots: nextLots, labels: nextLabels };
}

export function buildDefaultClipOverrides(
  lots: LotFeature[],
  labels: AnimatedLabel[],
  maxFrame: number
): {
  lotOverrides: Record<string, ClipLotOverride>;
  labelOverrides: Record<string, ClipLabelOverride>;
} {
  const lotOverrides: Record<string, ClipLotOverride> = {};
  for (const l of lots) {
    lotOverrides[l.id] = {
      visible: l.visible,
      inFrame: 0,
      outFrame: Math.max(1, maxFrame),
      animationPreset: l.animation.preset,
      transitionFrames: l.animation.transitionFrames,
    };
  }
  const labelOverrides: Record<string, ClipLabelOverride> = {};
  for (const lb of labels) {
    labelOverrides[lb.id] = {
      visible: lb.visible !== false,
      inFrame: 0,
      outFrame: Math.max(1, maxFrame),
      scale: lb.scale,
      rotationDeg: lb.rotationDeg,
      pitchDeg: lb.pitchDeg,
      rollDeg: lb.rollDeg,
      anchorEnu: [...lb.anchorEnu] as [number, number, number],
      offsetEnu: [...lb.offsetEnu] as [number, number, number],
    };
  }
  return { lotOverrides, labelOverrides };
}

export interface MaterializedClipState {
  originWgs84: KmlBin['originWgs84'];
  kmlSourcePath: string | null;
  sourceVideo: ProjectClip['sourceVideo'];
  cameraTrack: ProjectClip['cameraTrack'];
  lots: LotFeature[];
  labels: AnimatedLabel[];
  kmlPoints: KmlBin['kmlPoints'];
  timelineOrder: string[];
  savedFrame: number;
  trimStartFrame: number;
  trimEndFrame: number;
  trimmedViewRange: { start: number; end: number } | null;
  kmlLotsBackup: LotFeature[];
}

/**
 * Combines a KmlBin's shared geometry & styles with a specific ProjectClip's
 * per-clip camera track, work range, timeline order, visibility, and In/Out frames.
 */
export function materializeClipFromBin(
  bin: KmlBin | null,
  clip: ProjectClip | null
): MaterializedClipState {
  if (!bin) {
    return {
      originWgs84: null,
      kmlSourcePath: null,
      sourceVideo: null,
      cameraTrack: null,
      lots: [],
      labels: [],
      kmlPoints: [],
      timelineOrder: [],
      savedFrame: 0,
      trimStartFrame: 0,
      trimEndFrame: 300,
      trimmedViewRange: null,
      kmlLotsBackup: [],
    };
  }

  const maxF = clip?.sourceVideo ? Math.max(1, clip.sourceVideo.frameCount - 1) : 300;
  const trimIn = clip ? Math.max(0, Math.min(maxF - 1, Math.round(clip.trimStartFrame))) : 0;
  const trimOut = clip
    ? Math.max(trimIn + 1, Math.min(maxF, Math.round(clip.trimEndFrame || maxF)))
    : maxF;
  const rawView = clip?.trimmedViewRange ?? null;
  const trimmedViewRange =
    rawView && rawView.end > rawView.start
      ? {
          start: Math.max(0, Math.min(maxF - 1, Math.round(rawView.start))),
          end: Math.max(1, Math.min(maxF, Math.round(rawView.end))),
        }
      : null;
  const savedFrame = clip
    ? trimmedViewRange
      ? Math.max(trimmedViewRange.start, Math.min(trimmedViewRange.end, Math.round(clip.savedFrame)))
      : Math.max(0, Math.min(maxF, Math.round(clip.savedFrame)))
    : 0;

  const lots: LotFeature[] = bin.lots.map((l) => {
    const ov = clip?.lotOverrides?.[l.id];
    const inFrame = ov ? Math.max(0, Math.min(maxF - 1, Math.round(ov.inFrame))) : 0;
    const outFrame = ov
      ? Math.max(inFrame + 1, Math.min(maxF, Math.round(ov.outFrame)))
      : maxF;
    return {
      ...l,
      visible: ov ? ov.visible : l.visible,
      animation: {
        ...l.animation,
        preset: ov?.animationPreset ?? l.animation.preset,
        transitionFrames: ov?.transitionFrames ?? l.animation.transitionFrames,
        inFrame,
        outFrame,
      },
    };
  });

  const labels: AnimatedLabel[] = bin.labels.map((lb) => {
    const ov = clip?.labelOverrides?.[lb.id];
    const inFrame = ov ? Math.max(0, Math.min(maxF - 1, Math.round(ov.inFrame))) : 0;
    const outFrame = ov
      ? Math.max(inFrame + 1, Math.min(maxF, Math.round(ov.outFrame)))
      : maxF;
    return {
      ...lb,
      visible: ov ? ov.visible : lb.visible !== false,
      scale: ov?.scale !== undefined ? ov.scale : lb.scale,
      rotationDeg: ov?.rotationDeg !== undefined ? ov.rotationDeg : lb.rotationDeg,
      pitchDeg: ov?.pitchDeg !== undefined ? ov.pitchDeg : lb.pitchDeg,
      rollDeg: ov?.rollDeg !== undefined ? ov.rollDeg : lb.rollDeg,
      anchorEnu: ov?.anchorEnu
        ? ([...ov.anchorEnu] as [number, number, number])
        : lb.anchorEnu,
      offsetEnu: ov?.offsetEnu
        ? ([...ov.offsetEnu] as [number, number, number])
        : lb.offsetEnu,
      animation: {
        ...lb.animation,
        inFrame,
        outFrame,
      },
    };
  });

  const defaultOrder = [
    ...labels.map((lb) => `label:${lb.id}`),
    ...lots.map((l) => `lot:${l.id}`),
  ];

  return {
    originWgs84: bin.originWgs84,
    kmlSourcePath: bin.kmlSourcePath,
    sourceVideo: clip?.sourceVideo ?? null,
    cameraTrack: clip?.cameraTrack ?? null,
    lots,
    labels,
    kmlPoints: bin.kmlPoints ?? [],
    timelineOrder: clip?.timelineOrder && clip.timelineOrder.length > 0 ? clip.timelineOrder : defaultOrder,
    savedFrame,
    trimStartFrame: trimIn,
    trimEndFrame: trimOut,
    trimmedViewRange:
      trimmedViewRange && trimmedViewRange.end > trimmedViewRange.start ? trimmedViewRange : null,
    kmlLotsBackup: bin.kmlLotsBackup ?? [],
  };
}

/**
 * Produces a standalone materialized LotProject for any (binId, clipId) pair —
 * used by Batch Export to render any clip in any KML bin without disturbing the live viewport!
 */
export function buildMaterializedLotProject(
  project: LotProject,
  binId: string,
  clipId: string
): {
  materialized: LotProject;
  trimStartFrame: number;
  trimEndFrame: number;
} | null {
  const bins = project.kmlBins ?? [];
  const bin = bins.find((b) => b.id === binId) ?? null;
  const clip = bin?.clips.find((c) => c.id === clipId) ?? null;
  if (!bin || !clip) return null;

  const mat = materializeClipFromBin(bin, clip);
  return {
    materialized: {
      ...project,
      originWgs84: mat.originWgs84,
      kmlSourcePath: mat.kmlSourcePath,
      sourceVideo: mat.sourceVideo,
      cameraTrack: mat.cameraTrack,
      lots: mat.lots,
      labels: mat.labels,
      kmlPoints: mat.kmlPoints,
      timelineOrder: mat.timelineOrder,
    },
    trimStartFrame: mat.trimStartFrame,
    trimEndFrame: mat.trimEndFrame,
  };
}

export interface FlushRuntimeFields {
  currentFrame: number;
  trimStartFrame: number;
  trimEndFrame: number;
  trimmedViewRange: { start: number; end: number } | null;
  kmlLotsBackup?: LotFeature[];
}

/**
 * Synchronizes the currently active top-level project fields back into `project.kmlBins`:
 * - Shared bin fields (lot geometry & styles, label definitions & styles, origin, kmlPoints)
 *   are updated on the active `KmlBin`, while preserving each bin item's canonical default `visible`
 *   so hiding a layer on Clip A does not hide it on Clip B.
 * - Per-clip fields (sourceVideo, cameraTrack, work range, playhead, timelineOrder, and per-layer
 *   visibility + In/Out overrides) are written strictly onto the active `ProjectClip`.
 */
export function flushActiveIntoBins(
  project: LotProject,
  runtime: FlushRuntimeFields
): LotProject {
  const bins = project.kmlBins;
  const activeBinId = project.activeBinId;
  if (!bins || bins.length === 0 || !activeBinId) {
    return project;
  }

  const activeBinIdx = bins.findIndex((b) => b.id === activeBinId);
  if (activeBinIdx < 0) return project;

  const existingBin = bins[activeBinIdx];
  const existingLotMap = new Map(existingBin.lots.map((l) => [l.id, l]));
  const existingLabelMap = new Map(existingBin.labels.map((lb) => [lb.id, lb]));
  const hasActiveClip = Boolean(
    project.activeClipId && existingBin.clips.some((c) => c.id === project.activeClipId)
  );

  // Shared bin lots: keep shared geometry & fill/border/surface style synced across the KML bin,
  // while keeping per-clip visibility, In/Out timing, and animation preset/duration in lotOverrides!
  const nextBinLots: LotFeature[] = project.lots.map((l) => {
    const prev = existingLotMap.get(l.id);
    if (hasActiveClip && prev) {
      return {
        ...l,
        visible: prev.visible,
        animation: { ...prev.animation },
      };
    }
    return l;
  });

  // Shared bin labels: keep shared styling (text, mode, font, colors, animation preset/duration)
  // synced across the KML bin, while keeping per-clip scale, orientation (rotation/pitch/roll),
  // placement (anchor/offset), visibility & In/Out strictly in each clip's labelOverrides!
  const nextBinLabels: AnimatedLabel[] = project.labels.map((lb) => {
    const prev = existingLabelMap.get(lb.id);
    if (hasActiveClip && prev) {
      return {
        ...lb,
        visible: prev.visible !== false,
        scale: prev.scale,
        rotationDeg: prev.rotationDeg,
        pitchDeg: prev.pitchDeg,
        rollDeg: prev.rollDeg,
        anchorEnu: prev.anchorEnu,
        offsetEnu: prev.offsetEnu,
      };
    }
    return {
      ...lb,
      visible: lb.visible !== false,
    };
  });

  const nextClips: ProjectClip[] = existingBin.clips.map((c) => {
    if (c.id !== project.activeClipId) return c;
    const lotOverrides: Record<string, ClipLotOverride> = {};
    for (const l of project.lots) {
      lotOverrides[l.id] = {
        visible: l.visible,
        inFrame: l.animation.inFrame,
        outFrame: l.animation.outFrame,
        animationPreset: l.animation.preset,
        transitionFrames: l.animation.transitionFrames,
      };
    }
    const labelOverrides: Record<string, ClipLabelOverride> = {};
    for (const lb of project.labels) {
      labelOverrides[lb.id] = {
        visible: lb.visible !== false,
        inFrame: lb.animation.inFrame,
        outFrame: lb.animation.outFrame,
        scale: lb.scale,
        rotationDeg: lb.rotationDeg,
        pitchDeg: lb.pitchDeg,
        rollDeg: lb.rollDeg,
        anchorEnu: [...lb.anchorEnu] as [number, number, number],
        offsetEnu: [...lb.offsetEnu] as [number, number, number],
      };
    }
    return {
      ...c,
      sourceVideo: project.sourceVideo ?? c.sourceVideo,
      cameraTrack: project.cameraTrack,
      savedFrame: runtime.currentFrame,
      trimStartFrame: runtime.trimStartFrame,
      trimEndFrame: runtime.trimEndFrame,
      trimmedViewRange: runtime.trimmedViewRange,
      timelineOrder: project.timelineOrder,
      lotOverrides,
      labelOverrides,
    };
  });

  const updatedBin: KmlBin = {
    ...existingBin,
    originWgs84: project.originWgs84 ?? existingBin.originWgs84,
    kmlSourcePath: project.kmlSourcePath ?? existingBin.kmlSourcePath,
    lots: nextBinLots,
    labels: nextBinLabels,
    kmlPoints: project.kmlPoints ?? existingBin.kmlPoints,
    kmlLotsBackup:
      runtime.kmlLotsBackup && runtime.kmlLotsBackup.length > 0
        ? runtime.kmlLotsBackup
        : existingBin.kmlLotsBackup,
    clips: nextClips,
  };

  const nextBins = [...bins];
  nextBins[activeBinIdx] = updatedBin;

  return {
    ...project,
    version: '1.1',
    kmlBins: nextBins,
  };
}

/**
 * Ensures any opened `.lotproj` (including legacy v1.0 single-clip files) has valid `kmlBins`,
 * `activeBinId`, `activeClipId`, and materialized active fields.
 */
export function ensureProjectBins(raw: LotProject): LotProject {
  if (raw.kmlBins && raw.kmlBins.length > 0) {
    const activeBin =
      raw.kmlBins.find((b) => b.id === raw.activeBinId) ?? raw.kmlBins[0];
    const activeClip =
      activeBin.clips.find((c) => c.id === raw.activeClipId) ?? activeBin.clips[0] ?? null;
    const mat = materializeClipFromBin(activeBin, activeClip);
    return {
      ...raw,
      version: '1.1',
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
      savedFrame: mat.savedFrame,
      savedTrimStartFrame: mat.trimStartFrame,
      savedTrimEndFrame: mat.trimEndFrame,
      savedTrimmedViewRange: mat.trimmedViewRange,
    };
  }

  // Legacy v1.0 project migration
  const hasKml = Boolean(
    raw.kmlSourcePath || raw.lots.length > 0 || raw.labels.length > 0 || raw.originWgs84
  );
  const hasVideo = Boolean(raw.sourceVideo);

  if (!hasKml && !hasVideo) {
    return {
      ...raw,
      version: '1.1',
      kmlBins: [],
      activeBinId: null,
      activeClipId: null,
    };
  }

  const binId = makeBinId();
  const clipId = hasVideo ? makeClipId() : null;
  const maxF = raw.sourceVideo ? Math.max(1, raw.sourceVideo.frameCount - 1) : 300;

  const clips: ProjectClip[] = [];
  if (raw.sourceVideo && clipId) {
    const lotOverrides: Record<string, ClipLotOverride> = {};
    for (const l of raw.lots) {
      lotOverrides[l.id] = {
        visible: l.visible,
        inFrame: l.animation.inFrame,
        outFrame: l.animation.outFrame,
        animationPreset: l.animation.preset,
        transitionFrames: l.animation.transitionFrames,
      };
    }
    const labelOverrides: Record<string, ClipLabelOverride> = {};
    for (const lb of raw.labels) {
      labelOverrides[lb.id] = {
        visible: lb.visible !== false,
        inFrame: lb.animation.inFrame,
        outFrame: lb.animation.outFrame,
        scale: lb.scale,
        rotationDeg: lb.rotationDeg,
        pitchDeg: lb.pitchDeg,
        rollDeg: lb.rollDeg,
        anchorEnu: [...lb.anchorEnu] as [number, number, number],
        offsetEnu: [...lb.offsetEnu] as [number, number, number],
      };
    }
    clips.push({
      id: clipId,
      name: fileNameFromPath(raw.sourceVideo.path) || 'Drone Clip',
      videoPath: raw.sourceVideo.path,
      sourceVideo: raw.sourceVideo,
      cameraTrack: raw.cameraTrack,
      savedFrame: raw.savedFrame ?? 0,
      trimStartFrame: raw.savedTrimStartFrame ?? 0,
      trimEndFrame: raw.savedTrimEndFrame ?? maxF,
      trimmedViewRange: raw.savedTrimmedViewRange ?? null,
      timelineOrder: raw.timelineOrder,
      lotOverrides,
      labelOverrides,
    });
  }

  const migratedBin: KmlBin = {
    id: binId,
    name: raw.kmlSourcePath
      ? fileStemFromPath(raw.kmlSourcePath)
      : hasKml
        ? 'KML Lot Group'
        : UNASSIGNED_BIN_NAME,
    kmlSourcePath: raw.kmlSourcePath ?? null,
    originWgs84: raw.originWgs84,
    lots: raw.lots,
    labels: raw.labels,
    kmlPoints: raw.kmlPoints ?? [],
    kmlLotsBackup: raw.lots.map((l) => ({
      ...l,
      style: { ...l.style },
      animation: { ...l.animation },
    })),
    clips,
  };

  return {
    ...raw,
    version: '1.1',
    kmlBins: [migratedBin],
    activeBinId: binId,
    activeClipId: clipId,
  };
}
