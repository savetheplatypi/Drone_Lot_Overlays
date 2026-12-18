export type CameraMode = 'tracked_video' | 'satellite_flythrough';

export type LotAnimationPreset = 'none' | 'fade' | 'border_draw' | 'wipe';
export type LabelMode = 'callout_underline' | 'ground_plane_3d';
export type LabelAnimationPreset = 'none' | 'fade' | 'underline_reveal' | 'slide_up';

export type ExportCodecPreset =
  | 'prores_4444'
  | 'qtrle_animation'
  | 'preview_mp4'
  | 'png_sequence';

export interface Wgs84Origin {
  lat: number;
  lon: number;
  altMeters: number;
}

export interface SourceVideoMeta {
  path: string;
  width: number;
  height: number;
  fpsNum: number;
  fpsDen: number;
  fps: number;
  frameCount: number;
  durationSec: number;
  timecodeStart?: string | null;
  encoder?: string | null;
  hasEmbeddedDjiTelemetry: boolean;
  srtTelemetryPath?: string | null;
  isBrowserPlayable?: boolean;
}

export interface CameraIntrinsics {
  width: number;
  height: number;
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  k1: number;
  k2: number;
}

export interface CameraFramePose {
  frameIndex: number;
  /** Camera position in local ENU meters (East, North, Up) */
  positionEnu: [number, number, number];
  /** Camera-to-ENU quaternion [x, y, z, w] following Three.js camera convention (+X right, +Y up, -Z forward) */
  quaternionEnu: [number, number, number, number];
  /** OpenCV world-to-camera rotation (3x3 row-major) & translation kept for exact reprojection */
  rMat?: number[];
  tVec?: [number, number, number];
}

export interface LandmarkCorrespondence {
  id: string;
  name?: string;
  lat: number;
  lon: number;
  altMeters: number;
  frameIndex: number;
  /** Pixel coordinates in full source video resolution */
  pixelX: number;
  pixelY: number;
}

export interface ManualNudge {
  /** Offset in ENU meters; offsetEnu[2] acts as Canopy/Ground Height offset */
  offsetEnu: [number, number, number];
  rotationDeg: [number, number, number];
  scale: number;
}

export interface CameraTrackData {
  status: 'untracked' | 'tracked_sfm' | 'geo_aligned';
  intrinsics: CameraIntrinsics;
  /** Raw SfM track before Sim(3) geo-registration */
  sfmFrames?: CameraFramePose[];
  /** Aligned ENU poses (populated once telemetry or landmarks lock the track) */
  frames: CameraFramePose[];
  landmarks: LandmarkCorrespondence[];
  manualNudge: ManualNudge;
  /** Real-time zero-phase Gaussian stabilization strength [0..1] */
  smoothingStrength?: number;
  reprojectionErrorPx?: number | null;
  telemetryScaleMeters?: number | null;
}

export interface LotStyle {
  fillColor: string;
  fillOpacity: number;
  strokeColor: string;
  strokeWidthPx: number;
  strokeOpacity: number;
  dashed: boolean;
  /** 'slope_plane' keeps surveyor edges crisp & white border 100% flush on steep hillsides; 'raw_dem' conforms to every DEM bump */
  surfaceMode?: 'slope_plane' | 'raw_dem';
}

export interface LotAnimation {
  inFrame: number;
  outFrame: number;
  preset: LotAnimationPreset;
  transitionFrames: number;
}

export interface LotFeature {
  id: string;
  name: string;
  visible: boolean;
  acreage: number;
  verticesWgs84: Array<[number, number]>; // [lon, lat]
  drapedVerticesEnu: Array<[number, number, number]>;
  centroidEnu: [number, number, number];
  style: LotStyle;
  animation: LotAnimation;
}

export interface LabelAnimation {
  inFrame: number;
  outFrame: number;
  preset: LabelAnimationPreset;
  transitionFrames: number;
}

export interface KmlPointFeature {
  id: string;
  name: string;
  visible?: boolean;
  lat: number;
  lon: number;
  altMeters: number;
  enu: [number, number, number];
}

