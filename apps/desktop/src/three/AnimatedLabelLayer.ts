import * as THREE from 'three';
import type { AnimatedLabel, LotFeature } from '@shared/schema/project.schema';
import { computeAnimationFactor } from './KmlLotLayer';

/**
 * Renders both label styles observed in real estate drone overlays:
 * 1. `ground_plane_3d`: Crisp high-DPI 3D text sitting on (or tilted upright above!) the lot slope
 *    with full 3-axis rotation (Spin, Stand-Up Pitch Tilt, Bank Roll) — always rendered cleanly ON TOP
 *    of the lot fill with pure bright foreground color.
 * 2. `callout_underline`: Native vector-crisp 2D Canvas typography with animated underline bar + dot
 *    anchored to exact projected 3D world coordinates.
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

    const stylePrefix = `${label.fontItalic ? 'italic ' : ''}${Math.max(500, label.fontWeight)} `;
    ctx.font = `${stylePrefix}230px "${label.fontFamily}", Georgia, serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Crisp drop shadow + solid opaque fill (drawn twice so anti-aliased thin serifs never look washed out)
    ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 5;
    ctx.fillStyle = label.fontColor;
    ctx.fillText(label.text, w / 2, h / 2);

    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.fillStyle = label.fontColor;
    ctx.fillText(label.text, w / 2, h / 2);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 16;
    // LinearFilter prevents mipmap alpha bleed that made grazing-angle white text look pink over red fills
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return { tex, aspect: w / h };
  }

  private estimateLotPlaneNormal(lot?: LotFeature): THREE.Vector3 {
    if (!lot || lot.drapedVerticesEnu.length < 3) {
      return new THREE.Vector3(0, 0, 1);
    }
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
    if (normal.z < 0) normal.negate();
    return normal;
  }

  public sync3dLabels(labels: AnimatedLabel[], _lots: LotFeature[]): void {
    this.dispose();

    for (let idx = 0; idx < labels.length; idx++) {
      const label = labels[idx];
      if (label.mode !== 'ground_plane_3d') continue;

      const { tex, aspect } = this.buildGroundTextTexture(label);
      const worldHeight = 14 * label.scale;
      const worldWidth = worldHeight * aspect;
      const geom = new THREE.PlaneGeometry(worldWidth, worldHeight);
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: 1,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      });

      const mesh = new THREE.Mesh(geom, mat);
      // High renderOrder guarantees 3D text ALWAYS renders brightly ON TOP of red fills & white borders;
      // top label in timeline (index 0) gets the highest renderOrder so it draws on top!
      mesh.renderOrder = 100 + (labels.length - 1 - idx);

      const pos = new THREE.Vector3(
        label.anchorEnu[0] + label.offsetEnu[0],
        label.anchorEnu[1] + label.offsetEnu[1],
        label.anchorEnu[2] + label.offsetEnu[2] + 1.5
      );
      mesh.position.copy(pos);

      // Level-to-horizon 3D rotation in ENU (+Z Up):
      // 1. qYaw:   Rotate around world +Z (vertical pole) to face the viewer horizontally (ALWAYS level!)
      // 2. qPitch: Hinge straight UP from flat ground (0° flat -> 90° upright) around level baseline (+X)
      // 3. qBank:  Optional subtle slope roll around text normal (local +Z, default 0° = dead level)
      const qYaw = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 0, 1),
        THREE.MathUtils.degToRad(label.rotationDeg)
      );
      const qPitch = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(1, 0, 0),
        THREE.MathUtils.degToRad(label.pitchDeg ?? 0)
      );
      const qBank = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 0, 1),
        THREE.MathUtils.degToRad(label.rollDeg ?? 0)
      );
      mesh.quaternion.copy(qYaw).multiply(qPitch).multiply(qBank);

      this.group3d.add(mesh);
      this.planeMeshes.set(label.id, { mesh, mat, tex });
    }
  }

  public update3dFrame(labels: AnimatedLabel[], frameIndex: number): void {
    for (let idx = 0; idx < labels.length; idx++) {
      const label = labels[idx];
      const entry = this.planeMeshes.get(label.id);
      if (!entry) continue;
      entry.mesh.renderOrder = 100 + (labels.length - 1 - idx);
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
   * Renders crisp vector 2D Callout Labels (underlined text + endpoint dot) onto any 2D canvas.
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
    const dpiScale = canvasHeight / 1080;

    // Draw bottom-to-top so label #1 at the top of the timeline always renders on top
    for (let idx = labels.length - 1; idx >= 0; idx--) {
      const label = labels[idx];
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

      const currentBarW = barWidth * lineProgress;
      const barLeft = -barWidth / 2;
      ctx.globalAlpha = Math.min(1, factor * 1.15);
      ctx.fillStyle = label.accentColor;
      ctx.fillRect(barLeft, barY, currentBarW, barHeight);

      if (lineProgress > 0.05) {
        const dotRadius = Math.max(2, 3.2 * dpiScale);
        const dotX = barLeft + currentBarW + 8 * dpiScale;
        const dotY = barY + barHeight / 2;
        ctx.beginPath();
        ctx.arc(dotX, dotY, dotRadius, 0, Math.PI * 2);
        ctx.fillStyle = label.dotColor;
        ctx.fill();
      }

      if (textAlpha > 0.01) {
        ctx.save();
        if (anim.preset === 'underline_reveal') {
          ctx.beginPath();
          ctx.rect(-barWidth, -fontSizePx * 1.6, barWidth * 2, fontSizePx * 1.6 + barY);
          ctx.clip();
        }
        ctx.globalAlpha = textAlpha;
        ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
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
