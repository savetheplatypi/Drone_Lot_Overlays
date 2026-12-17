import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { LotFeature } from '@shared/schema/project.schema';

export function computeAnimationFactor(
  frame: number,
  inFrame: number,
  outFrame: number,
  transitionFrames: number,
  preset: string
): number {
  if (frame < inFrame || frame > outFrame) return 0;
  if (preset === 'none' || transitionFrames <= 0) return 1;
  const fadeIn = Math.min(1, (frame - inFrame) / transitionFrames);
  const fadeOut = Math.min(1, (outFrame - frame) / transitionFrames);
  const smooth = (t: number) => t * t * (3 - 2 * t);
  return smooth(Math.max(0, Math.min(fadeIn, fadeOut)));
}

/**
 * Fits an exact 3D least-squares plane z = a*E + b*N + c to the DEM-draped lot vertices.
 * Keeps the true 3D mountain slope while eliminating DEM ridge chord foldovers so the
 * white perimeter stroke always sits 100% flush on the exact outer edge of the red fill.
 */
export function projectVerticesToBestFitSlopePlane(
  pts: Array<[number, number, number]>
): Array<[number, number, number]> {
  const n = pts.length;
  if (n < 3) return pts;

  let sEE = 0,
    sEN = 0,
    sE = 0,
    sNN = 0,
    sN = 0,
    sEZ = 0,
    sNZ = 0,
    sZ = 0;

  for (let i = 0; i < n; i++) {
    const [e, north, z] = pts[i];
    sEE += e * e;
    sEN += e * north;
    sE += e;
    sNN += north * north;
    sN += north;
    sEZ += e * z;
    sNZ += north * z;
    sZ += z;
  }

  // Solve 3x3 normal equations M * [a, b, c]^T = [sEZ, sNZ, sZ]^T
  const M = new THREE.Matrix3().set(sEE, sEN, sE, sEN, sNN, sN, sE, sN, n);
  const det = M.determinant();
  if (Math.abs(det) < 1e-6) return pts;

  const invM = M.clone().invert();
  const rhs = new THREE.Vector3(sEZ, sNZ, sZ).applyMatrix3(invM);
  const a = rhs.x;
  const b = rhs.y;
  const c = rhs.z;

  return pts.map(([e, north]) => [e, north, a * e + b * north + c]);
}

export class KmlLotLayer {
  public readonly group = new THREE.Group();
  private lotMeshes = new Map<
    string,
    {
      fillMesh: THREE.Mesh;
      fillMat: THREE.MeshBasicMaterial;
      borderLine: Line2;
      borderMat: LineMaterial;
      totalBorderSegments: number;
    }
  >();

  public dispose(): void {
    for (const entry of this.lotMeshes.values()) {
      entry.fillMesh.geometry.dispose();
      entry.fillMat.dispose();
      entry.borderLine.geometry.dispose();
      entry.borderMat.dispose();
    }
    this.lotMeshes.clear();
    this.group.clear();
  }

  public syncLots(lots: LotFeature[], viewportWidth: number, viewportHeight: number): void {
    this.dispose();

    for (const lot of lots) {
      if (!lot.drapedVerticesEnu || lot.drapedVerticesEnu.length < 3) continue;

      const rawPts = lot.drapedVerticesEnu;
      const mode = lot.style.surfaceMode ?? 'slope_plane';
      const pts = mode === 'slope_plane' ? projectVerticesToBestFitSlopePlane(rawPts) : rawPts;

      // Triangulate in 2D horizontal (East, North) plane, then assign exact 3D sloped elevations
      const contour2d = pts.map(([e, n]) => new THREE.Vector2(e, n));
      const faces = THREE.ShapeUtils.triangulateShape(contour2d, []);

      const positions: number[] = [];
      for (const [a, b, c] of faces) {
        const va = pts[a];
        const vb = pts[b];
        const vc = pts[c];
        positions.push(va[0], va[1], va[2], vb[0], vb[1], vb[2], vc[0], vc[1], vc[2]);
      }

      const fillGeom = new THREE.BufferGeometry();
      fillGeom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      fillGeom.computeVertexNormals();

      const fillMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(lot.style.fillColor),
        transparent: true,
        opacity: lot.style.fillOpacity,
        side: THREE.DoubleSide,
        depthWrite: false,
        depthTest: false,
      });

      const fillMesh = new THREE.Mesh(fillGeom, fillMat);
      fillMesh.renderOrder = 10;

      // Closed 3D border using Three.js Line2 flush on the exact perimeter vertices
      const borderCoords: number[] = [];
      for (let i = 0; i < pts.length; i++) {
        borderCoords.push(pts[i][0], pts[i][1], pts[i][2]);
      }
      borderCoords.push(pts[0][0], pts[0][1], pts[0][2]);

      const lineGeom = new LineGeometry();
      lineGeom.setPositions(borderCoords);

      const borderMat = new LineMaterial({
        color: new THREE.Color(lot.style.strokeColor).getHex(),
        linewidth: lot.style.strokeWidthPx,
        transparent: true,
        opacity: lot.style.strokeOpacity,
        dashed: lot.style.dashed,
        dashScale: 0.15,
        dashSize: 3,
        gapSize: 2,
        depthTest: false,
        depthWrite: false,
        resolution: new THREE.Vector2(viewportWidth, viewportHeight),
      });

      const borderLine = new Line2(lineGeom, borderMat);
      borderLine.computeLineDistances();
      borderLine.renderOrder = 20;

      const wrapper = new THREE.Group();
      wrapper.name = lot.id;
      wrapper.add(fillMesh);
      wrapper.add(borderLine);
      this.group.add(wrapper);

      this.lotMeshes.set(lot.id, {
        fillMesh,
        fillMat,
        borderLine,
        borderMat,
        totalBorderSegments: pts.length,
      });
    }
  }

  public updateFrame(
    lots: LotFeature[],
    frameIndex: number,
    viewportWidth: number,
    viewportHeight: number
  ): void {
    for (const lot of lots) {
      const entry = this.lotMeshes.get(lot.id);
      if (!entry) continue;

      const anim = lot.animation;
      const factor = lot.visible
        ? computeAnimationFactor(
            frameIndex,
            anim.inFrame,
            anim.outFrame,
            anim.transitionFrames,
            anim.preset
          )
        : 0;

      const visible = lot.visible && factor > 0.001;
      entry.fillMesh.visible = visible;
      entry.borderLine.visible = visible;

      if (!visible) continue;

      entry.borderMat.resolution.set(viewportWidth, viewportHeight);
      entry.borderMat.linewidth = lot.style.strokeWidthPx;

      if (anim.preset === 'border_draw') {
        const drawProgress = Math.min(1, factor * 1.35);
        const fillProgress = Math.max(0, (factor - 0.3) / 0.7);
        entry.fillMat.opacity = lot.style.fillOpacity * fillProgress;
        entry.borderMat.opacity = lot.style.strokeOpacity;
        entry.borderLine.geometry.instanceCount = Math.max(
          1,
          Math.ceil(entry.totalBorderSegments * drawProgress)
        );
      } else {
        entry.fillMat.opacity = lot.style.fillOpacity * factor;
        entry.borderMat.opacity = lot.style.strokeOpacity * factor;
        entry.borderLine.geometry.instanceCount = entry.totalBorderSegments;
      }
    }
  }
}
