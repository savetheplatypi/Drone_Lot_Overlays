import * as THREE from 'three';
import type { AnimatedLabel, LotFeature } from '@shared/schema/project.schema';
import { computeAnimationFactor } from './KmlLotLayer';

export interface Label3dEntry {
  id: string;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  tex: THREE.CanvasTexture;
  lastFactor: number;
  /** Tight normalized half-width & half-height in UV space covering actual visible text/bar */
  hitHalfU: number;
  hitHalfV: number;
}

/**
 * Unified 3D Label Layer for both styles:
 * 1. `callout_underline`: Crisp high-DPI typography with animated underline bar + endpoint dot,
 *    rendered natively in 3D world space so it tilts cleanly up from the ground (always level
 *    to the horizon!) and rotates to any cardinal direction (N / E / S / W / Cam).
 * 2. `ground_plane_3d`: Crisp high-DPI 3D ground text (e.g., "6.62 ACRES") tilting smoothly
 *    from 0° flat on the ground to 90° upright facing the viewer.
 *
 * Supports all 4 animation presets (`underline_reveal`, `slide_up`, `fade`, `none`) identically
 * in both live viewport playback/scrubbing and ProRes 4444 alpha exports.
 */
export class AnimatedLabelLayer {
  public readonly group3d = new THREE.Group();
  private planeMeshes = new Map<string, Label3dEntry>();

  public getPickableEntries(): Label3dEntry[] {
    return Array.from(this.planeMeshes.values()).filter((e) => e.mesh.visible);
  }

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
    ctx.save();
    ctx.clearRect(0, 0, w, h);
    if (factor <= 0.001) {
      ctx.restore();
      return;
    }

    const stylePrefix = `${label.fontItalic ? 'italic ' : ''}${Math.max(500, label.fontWeight)} `;
    const preset = label.animation.preset;
    const showUnderlineBar = label.mode === 'callout_underline' || preset === 'underline_reveal';

    if (showUnderlineBar) {
      const fontSize = 148;
      ctx.font = `${stylePrefix}${fontSize}px "${label.fontFamily}", Georgia, serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';

      const metrics = ctx.measureText(label.text);
      const textWidth = Math.min(w - 150, metrics.width);
      const barWidth = textWidth + 76;
      const barHeight = 14;
      const barY = h * 0.68;

      let lineProgress = 1;
      let textAlpha = 1;
      let textOffsetY = 0;

      if (preset === 'underline_reveal') {
        // Stage 1 (0 -> 0.50): crisp underline wipes left-to-right with endpoint dot
        const barRaw = Math.max(0, Math.min(1, factor / 0.5));
        lineProgress = barRaw * barRaw * (3 - 2 * barRaw);
        // Stage 2 (0.25 -> 1.00): text rises cleanly from completely beneath the bar
        const txtRaw = Math.max(0, Math.min(1, (factor - 0.25) / 0.75));
        const tSmooth = txtRaw * txtRaw * (3 - 2 * txtRaw);
        textAlpha = tSmooth;
        textOffsetY = (1 - tSmooth) * (fontSize * 1.15);
      } else if (preset === 'slide_up') {
        lineProgress = factor;
        textOffsetY = (1 - factor) * 110;
        textAlpha = 1; // Smooth fade handled by material opacity
      }

      const currentBarW = barWidth * lineProgress;
      const barLeft = w / 2 - barWidth / 2;

      // Accent underline bar + endpoint dot
      if (lineProgress > 0.005) {
        ctx.save();
        ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
        ctx.shadowBlur = 10;
        ctx.shadowOffsetY = 3;
        ctx.fillStyle = label.accentColor;
        ctx.fillRect(barLeft, barY, currentBarW, barHeight);

        const dotRadius = 11;
        const dotX = barLeft + currentBarW + 22;
        const dotY = barY + barHeight / 2;
        ctx.beginPath();
        ctx.arc(dotX, dotY, dotRadius, 0, Math.PI * 2);
        ctx.fillStyle = label.dotColor;
        ctx.fill();
        ctx.restore();
      }

      // Clipped reveal text rising from the underline bar
      if (textAlpha > 0.005) {
        ctx.save();
        if (preset === 'underline_reveal') {
          ctx.beginPath();
          ctx.rect(0, 0, w, barY - 2);
          ctx.clip();
        }
        ctx.globalAlpha = textAlpha;
        const baselineY = barY - 16 + textOffsetY;
        ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
        ctx.shadowBlur = 14;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 4;
        ctx.fillStyle = label.fontColor;
        ctx.fillText(label.text, w / 2, baselineY);
        ctx.restore();
      }

      ctx.restore();
      return;
    }

    // Standard 3D Ground Text (clean single-pass opaque draw — smooth fade via material.opacity!)
    const fontSize = 172;
    ctx.font = `${stylePrefix}${fontSize}px "${label.fontFamily}", Georgia, serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const slideY = preset === 'slide_up' ? (1 - factor) * 115 : 0;

    ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = label.fontColor;
    ctx.fillText(label.text, w / 2, h / 2 + slideY);

    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.fillStyle = label.fontColor;
    ctx.fillText(label.text, w / 2, h / 2 + slideY);
    ctx.restore();
  }

