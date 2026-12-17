import * as THREE from 'three';
import type { AnimatedLabel, LotFeature } from '@shared/schema/project.schema';
import { computeAnimationFactor } from './KmlLotLayer';

interface Label3dEntry {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  tex: THREE.CanvasTexture;
  lastFactor: number;
}

/**
 * Unified 3D Label Layer for both styles:
 * 1. `callout_underline`: Crisp high-DPI typography with animated underline bar + endpoint dot,
 *    rendered natively in 3D world space so it tilts cleanly up from the ground (always level
 *    to the horizon!) and rotates to any cardinal direction (N / E / S / W / Face Camera).
 * 2. `ground_plane_3d`: Crisp high-DPI 3D ground text (e.g., "6.62 ACRES") tilting smoothly
 *    from 0° flat on the ground to 90° upright facing the viewer.
 *
 * All labels render directly inside WebGL (so both live preview and ProRes 4444 alpha exports
 * are 100% pixel-identical).
 */
export class AnimatedLabelLayer {
  public readonly group3d = new THREE.Group();
  private planeMeshes = new Map<string, Label3dEntry>();

  public dispose(): void {
    for (const entry of this.planeMeshes.values()) {
      entry.mesh.geometry.dispose();
      entry.mat.dispose();
      entry.tex.dispose();
    }
    this.planeMeshes.clear();
    this.group3d.clear();
  }

