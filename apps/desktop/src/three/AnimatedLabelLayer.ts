import * as THREE from 'three';
import type { AnimatedLabel, LotFeature } from '@shared/schema/project.schema';
import { computeAnimationFactor } from './KmlLotLayer';

/**
 * Renders both label styles observed in real estate drone overlays:
 * 1. `ground_plane_3d`: High-DPI CanvasTexture laid directly in 3D perspective on the lot slope
 *    (e.g., "7.16 ACRES").
 * 2. `callout_underline`: Native vector-crisp 2D Canvas typography with animated underline bar + dot
 *    anchored to exact projected 3D world coordinates (e.g., "Homesite 901" / "Andesite Pointe Homesite 8").
 */
export class AnimatedLabelLayer {
  public readonly group3d = new THREE.Group();
  private planeMeshes = new Map<
    string,
    { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; tex: THREE.CanvasTexture }
  >();

  public dispose(): void {
    for (const entry of this.planeMeshes.values()) {
      entry.mesh.geometry.dispose();
      entry.mat.dispose();
      entry.tex.dispose();
    }
    this.planeMeshes.clear();
    this.group3d.clear();
  }

  private buildGroundTextTexture(label: AnimatedLabel): {
    tex: THREE.CanvasTexture;
    aspect: number;
  } {
    const canvas = document.createElement('canvas');
    const w = 2048;
    const h = 512;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, w, h);

    const stylePrefix = `${label.fontItalic ? 'italic ' : ''}${label.fontWeight} `;
    ctx.font = `${stylePrefix}220px "${label.fontFamily}", Georgia, serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Subtle soft drop shadow for legibility over sunlit mountain timber
    ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 6;
    ctx.fillStyle = label.fontColor;
    ctx.fillText(label.text, w / 2, h / 2);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 16;
    tex.needsUpdate = true;
    return { tex, aspect: w / h };
  }

  private estimateLotPlaneNormal(lot?: LotFeature): THREE.Vector3 {
    if (!lot || lot.drapedVerticesEnu.length < 3) {
      return new THREE.Vector3(0, 0, 1);
    }
    // Newell's method normal for best-fit sloped terrain plane
    const pts = lot.drapedVerticesEnu;
    let nx = 0,
      ny = 0,
      nz = 0;
    for (let i = 0; i < pts.length; i++) {
      const curr = pts[i];
      const next = pts[(i + 1) % pts.length];
      nx += (curr[1] - next[1]) * (curr[2] + next[2]);
      ny += (curr[2] - next[2]) * (curr[0] + next[0]);
      nz += (curr[0] - next[0]) * (curr[1] + next[1]);
    }
    const normal = new THREE.Vector3(nx, ny, nz);
    if (normal.lengthSq() < 1e-6) return new THREE.Vector3(0, 0, 1);
    normal.normalize();
    if (normal.z < 0) normal.negate(); // Ensure skyward normal (+Z Up in ENU)
    return normal;
  }

  public sync3dLabels(labels: AnimatedLabel[], lots: LotFeature[]): void {
    this.dispose();
    const lotMap = new Map(lots.map((l) => [l.id, l]));

    for (const label of labels) {
      if (label.mode !== 'ground_plane_3d') continue;

      const { tex, aspect } = this.buildGroundTextTexture(label);
      const worldHeight = 14 * label.scale; // ~14 meters base height on mountainside
      const worldWidth = worldHeight * aspect;
      const geom = new THREE.PlaneGeometry(worldWidth, worldHeight);
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: 1,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
      });

      const mesh = new THREE.Mesh(geom, mat);
      mesh.renderOrder = 30;

      const pos = new THREE.Vector3(
        label.anchorEnu[0] + label.offsetEnu[0],
        label.anchorEnu[1] + label.offsetEnu[1],
        label.anchorEnu[2] + label.offsetEnu[2] + 1.2
      );
      mesh.position.copy(pos);

      const normal = this.estimateLotPlaneNormal(label.lotId ? lotMap.get(label.lotId) : undefined);
      const qSlope = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
      const qSpin = new THREE.Quaternion().setFromAxisAngle(
        normal,
        THREE.MathUtils.degToRad(label.rotationDeg)
      );
      mesh.quaternion.copy(qSpin.multiply(qSlope));

      this.group3d.add(mesh);
      this.planeMeshes.set(label.id, { mesh, mat, tex });
    }
  }

  public update3dFrame(labels: AnimatedLabel[], frameIndex: number): void {
    for (const label of labels) {
      const entry = this.planeMeshes.get(label.id);
      if (!entry) continue;
      const factor = computeAnimationFactor(
        frameIndex,
        label.animation.inFrame,
        label.animation.outFrame,
        label.animation.transitionFrames,
        label.animation.preset
      );
      entry.mesh.visible = factor > 0.001;
      entry.mat.opacity = factor;
    }
  }

  /**
   * Renders crisp vector 2D Callout Labels (underlined text + endpoint dot) onto any 2D canvas
   * (either live viewport overlay OR 4K offscreen alpha export canvas).
   */
  public draw2dCalloutLabels(
    ctx: CanvasRenderingContext2D,
    labels: AnimatedLabel[],
    frameIndex: number,
    camera: THREE.Camera,
    worldGroupMatrix: THREE.Matrix4,
    canvasWidth: number,
    canvasHeight: number
  ): void {
    // Scale typography proportionally from 1080p baseline to full 4K (3840x2160 = 2.0x)
    const dpiScale = canvasHeight / 1080;

    for (const label of labels) {
      if (label.mode !== 'callout_underline') continue;

      const anim = label.animation;
      const factor = computeAnimationFactor(
        frameIndex,
        anim.inFrame,
        anim.outFrame,
        anim.transitionFrames,
        anim.preset
      );
      if (factor <= 0.001) continue;

      const worldPt = new THREE.Vector3(
        label.anchorEnu[0] + label.offsetEnu[0],
        label.anchorEnu[1] + label.offsetEnu[1],
        label.anchorEnu[2] + label.offsetEnu[2]
      ).applyMatrix4(worldGroupMatrix);

      const ndc = worldPt.clone().project(camera);
      // Skip if behind camera
      if (ndc.z < -1 || ndc.z > 1) continue;

      const sx = (ndc.x * 0.5 + 0.5) * canvasWidth;
      const sy = (-ndc.y * 0.5 + 0.5) * canvasHeight;

      const fontSizePx = label.fontSize * label.scale * dpiScale;
      const stylePrefix = `${label.fontItalic ? 'italic ' : ''}${label.fontWeight} `;

      ctx.save();
      ctx.translate(sx, sy);
      if (Math.abs(label.rotationDeg) > 0.01) {
        ctx.rotate((label.rotationDeg * Math.PI) / 180);
      }

      ctx.font = `${stylePrefix}${fontSizePx}px "${label.fontFamily}", Georgia, serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';

