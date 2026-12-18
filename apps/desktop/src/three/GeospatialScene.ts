import * as THREE from 'three';
import type {
  AnimatedLabel,
  CameraFramePose,
  CameraIntrinsics,
  LotFeature,
  ManualNudge,
} from '@shared/schema/project.schema';
import { KmlLotLayer } from './KmlLotLayer';
import { AnimatedLabelLayer } from './AnimatedLabelLayer';
import { TopoContourLayer, type TopoContourLine } from './TopoContourLayer';
import { TerrainMeshLayer, sampleTerrainGridZ, type TerrainHeightGrid } from './TerrainMeshLayer';

/**
 * Unified 3D Geospatial Scene in Three.js.
 *
 * Uses local ENU coordinates (+X East, +Y North, +Z Up in meters) with an invisible 3D DEM
 * Terrain Depth Occluder so far-side lots tuck naturally behind mountain ridges.
 */
export class GeospatialScene {
  public readonly scene = new THREE.Scene();
  public readonly camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.5, 50000);
  public readonly worldGroup = new THREE.Group();
  public readonly terrainLayer = new TerrainMeshLayer();
  public readonly topoLayer = new TopoContourLayer();
  public readonly lotLayer = new KmlLotLayer();
  public readonly labelLayer = new AnimatedLabelLayer();

  private renderer: THREE.WebGLRenderer;
  private width = 1280;
  private height = 720;

  constructor(canvas: HTMLCanvasElement, width: number, height: number) {
    this.width = width;
    this.height = height;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      stencil: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
    });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(width, height, false);

    // ENU Z-up coordinate convention
    this.camera.up.set(0, 0, 1);
    this.worldGroup.add(this.terrainLayer.group);
    this.worldGroup.add(this.topoLayer.group);
    this.worldGroup.add(this.lotLayer.group);
    this.worldGroup.add(this.labelLayer.group3d);
    this.scene.add(this.worldGroup);
  }

  public syncTerrainGrid(grid: TerrainHeightGrid | null): void {
    this.terrainLayer.syncTerrainGrid(grid);
  }

  public syncTopoContours(contours: TopoContourLine[]): void {
    this.topoLayer.syncContours(contours);
  }

  public setTopoVisible(visible: boolean): void {
    this.topoLayer.setVisible(visible);
  }

  public resize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    this.width = width;
    this.height = height;
    this.renderer.setSize(width, height, false);
  }

  /**
   * Apply exact pinhole projection matrix from calibrated OpenCV/COLMAP intrinsics (fx, fy, cx, cy).
   */
  public applyIntrinsics(intr: CameraIntrinsics, near = 0.5, far = 40000): void {
    const W = intr.width;
    const H = intr.height;
    const fx = intr.fx;
    const fy = intr.fy;
    const cx = intr.cx;
    const cy = intr.cy;

    const m = new THREE.Matrix4();
    // Row-major inputs to Three.js Matrix4.set()
    m.set(
      (2 * fx) / W,
      0,
      1 - (2 * cx) / W,
      0,
      0,
      (2 * fy) / H,
      (2 * cy) / H - 1,
      0,
      0,
      0,
      -(far + near) / (far - near),
      (-2 * far * near) / (far - near),
      0,
      0,
      -1,
      0
    );
    this.camera.projectionMatrix.copy(m);
    this.camera.projectionMatrixInverse.copy(m).invert();
  }

  public applyCameraPose(pose: CameraFramePose): void {
    this.camera.position.set(pose.positionEnu[0], pose.positionEnu[1], pose.positionEnu[2]);
    this.camera.quaternion.set(
      pose.quaternionEnu[0],
      pose.quaternionEnu[1],
      pose.quaternionEnu[2],
      pose.quaternionEnu[3]
    );
    this.camera.updateMatrixWorld(true);
  }

  public applyManualNudge(nudge: ManualNudge): void {
    this.worldGroup.position.set(nudge.offsetEnu[0], nudge.offsetEnu[1], nudge.offsetEnu[2]);
    this.worldGroup.rotation.set(
      THREE.MathUtils.degToRad(nudge.rotationDeg[0]),
      THREE.MathUtils.degToRad(nudge.rotationDeg[1]),
      THREE.MathUtils.degToRad(nudge.rotationDeg[2]),
      'XYZ'
    );
    const sc = Math.max(0.05, nudge.scale);
    this.worldGroup.scale.set(sc, sc, sc);
    this.worldGroup.updateMatrixWorld(true);
  }

  public syncContent(lots: LotFeature[], labels: AnimatedLabel[]): void {
    this.lotLayer.syncLots(lots, this.width, this.height, this.terrainLayer.currentGrid);
    this.labelLayer.sync3dLabels(labels, lots);
  }

  public renderFrame(
    frameIndex: number,
    lots: LotFeature[],
    labels: AnimatedLabel[],
    calloutCtx?: CanvasRenderingContext2D | null
  ): void {
    this.lotLayer.updateFrame(lots, frameIndex, this.width, this.height);
    this.labelLayer.update3dFrame(
      labels,
      frameIndex,
      this.camera.position,
      this.worldGroup.matrixWorld
    );
    this.renderer.render(this.scene, this.camera);

    if (calloutCtx) {
      calloutCtx.clearRect(0, 0, this.width, this.height);
      this.labelLayer.draw2dCalloutLabels(
        calloutCtx,
        labels,
        frameIndex,
        this.camera,
        this.worldGroup.matrixWorld,
        this.width,
        this.height
      );
    }
  }

  public getDomElement(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  /**
   * Project an ENU 3D world point (in lot/terrain coordinates, including manual nudge)
   * into normalized viewport coordinates [0..1, 0..1] for persistent UI landmark pins.
   */
  public projectEnuToNormalized(
    enu: [number, number, number]
  ): { x: number; y: number; visible: boolean } {
    const pt = new THREE.Vector3(enu[0], enu[1], enu[2]).applyMatrix4(this.worldGroup.matrixWorld);
    const ndc = pt.project(this.camera);
    const visible = ndc.z >= -1 && ndc.z <= 1;
    return {
      x: ndc.x * 0.5 + 0.5,
      y: -ndc.y * 0.5 + 0.5,
      visible,
    };
  }

  /**
   * Raycast from normalized device coordinates [-1..1, -1..1] onto the 3D DEM terrain surface,
   * returning exact local ENU ground coordinates `[e, n, zGround]` (for Clamp-to-Ground label dragging!).
   */
  public raycastGroundEnu(ndcX: number, ndcY: number): [number, number, number] | null {
    const mesh = this.terrainLayer.getMesh();
    const grid = this.terrainLayer.currentGrid;
    if (!mesh || !grid) return null;

    this.camera.updateMatrixWorld(true);
    this.worldGroup.updateMatrixWorld(true);

    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const hits = raycaster.intersectObject(mesh, false);
    if (!hits.length) return null;

    const invWorld = this.worldGroup.matrixWorld.clone().invert();
    const localPt = hits[0].point.clone().applyMatrix4(invWorld);
    // Mesh sits -2.5m below the exact DEM surface; resample exact bilinear ground Z at (E, N)
    const groundZ = sampleTerrainGridZ(grid, localPt.x, localPt.y, localPt.z + 2.5);
    return [localPt.x, localPt.y, groundZ];
  }

  /**
   * Smart 3D viewport hit-testing:
   * 1. Exact tight-UV 3D raycast against visible labels (ignoring transparent canvas margins
   *    so clicking the red lot around a label falls cleanly through to the lot!).
   * 2. Forgiving screen-space proximity pick for tiny distant labels (e.g., mountain peaks
   *    like "Lone Peak" that appear only ~30px wide before scaling up).
   * 3. Exact 3D raycast against visible lot fill meshes (honoring top timeline stacking order).
   */
  public pickViewportTarget(
    normX: number,
    normY: number,
    stageWidthPx: number,
    stageHeightPx: number
  ): { kind: 'label'; id: string } | { kind: 'lot'; id: string } | null {
    this.camera.updateMatrixWorld(true);
    this.worldGroup.updateMatrixWorld(true);

    const ndcX = normX * 2 - 1;
    const ndcY = -(normY * 2 - 1);
    const clickPxX = normX * stageWidthPx;
    const clickPxY = normY * stageHeightPx;

    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);

    // Pass 1: Tight-UV 3D raycast against visible labels (highest renderOrder wins)
    const labelEntries = this.labelLayer.getPickableEntries();
    if (labelEntries.length > 0) {
      const entryByMesh = new Map(labelEntries.map((e) => [e.mesh, e]));
      const labelHits = raycaster.intersectObjects(
        labelEntries.map((e) => e.mesh),
        false
      );
      let bestLabelHit: { id: string; renderOrder: number; dist: number } | null = null;
      for (const hit of labelHits) {
        const entry = entryByMesh.get(hit.object as THREE.Mesh);
        if (!entry || !hit.uv) continue;
        if (
          Math.abs(hit.uv.x - 0.5) <= entry.hitHalfU &&
          Math.abs(hit.uv.y - 0.5) <= entry.hitHalfV
        ) {
          if (
            !bestLabelHit ||
            entry.mesh.renderOrder > bestLabelHit.renderOrder ||
            (entry.mesh.renderOrder === bestLabelHit.renderOrder && hit.distance < bestLabelHit.dist)
          ) {
            bestLabelHit = {
              id: entry.id,
              renderOrder: entry.mesh.renderOrder,
              dist: hit.distance,
            };
          }
        }
      }
      if (bestLabelHit) {
        return { kind: 'label', id: bestLabelHit.id };
      }

      // Pass 2: Forgiving screen-space hit test for small / distant labels (e.g. Lone Peak)
      let bestNear: { id: string; distPx: number } | null = null;
      for (const entry of labelEntries) {
        const geom = entry.mesh.geometry as THREE.PlaneGeometry;
        const params = geom.parameters;
        const hw = (params?.width ?? 60) * entry.hitHalfU;
        const hh = (params?.height ?? 16) * entry.hitHalfV;
        const corners = [
          new THREE.Vector3(-hw, -hh, 0),
          new THREE.Vector3(hw, -hh, 0),
          new THREE.Vector3(hw, hh, 0),
          new THREE.Vector3(-hw, hh, 0),
          new THREE.Vector3(0, 0, 0),
        ];

        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        let anyInFront = false;
        let centerPxX = 0;
        let centerPxY = 0;

        entry.mesh.updateMatrixWorld(true);
        for (let ci = 0; ci < corners.length; ci++) {
          const p = corners[ci].clone().applyMatrix4(entry.mesh.matrixWorld).project(this.camera);
          if (p.z < -1 || p.z > 1) continue;
          const sx = (p.x * 0.5 + 0.5) * stageWidthPx;
          const sy = (-p.y * 0.5 + 0.5) * stageHeightPx;
          if (ci === 4) {
            centerPxX = sx;
            centerPxY = sy;
            anyInFront = true;
          } else {
            minX = Math.min(minX, sx);
            maxX = Math.max(maxX, sx);
            minY = Math.min(minY, sy);
            maxY = Math.max(maxY, sy);
          }
        }
        if (!anyInFront || !Number.isFinite(minX)) continue;

        const boxW = maxX - minX;
        const boxH = maxY - minY;
        // Generous 18px halo for small/distant labels (<100px wide), tight 3px margin for large foreground labels
        const padX = boxW < 100 ? 18 : 3;
        const padY = boxH < 40 ? 16 : 3;
        if (
          clickPxX >= minX - padX &&
          clickPxX <= maxX + padX &&
          clickPxY >= minY - padY &&
          clickPxY <= maxY + padY
        ) {
          const distPx = Math.hypot(clickPxX - centerPxX, clickPxY - centerPxY);
          if (!bestNear || distPx < bestNear.distPx) {
            bestNear = { id: entry.id, distPx };
          }
        }
      }
      if (bestNear) {
        return { kind: 'label', id: bestNear.id };
      }
    }

    // Pass 3: Exact 3D raycast against visible lot polygons (lowest renderOrder = top stencil winner)
    const lotMeshes = this.lotLayer.getPickableFillMeshes();
    if (lotMeshes.length > 0) {
      const lotHits = raycaster.intersectObjects(lotMeshes, false);
      let bestLot: { id: string; renderOrder: number } | null = null;
      for (const hit of lotHits) {
        const lid = hit.object.userData?.lotId as string | undefined;
        if (!lid) continue;
        if (!bestLot || hit.object.renderOrder < bestLot.renderOrder) {
          bestLot = { id: lid, renderOrder: hit.object.renderOrder };
        }
      }
      if (bestLot) {
        return { kind: 'lot', id: bestLot.id };
      }
    }

    return null;
  }

  public dispose(): void {
    this.terrainLayer.dispose();
    this.topoLayer.dispose();
    this.lotLayer.dispose();
    this.labelLayer.dispose();
    this.renderer.dispose();
  }
}
