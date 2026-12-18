import * as THREE from 'three';

export interface TerrainHeightGrid {
  rows: number;
  cols: number;
  eMin: number;
  eMax: number;
  nMin: number;
  nMax: number;
  zValues: number[];
}

/**
 * Exact bilinear elevation sampler matching the shared 3D DEM terrain & cyan topo contours.
 */
export function sampleTerrainGridZ(
  grid: TerrainHeightGrid,
  e: number,
  n: number,
  fallbackZ = 0
): number {
  const { rows, cols, eMin, eMax, nMin, nMax, zValues } = grid;
  if (rows < 2 || cols < 2 || zValues.length < rows * cols) return fallbackZ;
  if (e < eMin || e > eMax || n < nMin || n > nMax) return fallbackZ;

  const u = ((e - eMin) / Math.max(1e-6, eMax - eMin)) * (cols - 1);
  const v = ((n - nMin) / Math.max(1e-6, nMax - nMin)) * (rows - 1);

  const c0 = Math.max(0, Math.min(cols - 2, Math.floor(u)));
  const r0 = Math.max(0, Math.min(rows - 2, Math.floor(v)));
  const c1 = c0 + 1;
  const r1 = r0 + 1;
  const du = Math.max(0, Math.min(1, u - c0));
  const dv = Math.max(0, Math.min(1, v - r0));

  const z00 = zValues[r0 * cols + c0];
  const z10 = zValues[r0 * cols + c1];
  const z01 = zValues[r1 * cols + c0];
  const z11 = zValues[r1 * cols + c1];

  return (
    z00 * (1 - du) * (1 - dv) +
    z10 * du * (1 - dv) +
    z01 * (1 - du) * dv +
    z11 * du * dv
  );
}

/**
 * Invisible 3D Mountain Terrain Depth Occluder ("Terrain Holdout").
 *
 * Writes the exact 3D DEM surface into the WebGL depth buffer (`colorWrite: false, depthWrite: true`)
 * so lots and topo contours on the far backside of a mountain ridge are cleanly occluded by
 * foreground hills — eliminating false lot-on-lot overlap in both the viewport and ProRes alpha exports!
 *
 * Also serves as the exact 3D terrain mesh foundation for future v2 3D Satellite KML Flythroughs.
 */
export class TerrainMeshLayer {
  public readonly group = new THREE.Group();
  private mesh: THREE.Mesh | null = null;
  private mat: THREE.MeshBasicMaterial;
  public currentGrid: TerrainHeightGrid | null = null;

  constructor() {
    this.mat = new THREE.MeshBasicMaterial({
      colorWrite: false,
      depthWrite: true,
      depthTest: true,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 3,
      polygonOffsetUnits: 3,
    });
  }

  public syncTerrainGrid(grid: TerrainHeightGrid | null): void {
    this.currentGrid = grid;
    this.clearMesh();
    if (!grid || grid.rows < 2 || grid.cols < 2) return;

    const { rows, cols, eMin, eMax, nMin, nMax, zValues } = grid;
    const positions = new Float32Array(rows * cols * 3);

    for (let r = 0; r < rows; r++) {
      const n = nMin + (r / (rows - 1)) * (nMax - nMin);
      for (let c = 0; c < cols; c++) {
        const e = eMin + (c / (cols - 1)) * (eMax - eMin);
        const idx = r * cols + c;
        positions[idx * 3] = e;
        positions[idx * 3 + 1] = n;
        // Sit -4.0m underneath the 96x96 DEM surface so close-up nadir/oblique lots never suffer
        // local DEM bump poke-through, while steep mountain ridges still cleanly occlude far-side lots!
        positions[idx * 3 + 2] = zValues[idx] - 4.0;
      }
    }

    const indices: number[] = [];
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const a = r * cols + c;
        const b = a + 1;
        const d = (r + 1) * cols + c;
        const e = d + 1;
        indices.push(a, b, d, b, e, d);
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setIndex(indices);
    geom.computeVertexNormals();

    this.mesh = new THREE.Mesh(geom, this.mat);
    this.mesh.renderOrder = 1; // Always renders FIRST into depth buffer before lots & topo!
    this.group.add(this.mesh);
  }

  public getMesh(): THREE.Mesh | null {
    return this.mesh;
  }

  private clearMesh(): void {
    if (this.mesh) {
      this.mesh.geometry.dispose();
      this.group.remove(this.mesh);
      this.mesh = null;
    }
  }

  public dispose(): void {
    this.clearMesh();
    this.mat.dispose();
  }
}
