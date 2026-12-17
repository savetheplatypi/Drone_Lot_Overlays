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
    this.labelLayer.update3dFrame(labels, frameIndex);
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

  public dispose(): void {
    this.terrainLayer.dispose();
    this.topoLayer.dispose();
    this.lotLayer.dispose();
    this.labelLayer.dispose();
    this.renderer.dispose();
  }
}
