import * as THREE from 'three';
import type { CameraFramePose } from '@shared/schema/project.schema';

/**
 * Find the exact (or nearest) raw pose index for `frameIndex`.
 */
export function findPoseIndexForFrame(frames: CameraFramePose[], frameIndex: number): number {
  if (!frames.length) return -1;
  const firstIdx = frames[0].frameIndex;
  const guess = frameIndex - firstIdx;
  if (guess >= 0 && guess < frames.length && frames[guess].frameIndex === frameIndex) {
    return guess;
  }
  let best = 0;
  let bestDist = Math.abs(frames[0].frameIndex - frameIndex);
  for (let i = 1; i < frames.length; i++) {
    const d = Math.abs(frames[i].frameIndex - frameIndex);
    if (d < bestDist) {
      best = i;
      bestDist = d;
    }
  }
  return best;
}

/**
 * Zero-phase real-time Gaussian camera track smoother (position + quaternion).
 *
 * `strength` in [0..1]:
 * - 0.0 = raw per-frame poses (no smoothing)
 * - 0.4 = light gimbal-butter smoothing (~sigma 7 frames)
 * - 1.0 = ultra-heavy stabilization (~sigma 28 frames)
 *
 * Used identically in VideoViewport AND AlphaExporter so preview matches export 100%.
 */
export function getSmoothedPoseForFrame(
  frames: CameraFramePose[],
  frameIndex: number,
  strength = 0
): CameraFramePose | null {
  const centerIdx = findPoseIndexForFrame(frames, frameIndex);
  if (centerIdx < 0) return null;
  const base = frames[centerIdx];
  if (strength <= 0.005 || frames.length < 3) return base;

  // Map strength [0..1] quadratically to Gaussian sigma [0.5 .. 30] frames
  const sigma = 0.5 + strength * strength * 30.0;
  const radius = Math.min(45, Math.max(1, Math.round(sigma * 2.2)));

  let wSum = 0;
  let px = 0,
    py = 0,
    pz = 0;
  let qx = 0,
    qy = 0,
    qz = 0,
    qw = 0;

  const refQ = base.quaternionEnu;
  const lastIdx = frames.length - 1;

  for (let d = -radius; d <= radius; d++) {
    const idx = Math.max(0, Math.min(lastIdx, centerIdx + d));
    const f = frames[idx];
    const w = Math.exp(-0.5 * (d / sigma) * (d / sigma));
    wSum += w;

    px += f.positionEnu[0] * w;
    py += f.positionEnu[1] * w;
    pz += f.positionEnu[2] * w;

    // Ensure hemisphere consistency (q and -q represent the same rotation)
    const q = f.quaternionEnu;
    const dot = q[0] * refQ[0] + q[1] * refQ[1] + q[2] * refQ[2] + q[3] * refQ[3];
    const sign = dot < 0 ? -1 : 1;
    qx += q[0] * sign * w;
    qy += q[1] * sign * w;
    qz += q[2] * sign * w;
    qw += q[3] * sign * w;
  }

  const qNorm = new THREE.Quaternion(qx, qy, qz, qw).normalize();
  return {
    frameIndex: base.frameIndex,
    positionEnu: [px / wSum, py / wSum, pz / wSum],
    quaternionEnu: [qNorm.x, qNorm.y, qNorm.z, qNorm.w],
    rMat: base.rMat,
    tVec: base.tVec,
  };
}
