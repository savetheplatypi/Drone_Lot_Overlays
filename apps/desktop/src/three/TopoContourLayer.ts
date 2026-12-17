import * as THREE from 'three';

export interface TopoContourLine {
  elevationM: number;
  isMajor: boolean;
  pointsEnu: Array<[number, number, number]>;
}

/**
 * Viewport-only 3D Topographic Elevation Contour Layer.
 *
 * Renders thin cyan/teal DEM elevation lines draped across the 3D mountainside so
 * users can visually verify terrain alignment & Canopy Height (Z) offset against the
 * drone video. Never enabled inside AlphaExporter (strictly excluded from exports).
 */
export class TopoContourLayer {
  public readonly group = new THREE.Group();
  private minorLine: THREE.LineSegments | null = null;
  private majorLine: THREE.LineSegments | null = null;
  private minorMat: THREE.LineBasicMaterial;
  private majorMat: THREE.LineBasicMaterial;

  constructor() {
    this.minorMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8, // Sky-cyan thin minor contours (every 10m)
      transparent: true,
      opacity: 0.45,
      depthTest: true,
      depthWrite: false,
    });
    this.majorMat = new THREE.LineBasicMaterial({
      color: 0x22d3ee, // Brighter cyan index contours (every 50m)
      transparent: true,
      opacity: 0.85,
      depthTest: true,
      depthWrite: false,
    });
    this.group.visible = false;
  }

  public setVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  public syncContours(contours: TopoContourLine[]): void {
    this.clearGeometry();
    if (!contours.length) return;

    const minorVerts: number[] = [];
    const majorVerts: number[] = [];

    for (const c of contours) {
      const target = c.isMajor ? majorVerts : minorVerts;
      const pts = c.pointsEnu;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        // Lift +0.6m above the invisible terrain depth occluder so front-facing topo lines stay crisp
        target.push(a[0], a[1], a[2] + 0.6, b[0], b[1], b[2] + 0.6);
      }
    }

    if (minorVerts.length > 0) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(minorVerts, 3));
      this.minorLine = new THREE.LineSegments(g, this.minorMat);
      this.minorLine.renderOrder = 5;
      this.group.add(this.minorLine);
    }

    if (majorVerts.length > 0) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(majorVerts, 3));
      this.majorLine = new THREE.LineSegments(g, this.majorMat);
      this.majorLine.renderOrder = 6;
      this.group.add(this.majorLine);
    }
  }

  private clearGeometry(): void {
    if (this.minorLine) {
      this.minorLine.geometry.dispose();
      this.group.remove(this.minorLine);
      this.minorLine = null;
    }
    if (this.majorLine) {
      this.majorLine.geometry.dispose();
      this.group.remove(this.majorLine);
      this.majorLine = null;
    }
  }

  public dispose(): void {
    this.clearGeometry();
    this.minorMat.dispose();
    this.majorMat.dispose();
  }
}