      const metrics = ctx.measureText(label.text);
      const textWidth = metrics.width;
      const barWidth = textWidth + 24 * dpiScale;
      const barHeight = Math.max(2, 4.2 * dpiScale);
      const barY = 6 * dpiScale;

      let textAlpha = factor;
      let textOffsetY = 0;
      let lineProgress = 1;

      if (anim.preset === 'underline_reveal') {
        lineProgress = Math.min(1, factor * 1.45);
        const tProg = Math.max(0, Math.min(1, (factor - 0.25) / 0.75));
        textAlpha = tProg;
        textOffsetY = (1 - tProg) * (14 * dpiScale);
      } else if (anim.preset === 'slide_up') {
        textOffsetY = (1 - factor) * (24 * dpiScale);
        lineProgress = factor;
      }

      // Draw animated accent underline bar (e.g. dark forest green / black bar from reference)
      const currentBarW = barWidth * lineProgress;
      const barLeft = -barWidth / 2;
      ctx.globalAlpha = Math.min(1, factor * 1.15);
      ctx.fillStyle = label.accentColor;
      ctx.fillRect(barLeft, barY, currentBarW, barHeight);

      // Draw crisp endpoint dot (matches reference "Homesite 901" & "Andesite Pointe Homesite 8")
      if (lineProgress > 0.05) {
        const dotRadius = Math.max(2, 3.2 * dpiScale);
        const dotX = barLeft + currentBarW + 8 * dpiScale;
        const dotY = barY + barHeight / 2;
        ctx.beginPath();
        ctx.arc(dotX, dotY, dotRadius, 0, Math.PI * 2);
        ctx.fillStyle = label.dotColor;
        ctx.fill();
      }

      // Draw crisp editorial text above underline bar (clipped during underline_reveal)
      if (textAlpha > 0.01) {
        ctx.save();
        if (anim.preset === 'underline_reveal') {
          ctx.beginPath();
          ctx.rect(-barWidth, -fontSizePx * 1.6, barWidth * 2, fontSizePx * 1.6 + barY);
          ctx.clip();
        }
        ctx.globalAlpha = textAlpha;
        ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
        ctx.shadowBlur = 8 * dpiScale;
        ctx.shadowOffsetY = 2 * dpiScale;
        ctx.fillStyle = label.fontColor;
        ctx.fillText(label.text, 0, textOffsetY);
        ctx.restore();
      }

      ctx.restore();
    }
  }
}