  private drawLabelCanvas(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    label: AnimatedLabel,
    factor: number
  ): void {
    ctx.clearRect(0, 0, w, h);
    if (factor <= 0.001) return;

    const stylePrefix = `${label.fontItalic ? 'italic ' : ''}${Math.max(500, label.fontWeight)} `;

    if (label.mode === 'callout_underline') {
      const fontSize = 188;
      ctx.font = `${stylePrefix}${fontSize}px "${label.fontFamily}", Georgia, serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';

      const metrics = ctx.measureText(label.text);
      const textWidth = Math.min(w - 180, metrics.width);
      const barWidth = textWidth + 96;
      const barHeight = 16;
      const barY = h * 0.64;

      let textAlpha = factor;
      let textOffsetY = 0;
      let lineProgress = 1;

      if (label.animation.preset === 'underline_reveal') {
        lineProgress = Math.min(1, factor * 1.45);
        const tProg = Math.max(0, Math.min(1, (factor - 0.22) / 0.78));
        textAlpha = tProg;
        textOffsetY = (1 - tProg) * 58;
      } else if (label.animation.preset === 'slide_up') {
        textOffsetY = (1 - factor) * 90;
        lineProgress = factor;
      }

      const currentBarW = barWidth * lineProgress;
      const barLeft = w / 2 - barWidth / 2;

      // Crisp accent underline bar
      ctx.save();
      ctx.globalAlpha = Math.min(1, factor * 1.15);
      ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
      ctx.shadowBlur = 12;
      ctx.shadowOffsetY = 4;
      ctx.fillStyle = label.accentColor;
      ctx.fillRect(barLeft, barY, currentBarW, barHeight);

      // Endpoint dot
      if (lineProgress > 0.05) {
        const dotRadius = 14;
        const dotX = barLeft + currentBarW + 30;
        const dotY = barY + barHeight / 2;
        ctx.beginPath();
        ctx.arc(dotX, dotY, dotRadius, 0, Math.PI * 2);
        ctx.fillStyle = label.dotColor;
        ctx.fill();
      }
      ctx.restore();

      // Clipped reveal text (drawn twice for bold anti-aliased punch)
      if (textAlpha > 0.01) {
        ctx.save();
        if (label.animation.preset === 'underline_reveal') {
          ctx.beginPath();
          ctx.rect(0, 0, w, barY - 4);
          ctx.clip();
        }
        ctx.globalAlpha = textAlpha;
        const baselineY = barY - 22 + textOffsetY;
        ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
        ctx.shadowBlur = 16;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 5;
        ctx.fillStyle = label.fontColor;
        ctx.fillText(label.text, w / 2, baselineY);

        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.fillText(label.text, w / 2, baselineY);
        ctx.restore();
      }
      return;
    }

    // Standard 3D Ground Text (double-pass for crisp bright serifs over red fills)
    ctx.font = `${stylePrefix}230px "${label.fontFamily}", Georgia, serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = factor;

    const slideY = label.animation.preset === 'slide_up' ? (1 - factor) * 65 : 0;

    ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 5;
    ctx.fillStyle = label.fontColor;
    ctx.fillText(label.text, w / 2, h / 2 + slideY);

    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.fillStyle = label.fontColor;
    ctx.fillText(label.text, w / 2, h / 2 + slideY);
  }

  public sync3dLabels(labels: AnimatedLabel[], _lots: LotFeature[]): void {
    this.dispose();

    for (let idx = 0; idx < labels.length; idx++) {
      const label = labels[idx];
      const w = 2048;
      const h = 512;
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d')!;
      this.drawLabelCanvas(ctx, w, h, label, 1.0);

      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 16;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      tex.needsUpdate = true;

      const aspect = w / h;
      const baseHeight = label.mode === 'callout_underline' ? 16 : 14;
      const worldHeight = baseHeight * label.scale;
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
      // High renderOrder guarantees labels ALWAYS render cleanly ON TOP of red fills & white borders;
      // top label in timeline (index 0) gets the highest renderOrder so it draws on top!
      mesh.renderOrder = 100 + (labels.length - 1 - idx);

      const pos = new THREE.Vector3(
        label.anchorEnu[0] + label.offsetEnu[0],
        label.anchorEnu[1] + label.offsetEnu[1],
        label.anchorEnu[2] + label.offsetEnu[2] + 1.5
      );
      mesh.position.copy(pos);

      // Level-to-horizon 3D rotation in ENU (+Z Up):
      // 1. qYaw:   Compass Facing Direction around vertical +Z (N/E/S/W or Face Camera — ALWAYS level!)
      // 2. qPitch: Tilt Up From Ground (0° flat -> 90° upright) around level horizontal baseline (+X)
      // 3. qBank:  Optional subtle horizon roll around local +Z (default 0° = dead level)
      const defaultPitch = label.mode === 'callout_underline' ? 65 : 45;
      const pitchDeg = label.pitchDeg ?? defaultPitch;
      const qYaw = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 0, 1),
        THREE.MathUtils.degToRad(label.rotationDeg)
      );
      const qPitch = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(1, 0, 0),
        THREE.MathUtils.degToRad(pitchDeg)
      );
      const qBank = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 0, 1),
        THREE.MathUtils.degToRad(label.rollDeg ?? 0)
      );
      mesh.quaternion.copy(qYaw).multiply(qPitch).multiply(qBank);

      this.group3d.add(mesh);
      this.planeMeshes.set(label.id, {
        mesh,
        mat,
        canvas,
        ctx,
        tex,
        lastFactor: 1.0,
      });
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
      if (!entry.mesh.visible) continue;

      const needsCanvasAnim =
        label.animation.preset === 'underline_reveal' || label.animation.preset === 'slide_up';

      if (needsCanvasAnim) {
        entry.mat.opacity = 1.0;
        if (Math.abs(factor - entry.lastFactor) > 0.004) {
          this.drawLabelCanvas(
            entry.ctx,
            entry.canvas.width,
            entry.canvas.height,
            label,
            factor
          );
          entry.tex.needsUpdate = true;
          entry.lastFactor = factor;
        }
      } else {
        if (entry.lastFactor < 0.999) {
          this.drawLabelCanvas(entry.ctx, entry.canvas.width, entry.canvas.height, label, 1.0);
          entry.tex.needsUpdate = true;
          entry.lastFactor = 1.0;
        }
        entry.mat.opacity = factor;
      }
    }
  }

  /**
   * Kept for backwards-compatible signature with GeospatialScene / AlphaExporter;
   * all labels (both Callout Underline and 3D Ground Text) now render natively in WebGL 3D.
   */
  public draw2dCalloutLabels(
    _ctx: CanvasRenderingContext2D,
    _labels: AnimatedLabel[],
    _frameIndex: number,
    _camera: THREE.Camera,
    _worldGroupMatrix: THREE.Matrix4,
    _canvasWidth: number,
    _canvasHeight: number
  ): void {
    // All labels now render natively in 3D space inside WebGL.
  }
}