export interface AnimatedLabel {
  id: string;
  lotId?: string | null;
  visible?: boolean;
  text: string;
  mode: LabelMode;
  anchorEnu: [number, number, number];
  /** Screen/local offset in meters for fine label placement */
  offsetEnu: [number, number, number];
  /** When true (default), dragging in viewport clamps label onto the 3D DEM ground surface */
  clampToGround?: boolean;
  /** Spin rotation in degrees around the lot normal (or screen tilt for callout) */
  rotationDeg: number;
  /** Pitch stand-up tilt in degrees for ground_plane_3d (0° = flat on slope, 90° = upright billboard) */
  pitchDeg?: number;
  /** Bank / roll tilt in degrees for ground_plane_3d */
  rollDeg?: number;
  /** Scale multiplier for ground_plane_3d world size or callout size */
  scale: number;
  /** When true (default), automatically scales distant labels proportionally with camera distance so far peaks stay crisp at 100% */
  autoScaleByDistance?: boolean;
  fontFamily: string;
  fontWeight: number;
  fontItalic: boolean;
  fontSize: number;
  fontColor: string;
  accentColor: string;
  dotColor: string;
  animation: LabelAnimation;
}

export interface MapProviderSettings {
  satelliteProvider: 'esri' | 'usgs_naip' | 'mapbox' | 'maptiler' | 'google' | 'custom';
  demProvider: 'usgs_3dep_and_terrarium' | 'aws_terrarium' | 'mapbox_terrain';
  mapboxToken?: string;
  maptilerKey?: string;
  googleMapsKey?: string;
  customSatelliteUrl?: string;
}

export interface ClipLayerOverride {
  visible: boolean;
  inFrame: number;
  outFrame: number;
}

export interface ClipLotOverride extends ClipLayerOverride {
  animationPreset?: LotAnimationPreset;
  transitionFrames?: number;
}

export interface ClipLabelOverride extends ClipLayerOverride {
  scale?: number;
  rotationDeg?: number;
  pitchDeg?: number;
  rollDeg?: number;
  anchorEnu?: [number, number, number];
  offsetEnu?: [number, number, number];
}

export interface ProjectClip {
  id: string;
  name: string;
  videoPath: string;
  sourceVideo: SourceVideoMeta | null;
  cameraTrack: CameraTrackData | null;
  savedFrame: number;
  trimStartFrame: number;
  trimEndFrame: number;
  trimmedViewRange?: { start: number; end: number } | null;
  timelineOrder?: string[];
  /** Per-clip visibility, In/Out timing & animation preset/duration keyed by lotId */
  lotOverrides: Record<string, ClipLotOverride>;
  /** Per-clip visibility, In/Out timing, scale & 3D orientation/placement keyed by labelId */
  labelOverrides: Record<string, ClipLabelOverride>;
}

export interface KmlBin {
  id: string;
  name: string;
  /** Null only for the temporary "Unassigned" bin when videos are imported before any KML */
  kmlSourcePath: string | null;
  originWgs84: Wgs84Origin | null;
  lots: LotFeature[];
  labels: AnimatedLabel[];
  kmlPoints: KmlPointFeature[];
  kmlLotsBackup?: LotFeature[];
  clips: ProjectClip[];
}

export interface LotProject {
  version: '1.0' | '1.1';
  name: string;
  cameraMode: CameraMode;
  originWgs84: Wgs84Origin | null;
  kmlSourcePath?: string | null;
  sourceVideo: SourceVideoMeta | null;
  cameraTrack: CameraTrackData | null;
  lots: LotFeature[];
  labels: AnimatedLabel[];
  /** Imported KML/KMZ <Point> text placemarks with exact 3D DEM ground coordinates */
  kmlPoints?: KmlPointFeature[];
  /** Unified top-to-bottom timeline stacking order mixing lots & labels ("lot:<id>" | "label:<id>") */
  timelineOrder?: string[];
  /** Saved playhead frame & work range so reopening a project resumes at the exact same spot */
  savedFrame?: number;
  savedTrimStartFrame?: number;
  savedTrimEndFrame?: number;
  /** Optional saved "Trim Comp to Work Area" view window */
  savedTrimmedViewRange?: { start: number; end: number } | null;
  /** Multi-KML / Multi-Clip workspace bins (v1.1+) */
  kmlBins?: KmlBin[];
  activeBinId?: string | null;
  activeClipId?: string | null;
  mapSettings: MapProviderSettings;
}
