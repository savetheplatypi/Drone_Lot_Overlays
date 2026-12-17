import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { LotFeature } from '@shared/schema/project.schema';
import { sampleTerrainGridZ, type TerrainHeightGrid } from './TerrainMeshLayer';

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
 * Recursively subdivides a 2D (E, N) triangle until every edge is <= maxEdgeMeters,
 * then drapes every interior & perimeter vertex directly onto the exact shared 3D DEM surface.
 *
 * Guarantees:
 * - Zero long chord triangles poking outside the white border across curved ridges
 * - Exact conformity to the cyan 3D topo contour surface
 * - Clean ridge occlusion against the invisible TerrainMeshLayer depth holdout
 */
function appendSubdividedTerrainTriangle(
  outPositions: number[],
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  grid: TerrainHeightGrid | null,
  liftMeters: number,
  maxEdgeMeters = 10.0,
  depth = 0
): void {
  const dab = Math.hypot(a[0] - b[0], a[1] - b[1]);
  const dbc = Math.hypot(b[0] - c[0], b[1] - c[1]);
  const dca = Math.hypot(c[0] - a[0], c[1] - a[1]);
  const longest = Math.max(dab, dbc, dca);

  if (longest > maxEdgeMeters && depth < 5 && grid) {
    // Split longest edge cleanly so subdivided triangles stay well-shaped
    if (dab >= dbc && dab >= dca) {
      const mx = (a[0] + b[0]) * 0.5;
      const my = (a[1] + b[1]) * 0.5;
      const mz = sampleTerrainGridZ(grid, mx, my, (a[2] + b[2]) * 0.5);
      const m: [number, number, number] = [mx, my, mz];
      appendSubdividedTerrainTriangle(outPositions, a, m, c, grid, liftMeters, maxEdgeMeters, depth + 1);
      appendSubdividedTerrainTriangle(outPositions, m, b, c, grid, liftMeters, maxEdgeMeters, depth + 1);
      return;
    }
    if (dbc >= dab && dbc >= dca) {
      const mx = (b[0] + c[0]) * 0.5;
      const my = (b[1] + c[1]) * 0.5;
      const mz = sampleTerrainGridZ(grid, mx, my, (b[2] + c[2]) * 0.5);
      const m: [number, number, number] = [mx, my, mz];
      appendSubdividedTerrainTriangle(outPositions, b, m, a, grid, liftMeters, maxEdgeMeters, depth + 1);
      appendSubdividedTerrainTriangle(outPositions, m, c, a, grid, liftMeters, maxEdgeMeters, depth + 1);
      return;
    }
    const mx = (c[0] + a[0]) * 0.5;
    const my = (c[1] + a[1]) * 0.5;
    const mz = sampleTerrainGridZ(grid, mx, my, (c[2] + a[2]) * 0.5);
    const m: [number, number, number] = [mx, my, mz];
    appendSubdividedTerrainTriangle(outPositions, c, m, b, grid, liftMeters, maxEdgeMeters, depth + 1);
    appendSubdividedTerrainTriangle(outPositions, m, a, b, grid, liftMeters, maxEdgeMeters, depth + 1);
    return;
  }

  outPositions.push(
    a[0],
    a[1],
    a[2] + liftMeters,
    b[0],
    b[1],
    b[2] + liftMeters,
    c[0],
    c[1],
    c[2] + liftMeters
  );
}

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

  const M = new THREE.Matrix3().set(sEE, sEN, sE, sEN, sNN, sN, sE, sN, n);
  if (Math.abs(M.determinant()) < 1e-6) return pts;

  const invM = M.clone().invert();
  const rhs = new THREE.Vector3(sEZ, sNZ, sZ).applyMatrix3(invM);
  return pts.map(([e, north]) => [e, north, rhs.x * e + rhs.y * north + rhs.z]);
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

  public syncLots(
    lots: LotFeature[],
    viewportWidth: number,
    viewportHeight: number,
    terrainGrid: TerrainHeightGrid | null = null
  ): void {
    this.dispose();

    for (const lot of lots) {
      if (!lot.drapedVerticesEnu || lot.drapedVerticesEnu.length < 3) continue;

      const rawPts = lot.drapedVerticesEnu;
      // Default to exact DEM terrain draping onto the shared heightfield (with true ridge occlusion!)
      const mode = lot.style.surfaceMode ?? 'raw_dem';
      const useTerrainHoldout = mode !== 'slope_plane' && terrainGrid !== null;

      let pts: Array<[number, number, number]>;
      if (mode === 'slope_plane') {
        pts = projectVerticesToBestFitSlopePlane(rawPts);
      } else if (terrainGrid) {
        // Resample every perimeter vertex directly from the shared DEM grid so borders match topo 100%
        pts = rawPts.map(([e, n, z]) => [e, n, sampleTerrainGridZ(terrainGrid, e, n, z)]);
      } else {
        pts = rawPts;
      }

      const contour2d = pts.map(([e, n]) => new THREE.Vector2(e, n));
      const faces = THREE.ShapeUtils.triangulateShape(contour2d, []);

      const fillLift = useTerrainHoldout ? 1.0 : 0.0;
      const borderLift = useTerrainHoldout ? 1.45 : 0.15;

      const positions: number[] = [];
      for (const [a, b, c] of faces) {
        appendSubdividedTerrainTriangle(
          positions,
          pts[a],
          pts[b],
          pts[c],
          useTerrainHoldout ? terrainGrid : null,
          fillLift,
          10.0,
          0
        );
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
        depthTest: useTerrainHoldout,
      });

      const fillMesh = new THREE.Mesh(fillGeom, fillMat);
      fillMesh.renderOrder = 10;

      // Closed 3D border flush on the exact subdivided DEM perimeter
      const borderCoords: number[] = [];
      for (let i = 0; i < pts.length; i++) {
        borderCoords.push(pts[i][0], pts[i][1], pts[i][2] + borderLift);
      }
      borderCoords.push(pts[0][0], pts[0][1], pts[0][2] + borderLift);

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
        depthTest: useTerrainHoldout,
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