  public sync3dLabels(labels: AnimatedLabel[], _lots: LotFeature[]): void {
    this.dispose();

    for (let idx = 0; idx < labels.length; idx++) {
      const label = labels[idx];
      const w = 1536;
      const h = 384;
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d')!;
      this.drawLabelCanvas(ctx, w, h, label, 1.0);

      // Compute tight UV hit bounds matching actual rendered text width so clicking empty
      // transparent margins around a label cleanly falls through to the lot underneath!
      const stylePrefix = `${label.fontItalic ? 'italic ' : ''}${Math.max(500, label.fontWeight)} `;
      const isUnderline =
        label.mode === 'callout_underline' || label.animation.preset === 'underline_reveal';
      ctx.font = `${stylePrefix}${isUnderline ? 148 : 172}px "${label.fontFamily}", Georgia, serif`;
      const measuredW = Math.min(w - 120, ctx.measureText(label.text || 'Label').width + 110);
      const hitHalfU = Math.max(0.14, Math.min(0.49, (measuredW / w) * 0.5));
      const hitHalfV = isUnderline ? 0.34 : 0.32;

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
      mesh.userData.labelId = label.id;
      mesh.visible = label.visible !== false;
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
      // 1. qYaw:   Compass Facing Direction around vertical +Z (N/E/S/W or Cam — ALWAYS level!)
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
        id: label.id,
        mesh,
        mat,
        canvas,
        ctx,
        tex,
        lastFactor: 1.0,
        hitHalfU,
        hitHalfV,
      });
    }
  }

  public update3dFrame(
    labels: AnimatedLabel[],
    frameIndex: number,
    cameraPositionWorld?: THREE.Vector3,
    worldGroupMatrixWorld?: THREE.Matrix4
  ): void {
    const tmpWorldPos = new THREE.Vector3();
    const REF_DIST_M = 260;

    for (let idx = 0; idx < labels.length; idx++) {
      const label = labels[idx];
      const entry = this.planeMeshes.get(label.id);
      if (!entry) continue;
      entry.mesh.renderOrder = 100 + (labels.length - 1 - idx);

      if (label.visible === false) {
        entry.mesh.visible = false;
        entry.mat.opacity = 0;
        continue;
      }

      // Dynamic camera-distance compensation: foreground lots (<= 260m) keep pure 3D world scale,
      // while distant landmarks (e.g. mountain peaks 4-9km away) automatically scale with camera
      // distance so 100% scale stays crisp and readable at any range!
      if (label.autoScaleByDistance !== false && cameraPositionWorld && worldGroupMatrixWorld) {
        tmpWorldPos.copy(entry.mesh.position).applyMatrix4(worldGroupMatrixWorld);
        const dist = cameraPositionWorld.distanceTo(tmpWorldPos);
        const distFactor = dist <= REF_DIST_M ? 1.0 : 1.0 + 0.75 * (dist / REF_DIST_M - 1.0);
        entry.mesh.scale.setScalar(distFactor);
      } else {
        entry.mesh.scale.setScalar(1.0);
      }

      const factor = computeAnimationFactor(
        frameIndex,
        label.animation.inFrame,
        label.animation.outFrame,
        label.animation.transitionFrames,
        label.animation.preset
      );

      if (factor <= 0.001) {
        entry.mesh.visible = false;
        entry.mat.opacity = 0;
        continue;
      }

      entry.mesh.visible = true;
      const preset = label.animation.preset;

      if (preset === 'underline_reveal') {
        // Underline bar wipes left-to-right, then text rises cleanly from beneath the bar
        entry.mat.opacity = 1.0;
        if (Math.abs(factor - entry.lastFactor) > 0.003) {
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
      } else if (preset === 'slide_up') {
        // Smooth vertical rise on canvas + silky linear fade via WebGL material opacity
        entry.mat.opacity = factor;
        if (Math.abs(factor - entry.lastFactor) > 0.003) {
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
        // Smooth Fade ('fade') or Static Cut ('none'): crisp static canvas + exact GPU opacity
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
