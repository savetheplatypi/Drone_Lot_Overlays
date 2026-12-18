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
 * Watertight uniform 1-to-4 triangle subdivision draped onto the shared 3D DEM surface.
 *
 * Because every triangle in the lot is subdivided identically on all 3 edges (`levels` times),
 * every shared edge produces identical midpoint vertices on both neighboring triangles —
 * making T-junction cracks/slits mathematically impossible even at close-up treetop altitudes.
 */
function appendUniformTerrainTriangle(
  outPositions: number[],
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  grid: TerrainHeightGrid | null,
  liftMeters: number,
  levels: number
): void {
  if (levels <= 0 || !grid) {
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
    return;
  }

  const mid = (p: [number, number, number], q: [number, number, number]): [number, number, number] => {
    const mx = (p[0] + q[0]) * 0.5;
    const my = (p[1] + q[1]) * 0.5;
    const mz = sampleTerrainGridZ(grid, mx, my, (p[2] + q[2]) * 0.5);
    return [mx, my, mz];
  };

  const ab = mid(a, b);
  const bc = mid(b, c);
  const ca = mid(c, a);

  const next = levels - 1;
  appendUniformTerrainTriangle(outPositions, a, ab, ca, grid, liftMeters, next);
  appendUniformTerrainTriangle(outPositions, ab, b, bc, grid, liftMeters, next);
  appendUniformTerrainTriangle(outPositions, ca, bc, c, grid, liftMeters, next);
  appendUniformTerrainTriangle(outPositions, ab, bc, ca, grid, liftMeters, next);
}

/**
 * Subdivide a border edge with the EXACT same uniform midpoint terrain sampling as
 * `appendUniformTerrainTriangle` so the white stroke hugs the exact 3D curved ridge
 * boundary of the fill mesh (zero red fill poking outside the white border!).
 */
