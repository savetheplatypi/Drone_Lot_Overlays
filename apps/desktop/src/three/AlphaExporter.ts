import type {
  CameraFramePose,
  ExportCodecPreset,
  LotProject,
} from '@shared/schema/project.schema';
import {
  abortAlphaExport,
  finishAlphaExport,
  sendExportFrame,
  startAlphaExport,
} from '../services/sidecarClient';
import { GeospatialScene } from './GeospatialScene';

export interface AlphaExportOptions {
  project: LotProject;
  codec: ExportCodecPreset;
  outputPath: string;
  startFrame: number;
  endFrame: number;
  onProgress?: (pct: number, currentFrame: number, totalFrames: number) => void;
  signal?: AbortSignal;
}

function findPoseForFrame(frames: CameraFramePose[], frameIndex: number): CameraFramePose | null {
  if (!frames.length) return null;
  // Direct lookup fast-path
  const firstIdx = frames[0].frameIndex;
  const guess = frameIndex - firstIdx;
  if (guess >= 0 && guess < frames.length && frames[guess].frameIndex === frameIndex) {
    return frames[guess];
  }
  // Nearest frame fallback
  let best = frames[0];
  let bestDist = Math.abs(frames[0].frameIndex - frameIndex);
  for (let i = 1; i < frames.length; i++) {
    const d = Math.abs(frames[i].frameIndex - frameIndex);
    if (d < bestDist) {
      best = frames[i];
      bestDist = d;
    }
  }
  return best;
}

/**
 * Offscreen 4K Straight-Alpha Exporter:
 * Steps frame-by-frame across [startFrame, endFrame] at exact source resolution,
 * composites Three.js WebGL 3D overlays + vector 2D Callout labels onto a straight-alpha
 * 2D Canvas, and streams raw RGBA8 frames directly into the local LGPL FFmpeg pipe.
 */
export async function runAlphaExport(opts: AlphaExportOptions): Promise<{
  outputPath: string;
  framesWritten: number;
}> {
  const { project, codec, outputPath, startFrame, endFrame, onProgress, signal } = opts;
  const video = project.sourceVideo;
  const track = project.cameraTrack;
  if (!video || !track || track.frames.length === 0) {
    throw new Error('Cannot export: load a video and complete 3D tracking first.');
  }

  const width = video.width;
  const height = video.height;
  const totalFrames = Math.max(1, endFrame - startFrame + 1);

  const webglCanvas = document.createElement('canvas');
  webglCanvas.width = width;
  webglCanvas.height = height;

  // Composite canvas: HTML5 2D getImageData() returns clean straight (non-premultiplied) RGBA8
  const compCanvas = document.createElement('canvas');
  compCanvas.width = width;
  compCanvas.height = height;
  const compCtx = compCanvas.getContext('2d', { willReadFrequently: true });
  if (!compCtx) throw new Error('Failed to create 2D composite canvas context.');

  const scene = new GeospatialScene(webglCanvas, width, height);
  scene.applyIntrinsics(track.intrinsics);
  scene.applyManualNudge(track.manualNudge);
  scene.syncContent(project.lots, project.labels);

  const { exportId } = await startAlphaExport({
    codec,
    outputPath,
    width,
    height,
    fpsNum: video.fpsNum,
    fpsDen: video.fpsDen,
    sourceVideoPath: video.path,
    startFrame,
    timecodeStart: video.timecodeStart ?? undefined,
  });

  try {
    for (let i = 0; i < totalFrames; i++) {
      if (signal?.aborted) {
        await abortAlphaExport(exportId);
        throw new Error('Export cancelled by user.');
      }

      const fIdx = startFrame + i;
      const pose = findPoseForFrame(track.frames, fIdx);
      if (pose) {
        scene.applyCameraPose(pose);
      }

      // Render Three.js 3D polygons & 3D ground-plane text
      scene.renderFrame(fIdx, project.lots, project.labels, null);

      // Composite WebGL output + razor-sharp vector 2D Callout labels in straight RGBA
      compCtx.clearRect(0, 0, width, height);
      compCtx.drawImage(webglCanvas, 0, 0, width, height);
      scene.labelLayer.draw2dCalloutLabels(
        compCtx,
        project.labels,
        fIdx,
        scene.camera,
        scene.worldGroup.matrixWorld,
        width,
        height
      );

      const imgData = compCtx.getImageData(0, 0, width, height);
      await sendExportFrame(exportId, imgData.data);

      onProgress?.((i + 1) / totalFrames, i + 1, totalFrames);
      // Yield briefly to keep UI responsive during 4K export
      if (i % 2 === 0) {
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    return await finishAlphaExport(exportId);
  } catch (err) {
    await abortAlphaExport(exportId).catch(() => {});
    throw err;
  } finally {
    scene.dispose();
  }
}
