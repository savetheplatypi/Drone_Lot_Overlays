import type { ExportCodecPreset, LotProject } from '@shared/schema/project.schema';
import {
  abortAlphaExport,
  finishAlphaExport,
  sendExportFrame,
  startAlphaExport,
} from '../services/sidecarClient';
import { GeospatialScene } from './GeospatialScene';
import { computeAnimationFactor } from './KmlLotLayer';
import { getSmoothedPoseForFrame } from './poseSmoothing';
import type { TerrainHeightGrid } from './TerrainMeshLayer';

export interface AlphaExportOptions {
  project: LotProject;
  terrainGrid?: TerrainHeightGrid | null;
  codec: ExportCodecPreset;
  outputPath: string;
  startFrame: number;
  endFrame: number;
  onProgress?: (pct: number, currentFrame: number, totalFrames: number) => void;
  signal?: AbortSignal;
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
  const { project, terrainGrid = null, codec, outputPath, startFrame, endFrame, onProgress, signal } =
    opts;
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
  scene.syncTerrainGrid(terrainGrid);
  scene.setTopoVisible(false); // Never export viewport topo lines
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

  // Pre-allocated blank transparent RGBA8 frame for ultra-fast empty lead-in / lead-out encoding
  const blankFrame = new Uint8ClampedArray(width * height * 4);

  try {
    for (let i = 0; i < totalFrames; i++) {
      if (signal?.aborted) {
        await abortAlphaExport(exportId);
        throw new Error('Export cancelled by user.');
      }

      const fIdx = startFrame + i;

      // Fast-path: if no lot and no label is visible on this frame, send pre-allocated blank alpha!
      const anyLotVisible = project.lots.some(
        (l) =>
          l.visible &&
          computeAnimationFactor(
            fIdx,
            l.animation.inFrame,
            l.animation.outFrame,
            l.animation.transitionFrames,
            l.animation.preset
          ) > 0.001
      );
      const anyLabelVisible = project.labels.some(
        (lb) =>
          lb.visible !== false &&
          computeAnimationFactor(
            fIdx,
            lb.animation.inFrame,
            lb.animation.outFrame,
            lb.animation.transitionFrames,
            lb.animation.preset
          ) > 0.001
      );

      if (!anyLotVisible && !anyLabelVisible) {
        await sendExportFrame(exportId, blankFrame);
        if (onProgress) {
          onProgress((i + 1) / totalFrames, i + 1, totalFrames);
        }
        continue;
      }

      const pose = getSmoothedPoseForFrame(track.frames, fIdx, track.smoothingStrength ?? 0.75);
      if (pose) {
        scene.applyCameraPose(pose);
      }

      // Render Three.js 3D polygons & 3D labels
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
