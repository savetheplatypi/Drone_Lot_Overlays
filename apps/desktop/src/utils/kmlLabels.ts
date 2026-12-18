import * as THREE from 'three';
import type {
  AnimatedLabel,
  KmlPointFeature,
  LotFeature,
} from '@shared/schema/project.schema';

/**
 * Compute the exact world-Z yaw angle (degrees) so a 3D label faces
 * the drone camera horizontally and stays 100% level as you tilt it up from the ground.
 */
export function computeCameraFacingYawDeg(
  frames: Array<{ frameIndex: number; quaternionEnu: [number, number, number, number] }> | undefined,
  currentFrame: number
): number {
  if (!frames || frames.length === 0) return 0;
  let best = frames[0];
  let bestDiff = Math.abs(best.frameIndex - currentFrame);
  for (let i = 1; i < frames.length; i++) {
    const d = Math.abs(frames[i].frameIndex - currentFrame);
    if (d < bestDiff) {
      best = frames[i];
      bestDiff = d;
    }
  }
  const q = new THREE.Quaternion(
    best.quaternionEnu[0],
    best.quaternionEnu[1],
    best.quaternionEnu[2],
    best.quaternionEnu[3]
  );
  // Three.js camera looks down local -Z; transform to world ENU (+X East, +Y North, +Z Up)
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
  if (fwd.x * fwd.x + fwd.y * fwd.y < 1e-6) return 0;
  return Math.round(THREE.MathUtils.radToDeg(Math.atan2(-fwd.x, fwd.y)));
}

/**
 * Build a ready-to-animate 3D Callout Underline label from an imported KML <Point> placemark,
 * preserving KML <visibility> and matching the nearest lot for 1-click acreage insertion.
 */
export function buildLabelFromKmlPoint(
  pt: KmlPointFeature,
  lots: LotFeature[],
  opts: {
    inFrame: number;
    outFrame: number;
    fps: number;
    facingYawDeg: number;
  }
): AnimatedLabel {
  const distFromOrigin = Math.hypot(pt.enu[0], pt.enu[1]);
  const smartScale =
    distFromOrigin > 800
      ? Math.min(8.0, Math.max(1.5, Number((distFromOrigin / 320).toFixed(1))))
      : 1.0;

  let nearestLotId: string | null = null;
  let bestDist = 180;
  for (const lot of lots) {
    const d = Math.hypot(pt.enu[0] - lot.centroidEnu[0], pt.enu[1] - lot.centroidEnu[1]);
    if (d < bestDist) {
      bestDist = d;
      nearestLotId = lot.id;
    }
  }

  return {
    id: `lbl_kml_${pt.id}_${Math.random().toString(36).slice(2, 5)}`,
    lotId: nearestLotId,
    visible: pt.visible !== false,
    text: pt.name,
    mode: 'callout_underline',
    anchorEnu: [...pt.enu] as [number, number, number],
    offsetEnu: [0, 0, distFromOrigin > 800 ? 35 : 6],
    clampToGround: true,
    rotationDeg: opts.facingYawDeg,
    pitchDeg: 65,
    rollDeg: 0,
    scale: smartScale,
    fontFamily: 'Georgia',
    fontWeight: 500,
    fontItalic: false,
    fontSize: 42,
    fontColor: '#FFFFFF',
    accentColor: '#0B2E22',
    dotColor: '#FFFFFF',
    animation: {
      inFrame: opts.inFrame,
      outFrame: opts.outFrame,
      preset: 'underline_reveal',
      transitionFrames: Math.max(24, Math.round(opts.fps || 30)),
    },
  };
}
