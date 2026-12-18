import type {
  CameraFramePose,
  CameraIntrinsics,
  ExportCodecPreset,
  LandmarkCorrespondence,
  LotFeature,
  SourceVideoMeta,
  Wgs84Origin,
} from '@shared/schema/project.schema';

let cachedBaseUrl = 'http://127.0.0.1:18420';

async function getBaseUrl(): Promise<string> {
  if (typeof window !== 'undefined' && (window as unknown as { lotDesktop?: { getEngineUrl: () => Promise<string> } }).lotDesktop) {
    cachedBaseUrl = await (window as unknown as { lotDesktop: { getEngineUrl: () => Promise<string> } }).lotDesktop.getEngineUrl();
  }
  return cachedBaseUrl;
}

async function postJson<T>(endpoint: string, body: unknown): Promise<T> {
  const base = await getBaseUrl();
  const resp = await fetch(`${base}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(errText || `Engine error ${resp.status}`);
  }
  return resp.json() as Promise<T>;
}

export async function checkEngineHealth(): Promise<{ ok: boolean; version: string; ffmpeg: string | null }> {
  const base = await getBaseUrl();
  const resp = await fetch(`${base}/health`);
  if (!resp.ok) throw new Error('Engine offline');
  return resp.json();
}

export interface CacheInfoResponse {
  cacheDir: string;
  totalBytes: number;
  proxyBytes: number;
  proxyCount: number;
  satBytes: number;
  satCount: number;
  demBytes: number;
  demCount: number;
}

export interface CacheClearResponse {
  cacheDir: string;
  clearedBytes: number;
  filesRemoved: number;
  skippedFiles: number;
  remainingBytes: number;
}

export async function fetchCacheInfo(): Promise<CacheInfoResponse> {
  const base = await getBaseUrl();
  const resp = await fetch(`${base}/cache/info`);
  if (!resp.ok) throw new Error(`Failed reading cache info (${resp.status})`);
  return resp.json();
}

export async function clearEngineCache(): Promise<CacheClearResponse> {
  return postJson<CacheClearResponse>('/cache/clear', {});
}

export async function probeVideoFile(videoPath: string): Promise<SourceVideoMeta> {
  return postJson<SourceVideoMeta>('/probe', { videoPath });
}

export async function generatePreviewProxy(videoPath: string): Promise<{ proxyPath: string }> {
  return postJson<{ proxyPath: string }>('/proxy/generate', { videoPath });
}

export interface ProxyStatusResponse {
  jobId: string;
  status: 'running' | 'completed' | 'failed';
  progress: number;
  message: string;
  proxyPath?: string | null;
  cached?: boolean;
  error?: string | null;
}

export async function startProxyJob(videoPath: string, maxWidth = 1280): Promise<{ jobId: string }> {
  return postJson<{ jobId: string }>('/proxy/start', { videoPath, maxWidth });
}

export async function pollProxyStatus(jobId: string): Promise<ProxyStatusResponse> {
  const base = await getBaseUrl();
  const resp = await fetch(`${base}/proxy/status/${jobId}`);
  if (!resp.ok) throw new Error(`Failed polling proxy status (${resp.status})`);
  return resp.json();
}

export async function generatePreviewProxyWithProgress(
  videoPath: string,
  onProgress?: (progress: number, message: string) => void,
  isCancelled?: () => boolean
): Promise<{ proxyPath: string; cached: boolean }> {
  const { jobId } = await startProxyJob(videoPath);
  while (true) {
    if (isCancelled?.()) {
      throw new Error('Cancelled');
    }
    const st = await pollProxyStatus(jobId);
    if (isCancelled?.()) {
      throw new Error('Cancelled');
    }
    onProgress?.(st.progress, st.message);
    if (st.status === 'completed' && st.proxyPath) {
      return { proxyPath: st.proxyPath, cached: Boolean(st.cached) };
    }
    if (st.status === 'failed') {
      throw new Error(st.error || st.message || 'Proxy generation failed');
    }
    await new Promise((r) => setTimeout(r, 350));
  }
}

export interface KmlParseResponse {
  originWgs84: Wgs84Origin;
  lots: Array<Omit<LotFeature, 'animation'>>;
  points: Array<{
    id: string;
    name: string;
    visible?: boolean;
    lat: number;
    lon: number;
    altMeters: number;
    enu: [number, number, number];
  }>;
}

export async function parseKmlFile(
  kmlPath: string,
  demProvider = 'usgs_3dep_and_terrarium',
  mapboxToken?: string
): Promise<KmlParseResponse> {
  return postJson<KmlParseResponse>('/kml/parse', {
    kmlPath,
    demProvider,
    mapboxToken,
  });
}

export async function startTrackingJob(params: {
  videoPath: string;
  startFrame: number;
  endFrame?: number;
  analysisWidth?: number;
  targetKeyframeFps?: number;
  maxKeyframes?: number;
  originWgs84?: Wgs84Origin | null;
  useTelemetryAutoAlign?: boolean;
}): Promise<{ jobId: string }> {
  return postJson<{ jobId: string }>('/track/start', params);
}

export interface TrackStatusResponse {
  jobId: string;
  status: 'running' | 'completed' | 'failed';
  progress: number;
  message: string;
  error?: string | null;
  result?: {
    status: 'tracked_sfm' | 'geo_aligned';
    elapsedSec: number;
    numKeyframesExtracted: number;
    numKeyframesRegistered: number;
    numPoints3d: number;
    reprojectionErrorPx: number;
    telemetryScaleMeters?: number | null;
    originWgs84?: Wgs84Origin | null;
    intrinsics: CameraIntrinsics;
    sfmFrames: CameraFramePose[];
    frames: CameraFramePose[];
  };
}

export async function pollTrackStatus(jobId: string): Promise<TrackStatusResponse> {
  const base = await getBaseUrl();
  const resp = await fetch(`${base}/track/status/${jobId}`);
  if (!resp.ok) throw new Error(`Failed polling track status (${resp.status})`);
  return resp.json();
}

export async function solveLandmarkAlignment(params: {
  jobId?: string;
  originWgs84: Wgs84Origin;
  intrinsics: CameraIntrinsics;
  sfmFrames?: CameraFramePose[];
  landmarks: LandmarkCorrespondence[];
  demProvider?: string;
  mapboxToken?: string;
}): Promise<{
  status: 'geo_aligned';
  reprojectionErrorPx: number;
  scale: number;
  frames: CameraFramePose[];
}> {
  return postJson('/align/solve', params);
}

export async function getFrameExtractUrl(videoPath: string, frameIndex: number, width = 1280): Promise<string> {
  const base = await getBaseUrl();
  return `${base}/frame/extract?videoPath=${encodeURIComponent(videoPath)}&frameIndex=${frameIndex}&width=${width}`;
}

export async function getStreamMediaUrl(localPath: string): Promise<string> {
  const base = await getBaseUrl();
  return `${base}/media/stream?path=${encodeURIComponent(localPath)}`;
}

export interface TelemetryPreviewResponse {
  available: boolean;
  reason?: string;
  status?: 'geo_aligned';
  originWgs84?: Wgs84Origin;
  intrinsics?: CameraIntrinsics;
  frames?: CameraFramePose[];
}

export async function fetchTelemetryPreview(
  videoPath: string,
  originWgs84?: Wgs84Origin | null
): Promise<TelemetryPreviewResponse> {
  return postJson<TelemetryPreviewResponse>('/track/telemetry-preview', {
    videoPath,
    originWgs84: originWgs84 ?? undefined,
  });
}

export async function autoMatchLandmarks(params: {
  videoPath: string;
  frameIndex: number;
  originWgs84: Wgs84Origin;
  intrinsics: CameraIntrinsics;
  framePose: CameraFramePose;
  lotVerticesWgs84: Array<[number, number]>;
  satelliteProvider?: string;
  demProvider?: string;
  mapboxToken?: string;
}): Promise<{
  landmarks: Array<LandmarkCorrespondence & { source?: string; confidence?: number }>;
}> {
  return postJson('/align/auto-match', params);
}

export async function sampleDemAltitude(
  lat: number,
  lon: number,
  demProvider = 'usgs_3dep_and_terrarium',
  mapboxToken?: string
): Promise<{ altMeters: number }> {
  return postJson('/dem/sample', { lat, lon, demProvider, mapboxToken });
}

export async function fetchTopoContours(params: {
  originWgs84: Wgs84Origin;
  radiusMeters?: number;
  intervalMeters?: number;
  demProvider?: string;
  mapboxToken?: string;
}): Promise<{
  contours: Array<{
    elevationM: number;
    isMajor: boolean;
    pointsEnu: Array<[number, number, number]>;
  }>;
  terrainGrid: {
    rows: number;
    cols: number;
    eMin: number;
    eMax: number;
    nMin: number;
    nMax: number;
    zValues: number[];
  };
}> {
  return postJson('/topo/contours', params);
}

export interface MultiFrameCalibrateResponse {
  available: boolean;
  applied?: boolean;
  confidence?: number;
  focalScale?: number;
  inlierFrameCount?: number;
  reason?: string;
  status?: 'geo_aligned';
  originWgs84?: Wgs84Origin;
  intrinsics?: CameraIntrinsics;
  reprojectionErrorPx?: number;
  visualMatchCount?: number;
  sampledFrames?: number[];
  posOffsetEnu?: [number, number, number];
  yprOffsetDeg?: [number, number, number];
  landmarks?: LandmarkCorrespondence[];
  frames?: CameraFramePose[];
}

export interface AutoCalibrateParams {
  videoPath: string;
  originWgs84?: Wgs84Origin | null;
  lotVerticesWgs84: Array<[number, number]>;
  startFrame: number;
  endFrame: number;
  numSampleFrames?: number;
  satelliteProvider?: string;
  demProvider?: string;
  mapboxToken?: string;
}

export async function autoCalibrateTrack(params: AutoCalibrateParams): Promise<MultiFrameCalibrateResponse> {
  return postJson<MultiFrameCalibrateResponse>('/align/auto-calibrate', params);
}

export interface AutoCalibrateStatusResponse {
  jobId: string;
  status: 'running' | 'completed' | 'failed';
  progress: number;
  message: string;
  error?: string | null;
  result?: MultiFrameCalibrateResponse | null;
}

export async function startAutoCalibrateJob(params: AutoCalibrateParams): Promise<{ jobId: string }> {
  return postJson<{ jobId: string }>('/align/auto-calibrate/start', params);
}

export async function pollAutoCalibrateStatus(jobId: string): Promise<AutoCalibrateStatusResponse> {
  const base = await getBaseUrl();
  const resp = await fetch(`${base}/align/auto-calibrate/status/${jobId}`);
  if (!resp.ok) throw new Error(`Failed polling calibration status (${resp.status})`);
  return resp.json();
}

export async function autoCalibrateTrackWithProgress(
  params: AutoCalibrateParams,
  onProgress?: (progress: number, message: string) => void,
  isCancelled?: () => boolean
): Promise<MultiFrameCalibrateResponse> {
  const { jobId } = await startAutoCalibrateJob(params);
  while (true) {
    if (isCancelled?.()) {
      throw new Error('Cancelled');
    }
    const st = await pollAutoCalibrateStatus(jobId);
    if (isCancelled?.()) {
      throw new Error('Cancelled');
    }
    onProgress?.(st.progress, st.message);
    if (st.status === 'completed' && st.result) {
      return st.result;
    }
    if (st.status === 'failed') {
      throw new Error(st.error || st.message || 'Auto-calibration failed');
    }
    await new Promise((r) => setTimeout(r, 400));
  }
}

export async function startAlphaExport(params: {
  codec: ExportCodecPreset;
  outputPath: string;
  width: number;
  height: number;
  fpsNum: number;
  fpsDen: number;
  sourceVideoPath?: string;
  startFrame?: number;
  timecodeStart?: string | null;
}): Promise<{ exportId: string }> {
  return postJson('/export/start', params);
}

export async function sendExportFrame(exportId: string, rgbaBytes: Uint8ClampedArray): Promise<void> {
  const base = await getBaseUrl();
  const ab = rgbaBytes.buffer.slice(
    rgbaBytes.byteOffset,
    rgbaBytes.byteOffset + rgbaBytes.byteLength
  ) as ArrayBuffer;
  const resp = await fetch(`${base}/export/frame/${exportId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: ab,
  });
  if (!resp.ok) {
    throw new Error(`Export frame failed: ${await resp.text()}`);
  }
}

export async function finishAlphaExport(exportId: string): Promise<{ outputPath: string; framesWritten: number }> {
  return postJson(`/export/finish/${exportId}`, {});
}

export async function abortAlphaExport(exportId: string): Promise<void> {
  await postJson(`/export/abort/${exportId}`, {});
}