function appendUniformTerrainBorderEdge(
  outCoords: number[],
  a: [number, number, number],
  b: [number, number, number],
  grid: TerrainHeightGrid | null,
  liftMeters: number,
  levels: number
): void {
  if (levels <= 0 || !grid) {
    outCoords.push(b[0], b[1], b[2] + liftMeters);
    return;
  }
  const mx = (a[0] + b[0]) * 0.5;
  const my = (a[1] + b[1]) * 0.5;
  const mz = sampleTerrainGridZ(grid, mx, my, (a[2] + b[2]) * 0.5);
  const mid: [number, number, number] = [mx, my, mz];
  appendUniformTerrainBorderEdge(outCoords, a, mid, grid, liftMeters, levels - 1);
  appendUniformTerrainBorderEdge(outCoords, mid, b, grid, liftMeters, levels - 1);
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
      borderOccluderMesh: THREE.Mesh | null;
      borderOccluderMat: THREE.MeshBasicMaterial | null;
      borderLine: Line2;
      borderMat: LineMaterial;
      totalBorderSegments: number;
    }
  >();

  public getPickableFillMeshes(): THREE.Mesh[] {
    return Array.from(this.lotMeshes.values())
      .map((e) => e.fillMesh)
      .filter((m) => m.visible);
  }

  public dispose(): void {
    for (const entry of this.lotMeshes.values()) {
      entry.borderOccluderMat?.dispose();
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

    for (let lotIdx = 0; lotIdx < lots.length; lotIdx++) {
      const lot = lots[lotIdx];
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

      const fillLift = 0.0;
      // Exact 0.0m lift so every white border vertex is bit-for-bit identical (x, y, z) to the
      // red fill perimeter — eliminates all fill overshoot & undershoot at every angle/distance!
      // (Zero z-fighting because fillMesh has depthWrite: false and borderOccluderMesh sits -0.45m below.)
      const borderLift = 0.0;
      // 3 uniform 1-to-4 levels (8 segments per edge, ~7-12m interior resolution) matches the
      // 96x96 DEM holdout grid so local convex hillside bumps never poke through long lot triangles!
      const subLevels = useTerrainHoldout ? 3 : 0;

      const positions: number[] = [];
      for (const [a, b, c] of faces) {
        appendUniformTerrainTriangle(
          positions,
          pts[a],
          pts[b],
          pts[c],
          useTerrainHoldout ? terrainGrid : null,
          fillLift,
          subLevels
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
        // WebGL stencil deduplication: guarantees every screen pixel is tinted at most once
        // at exact fillOpacity (eliminates darker red overlap stripes on steep/grazing slopes),
        // while honoring the user's timeline stacking order (top lot draws first & claims stencil!).
        stencilWrite: true,
        stencilRef: 1,
        stencilFunc: THREE.NotEqualStencilFunc,
        stencilFail: THREE.KeepStencilOp,
        stencilZFail: THREE.KeepStencilOp,
        stencilZPass: THREE.ReplaceStencilOp,
      });

      const fillMesh = new THREE.Mesh(fillGeom, fillMat);
      fillMesh.userData.lotId = lot.id;
      // Top lot in timeline (index 0) renders FIRST and claims stencil=1 so it always wins on top
      fillMesh.renderOrder = 10 + lotIdx;

      // Pass 3 (post-fill border depth occluder, renderOrder = 30):
      // Runs strictly AFTER all lot fills (10..29) and BEFORE borders (40+), sitting -0.45m below
      // the fill/border surface so foreground borders are never clipped even on steep cliffs,
      // while far-backside property lines tuck cleanly behind mountain ridge crests!
      let borderOccluderMat: THREE.MeshBasicMaterial | null = null;
      let borderOccluderMesh: THREE.Mesh | null = null;
      if (useTerrainHoldout) {
        borderOccluderMat = new THREE.MeshBasicMaterial({
          colorWrite: false,
          depthWrite: true,
          depthTest: true,
          transparent: true,
          opacity: 1,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: 3,
          polygonOffsetUnits: 3,
        });
        borderOccluderMesh = new THREE.Mesh(fillGeom, borderOccluderMat);
        borderOccluderMesh.position.set(0, 0, -0.45);
        borderOccluderMesh.renderOrder = 30;
      }

      // Closed 3D border subdivided identically to the fill mesh so it hugs every curved ridge crest
      const borderCoords: number[] = [pts[0][0], pts[0][1], pts[0][2] + borderLift];
      for (let i = 0; i < pts.length; i++) {
        const nextPt = pts[(i + 1) % pts.length];
        appendUniformTerrainBorderEdge(
          borderCoords,
          pts[i],
          nextPt,
          useTerrainHoldout ? terrainGrid : null,
          borderLift,
          subLevels
        );
      }
      const totalBorderSegments = Math.max(1, borderCoords.length / 3 - 1);

      const lineGeom = new LineGeometry();
      lineGeom.setPositions(borderCoords);

      // Scale border pixel width proportionally to render height (baseline 540p viewport) so
      // 4K (2160p) ProRes exports match the exact visual stroke thickness seen in the live preview!
      const scaledLineWidth = Math.max(0.5, lot.style.strokeWidthPx * (viewportHeight / 540));

      const borderMat = new LineMaterial({
        color: new THREE.Color(lot.style.strokeColor).getHex(),
        linewidth: scaledLineWidth,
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
      // Top lot in timeline (index 0) renders LAST among borders so its stroke paints on top
      borderLine.renderOrder = 40 + (lots.length - 1 - lotIdx);

      const wrapper = new THREE.Group();
      wrapper.name = lot.id;
      wrapper.add(fillMesh);
      if (borderOccluderMesh) wrapper.add(borderOccluderMesh);
      wrapper.add(borderLine);
      this.group.add(wrapper);

      this.lotMeshes.set(lot.id, {
        fillMesh,
        fillMat,
        borderOccluderMesh,
        borderOccluderMat,
        borderLine,
        borderMat,
        totalBorderSegments,
      });
    }
  }

  public updateFrame(
    lots: LotFeature[],
    frameIndex: number,
    viewportWidth: number,
    viewportHeight: number
  ): void {
    for (let lotIdx = 0; lotIdx < lots.length; lotIdx++) {
      const lot = lots[lotIdx];
      const entry = this.lotMeshes.get(lot.id);
      if (!entry) continue;

      entry.fillMesh.renderOrder = 10 + lotIdx;
      entry.borderLine.renderOrder = 40 + (lots.length - 1 - lotIdx);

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
      if (entry.borderOccluderMesh) {
        entry.borderOccluderMesh.visible = false;
      }

      if (!visible) continue;

      entry.borderMat.resolution.set(viewportWidth, viewportHeight);
      entry.borderMat.linewidth = Math.max(0.5, lot.style.strokeWidthPx * (viewportHeight / 540));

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

      if (entry.borderOccluderMesh) {
        entry.borderOccluderMesh.visible = entry.fillMat.opacity > 0.005;
      }
    }
  }
}
