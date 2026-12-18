import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { Crosshair, Eye, EyeOff, Film, Loader2, MapPin, Mountain, Move, Sparkles } from 'lucide-react';
import type { Wgs84Origin } from '@shared/schema/project.schema';
import { useProjectStore } from '../store/projectStore';
import { GeospatialScene } from '../three/GeospatialScene';
import { getSmoothedPoseForFrame } from '../three/poseSmoothing';
import type { TopoContourLine } from '../three/TopoContourLayer';
import {
  fetchTopoContours,
  getFrameExtractUrl,
  getStreamMediaUrl,
} from '../services/sidecarClient';

const WGS84_A = 6378137.0;
const WGS84_F = 1.0 / 298.257223563;
const WGS84_E2 = WGS84_F * (2.0 - WGS84_F);

function wgs84ToEcef(latDeg: number, lonDeg: number, altM: number): [number, number, number] {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const sinLon = Math.sin(lon);
  const cosLon = Math.cos(lon);
  const n = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
  return [
    (n + altM) * cosLat * cosLon,
    (n + altM) * cosLat * sinLon,
    (n * (1 - WGS84_E2) + altM) * sinLat,
  ];
}

function wgs84ToEnuLocal(
  latDeg: number,
  lonDeg: number,
  altM: number,
  origin: Wgs84Origin
): [number, number, number] {
  const p = wgs84ToEcef(latDeg, lonDeg, altM);
  const o = wgs84ToEcef(origin.lat, origin.lon, origin.altMeters);
  const dx = p[0] - o[0];
  const dy = p[1] - o[1];
  const dz = p[2] - o[2];
  const lat0 = (origin.lat * Math.PI) / 180;
  const lon0 = (origin.lon * Math.PI) / 180;
  const sinLat = Math.sin(lat0);
  const cosLat = Math.cos(lat0);
  const sinLon = Math.sin(lon0);
  const cosLon = Math.cos(lon0);
  return [
    -sinLon * dx + cosLon * dy,
    -sinLat * cosLon * dx - sinLat * sinLon * dy + cosLat * dz,
    cosLat * cosLon * dx + cosLat * sinLon * dy + sinLat * dz,
  ];
}

interface ProjectedPin {
  id: string;
  globalIndex: number;
  leftPct: number;
  topPct: number;
  isCurrentFrameAnchor: boolean;
  pixelX: number;
  pixelY: number;
}

export const VideoViewport: React.FC = () => {
  const {
    project,
    terrainGrid,
    proxyVideoPath,
    proxyLoading,
    proxyProgress,
    currentFrame,
    seekNonce,
    isPlaying,
    pendingLandmark,
    inspectorTab,
    selectedLabelId,
    setIsPlaying,
    selectLot,
    selectLabel,
    setInspectorTab,
    addLandmark,
    updateLandmark,
    updateManualNudge,
    updateLabel,
    setTerrainGrid,
    pushUndoSnapshot,
    setPendingLandmark,
  } = useProjectStore();

  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const webglCanvasRef = useRef<HTMLCanvasElement>(null);
  const calloutCanvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<GeospatialScene | null>(null);
  const showOverlayRef = useRef(true);
  const loopWorkRangeRef = useRef(true);

  const [showOverlay, setShowOverlay] = useState(true);
  const [showPins, setShowPins] = useState(false);
  const [showTopo, setShowTopo] = useState(false);
  // Direct Lot Drag is ON by default so users can simply grab the red lot & glide it into place!
  const [moveLotMode, setMoveLotMode] = useState(true);
  const [topoContours, setTopoContours] = useState<TopoContourLine[]>([]);
  const [topoLoading, setTopoLoading] = useState(false);
  const [checkerboardAlpha, setCheckerboardAlpha] = useState(false);
  const [viewportBox, setViewportBox] = useState({ width: 960, height: 540 });
  const [streamUrl, setStreamUrl] = useState<string | null>(null);
  const [posterUrl, setPosterUrl] = useState<string | null>(null);
  const [draggingPinId, setDraggingPinId] = useState<string | null>(null);
  const [projectedPins, setProjectedPins] = useState<ProjectedPin[]>([]);
  const lotDragRef = useRef<{
    target: 'lot' | 'label';
    labelId?: string;
    clampToGround?: boolean;
    startHoverZ?: number;
    hasDragged: boolean;
    startX: number;
    startY: number;
    startOffset: [number, number, number];
    startRot: [number, number, number];
    startLabelYaw?: number;
    startScale: number;
    camRight: THREE.Vector3;
    camUp: THREE.Vector3;
    invWorldQuat: THREE.Quaternion;
    worldScale: number;
    metersPerPxX: number;
    metersPerPxY: number;
  } | null>(null);

  const videoMeta = project.sourceVideo;
  const hasVideo = Boolean(videoMeta);
  const track = project.cameraTrack;

  useEffect(() => {
    showOverlayRef.current = showOverlay;
  }, [showOverlay]);

  // Immediately fetch crisp Frame 0 poster via FFmpeg so user never stares at a black screen
  useEffect(() => {
    if (!videoMeta?.path) {
      setPosterUrl(null);
      setTopoContours([]);
      setProjectedPins([]);
      setShowTopo(false);
      setShowPins(false);
      setCheckerboardAlpha(false);
      return;
    }
    let cancelled = false;
    getFrameExtractUrl(videoMeta.path, 0, 1280).then((u) => {
      if (!cancelled) setPosterUrl(u);
    });
    return () => {
      cancelled = true;
    };
  }, [videoMeta?.path]);

  // Stream proxy (or native 8-bit H.264 clip) via proper HTTP 206 byte-range endpoint
  useEffect(() => {
    if (!proxyVideoPath) {
      setStreamUrl(null);
      return;
    }
    let cancelled = false;
    getStreamMediaUrl(proxyVideoPath).then((u) => {
      if (!cancelled) setStreamUrl(u);
    });
    return () => {
      cancelled = true;
    };
  }, [proxyVideoPath]);

  // Compute fitted 16:9 (or source aspect) box inside container
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const aspect = videoMeta ? videoMeta.width / videoMeta.height : 16 / 9;

    const recalc = () => {
      const rect = el.getBoundingClientRect();
      const pad = 16;
      const availW = Math.max(320, rect.width - pad * 2);
      const availH = Math.max(180, rect.height - pad * 2);
      let w = availW;
      let h = w / aspect;
      if (h > availH) {
        h = availH;
        w = h * aspect;
      }
      setViewportBox({ width: Math.floor(w), height: Math.floor(h) });
    };

    recalc();
    const ro = new ResizeObserver(recalc);
    ro.observe(el);
    return () => ro.disconnect();
  }, [videoMeta]);

  // CRITICAL FIX: Initialize Three.js GeospatialScene whenever the video canvas mounts!
  useEffect(() => {
    if (!hasVideo) return;
    const canvas = webglCanvasRef.current;
    if (!canvas) return;

    const gs = new GeospatialScene(canvas, viewportBox.width, viewportBox.height);
    const st = useProjectStore.getState();
    gs.syncTerrainGrid(st.terrainGrid);
    gs.syncContent(st.project.lots, st.project.labels);
    gs.syncTopoContours(topoContours);
    gs.setTopoVisible(showTopo);
    sceneRef.current = gs;

    return () => {
      gs.dispose();
      sceneRef.current = null;
    };
  }, [hasVideo]);

  // Always fetch shared 3D DEM terrain heightfield + topo contours whenever originWgs84 loads
  // so 3D ridge occlusion & exact interior DEM lot draping are active immediately!
  useEffect(() => {
    if (!project.originWgs84) {
      setTopoContours([]);
      setTerrainGrid(null);
      return;
    }
    let cancelled = false;
    setTopoLoading(true);
    fetchTopoContours({
      originWgs84: project.originWgs84,
      radiusMeters: 420,
      intervalMeters: 10,
      demProvider: project.mapSettings.demProvider,
      mapboxToken: project.mapSettings.mapboxToken,
    })
      .then((res) => {
        if (!cancelled) {
          setTopoContours(res.contours);
          setTerrainGrid(res.terrainGrid ?? null);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setTopoLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    project.originWgs84?.lat,
    project.originWgs84?.lon,
    project.originWgs84?.altMeters,
    project.mapSettings.demProvider,
    project.mapSettings.mapboxToken,
    setTerrainGrid,
  ]);

  // Keep Three.js Terrain Holdout, Lots, and TopoContourLayer synced cleanly
  useEffect(() => {
    if (!sceneRef.current) return;
    sceneRef.current.syncTerrainGrid(terrainGrid);
    sceneRef.current.syncContent(project.lots, project.labels);
    sceneRef.current.syncTopoContours(topoContours);
    sceneRef.current.setTopoVisible(showTopo);
  }, [terrainGrid, topoContours, showTopo, project.lots, project.labels, hasVideo]);

  // Resize WebGL & Callout canvas cleanly
  useEffect(() => {
    if (sceneRef.current) {
      sceneRef.current.resize(viewportBox.width, viewportBox.height);
      const st = useProjectStore.getState();
      sceneRef.current.syncContent(st.project.lots, st.project.labels);
    }
    if (calloutCanvasRef.current) {
      calloutCanvasRef.current.width = viewportBox.width;
      calloutCanvasRef.current.height = viewportBox.height;
    }
  }, [viewportBox]);

  // Sync Three.js geometry whenever lots or labels change
  useEffect(() => {
    if (!sceneRef.current) return;
    sceneRef.current.syncContent(project.lots, project.labels);
  }, [project.lots, project.labels, hasVideo]);

  // Control play / pause cleanly — ALWAYS start from exact playhead position!
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || !streamUrl) return;
    if (isPlaying) {
      const st = useProjectStore.getState();
      const vMeta = st.project.sourceVideo;
      if (vMeta) {
        const maxF = Math.max(1, vMeta.frameCount - 1);
        const viewStart = st.trimmedViewRange ? st.trimmedViewRange.start : 0;
        const viewEnd = st.trimmedViewRange ? st.trimmedViewRange.end : maxF;
        let startFrame = st.currentFrame;
        if (st.trimmedViewRange && (startFrame < viewStart || startFrame >= viewEnd)) {
          startFrame = viewStart;
          st.setCurrentFrame(startFrame, false);
        } else if (!st.trimmedViewRange && startFrame >= maxF) {
          startFrame = st.trimStartFrame < maxF ? st.trimStartFrame : 0;
          st.setCurrentFrame(startFrame, false);
        }
        const targetSec = startFrame / vMeta.fps;
        if (vid.readyState >= 1 && Math.abs(vid.currentTime - targetSec) > 0.02) {
          vid.currentTime = targetSec;
        }
        // Only loop inside Work Range if playback started inside [trimStartFrame, trimEndFrame]
        loopWorkRangeRef.current =
          startFrame >= st.trimStartFrame && startFrame < st.trimEndFrame;
      }
      vid.play().catch(() => setIsPlaying(false));
    } else {
      vid.pause();
    }
  }, [isPlaying, streamUrl, setIsPlaying]);

  // Seek video ONLY on explicit user scrubs/frame steps (seekNonce) — never fights playback!
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || !videoMeta || !streamUrl) return;
    const targetSec = currentFrame / videoMeta.fps;
    if (vid.readyState >= 1 && Math.abs(vid.currentTime - targetSec) > 0.008) {
      vid.currentTime = targetSec;
    }
  }, [seekNonce, streamUrl]);

  // Single stable requestAnimationFrame loop (never torn down during playback!)
  useEffect(() => {
    let raf = 0;
    let lastReportedFrame = -1;
    let lastPinSignature = '';

    const tick = () => {
      const st = useProjectStore.getState();
      const vid = videoRef.current;
      const vMeta = st.project.sourceVideo;
      const trk = st.project.cameraTrack;

      let activeFrame = st.currentFrame;
      if (st.isPlaying && vid && vMeta && !vid.paused && vid.readyState >= 2) {
        activeFrame = Math.round(vid.currentTime * vMeta.fps);
        const maxF = Math.max(1, vMeta.frameCount - 1);
        const viewStart = st.trimmedViewRange ? st.trimmedViewRange.start : 0;
        const viewEnd = st.trimmedViewRange ? st.trimmedViewRange.end : maxF;
        if (loopWorkRangeRef.current && activeFrame >= st.trimEndFrame) {
          activeFrame = st.trimStartFrame;
          vid.currentTime = st.trimStartFrame / vMeta.fps;
        } else if (st.trimmedViewRange && (activeFrame >= viewEnd || activeFrame < viewStart)) {
          activeFrame = viewStart;
          vid.currentTime = viewStart / vMeta.fps;
        } else if (activeFrame >= maxF) {
          st.setIsPlaying(false);
        }
        if (activeFrame !== lastReportedFrame) {
          lastReportedFrame = activeFrame;
          st.setCurrentFrame(activeFrame, false);
        }
      }

      const gs = sceneRef.current;
      const calloutCtx = calloutCanvasRef.current?.getContext('2d') ?? null;
      if (gs) {
        if (showOverlayRef.current && trk && trk.frames.length > 0) {
          gs.applyIntrinsics(trk.intrinsics);
          gs.applyManualNudge(trk.manualNudge);
          const pose = getSmoothedPoseForFrame(
            trk.frames,
            activeFrame,
            trk.smoothingStrength ?? 0.75
          );
          if (pose) {
            gs.applyCameraPose(pose);
            gs.renderFrame(activeFrame, st.project.lots, st.project.labels, calloutCtx);

            // Project ALL landmarks into 3D screen space so they stay visible on EVERY frame!
            if (vMeta && trk.landmarks.length > 0 && st.project.originWgs84) {
              const nextPins: ProjectedPin[] = [];
              for (let idx = 0; idx < trk.landmarks.length; idx++) {
                const lm = trk.landmarks[idx];
                const isAnchor = Math.abs(lm.frameIndex - activeFrame) <= 1;
                if (isAnchor) {
                  nextPins.push({
                    id: lm.id,
                    globalIndex: idx,
                    leftPct: (lm.pixelX / vMeta.width) * 100,
                    topPct: (lm.pixelY / vMeta.height) * 100,
                    isCurrentFrameAnchor: true,
                    pixelX: lm.pixelX,
                    pixelY: lm.pixelY,
                  });
                } else {
                  const enu = wgs84ToEnuLocal(
                    lm.lat,
                    lm.lon,
                    lm.altMeters,
                    st.project.originWgs84
                  );
                  const proj = gs.projectEnuToNormalized(enu);
                  if (proj.visible && proj.x >= -0.05 && proj.x <= 1.05 && proj.y >= -0.05 && proj.y <= 1.05) {
                    nextPins.push({
                      id: lm.id,
                      globalIndex: idx,
                      leftPct: proj.x * 100,
                      topPct: proj.y * 100,
                      isCurrentFrameAnchor: false,
                      pixelX: proj.x * vMeta.width,
                      pixelY: proj.y * vMeta.height,
                    });
                  }
                }
              }
              const sig = nextPins
                .map((p) => `${p.id}:${p.leftPct.toFixed(1)},${p.topPct.toFixed(1)},${p.isCurrentFrameAnchor ? 1 : 0}`)
                .join('|');
              if (sig !== lastPinSignature) {
                lastPinSignature = sig;
                setProjectedPins(nextPins);
              }
            } else if (lastPinSignature !== '') {
              lastPinSignature = '';
              setProjectedPins([]);
            }
          }
        } else {
          const glCanvas = gs.getDomElement();
          calloutCtx?.clearRect(0, 0, glCanvas.width, glCanvas.height);
          gs.renderFrame(-99999, [], [], null);
        }
      }

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const handleViewportClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (draggingPinId || !pendingLandmark || !videoMeta || !track) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const normX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const normY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const pixelX = normX * videoMeta.width;
    const pixelY = normY * videoMeta.height;

    addLandmark({
      id: `lm_${Date.now().toString(36)}`,
      name: `Pin ${track.landmarks.length + 1}`,
      lat: pendingLandmark.lat,
      lon: pendingLandmark.lon,
      altMeters: project.originWgs84?.altMeters ?? 0,
      frameIndex: currentFrame,
      pixelX,
      pixelY,
    });
  };

  // Pointer drag handlers for moving any landmark pin pixel-by-pixel on ANY frame
  const handlePinPointerDown = (e: React.PointerEvent, pinId: string) => {
    e.stopPropagation();
    pushUndoSnapshot();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDraggingPinId(pinId);
  };

  const handlePinPointerMove = (e: React.PointerEvent, pinId: string) => {
    if (draggingPinId !== pinId || !stageRef.current || !videoMeta) return;
    e.stopPropagation();
    const rect = stageRef.current.getBoundingClientRect();
    const normX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const normY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    updateLandmark(pinId, {
      pixelX: normX * videoMeta.width,
      pixelY: normY * videoMeta.height,
      frameIndex: currentFrame,
    });
  };

  const handlePinPointerUp = (e: React.PointerEvent, pinId: string) => {
    if (draggingPinId !== pinId) return;
    e.stopPropagation();
    setDraggingPinId(null);
  };

  const selectedLabel =
    project.labels.find((lb) => lb.id === selectedLabelId) ?? null;
  const isMovingLabel = moveLotMode && inspectorTab === 'labels' && selectedLabel !== null;

  // Direct 3D click-to-select + 1-to-1 drag for Labels & Lots directly in the viewport!
  // Priority: (1) visible Label (tight UV + forgiving halo for distant mountain peaks like Lone Peak),
  // (2) visible Lot polygon underneath, (3) empty background fallback.
  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pendingLandmark || draggingPinId || !track || !sceneRef.current) return;
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const gs = sceneRef.current;

    const normX = (e.clientX - rect.left) / Math.max(1, rect.width);
    const normY = (e.clientY - rect.top) / Math.max(1, rect.height);
    const hit = showOverlay
      ? gs.pickViewportTarget(normX, normY, rect.width, rect.height)
      : null;

    let activeTarget: 'label' | 'lot' | null = null;
    let targetLabel = selectedLabel;
    let targetLotId: string | null = null;

    if (hit?.kind === 'label') {
      const found = project.labels.find((lb) => lb.id === hit.id) ?? null;
      if (found) {
        selectLabel(found.id);
        setInspectorTab('labels');
        targetLabel = found;
        activeTarget = 'label';
      }
    } else if (hit?.kind === 'lot') {
      selectLot(hit.id);
      if (inspectorTab === 'labels') {
        setInspectorTab('lots');
      }
      targetLotId = hit.id;
      activeTarget = 'lot';
    } else if (moveLotMode && inspectorTab !== 'labels') {
      // Clicking & dragging outside all polygons while in Move Lot / Align mode still nudges the lot
      activeTarget = 'lot';
    }

    if (!moveLotMode || !activeTarget) return;

    const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(gs.camera.quaternion).normalize();
    const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(gs.camera.quaternion).normalize();
    const invWorldQuat = gs.worldGroup.quaternion.clone().invert();
    const worldScale = Math.max(0.05, gs.worldGroup.scale.x);
    const intr = track.intrinsics;

    if (activeTarget === 'label' && targetLabel) {
      const labelWorldPos = new THREE.Vector3(
        targetLabel.anchorEnu[0] + targetLabel.offsetEnu[0],
        targetLabel.anchorEnu[1] + targetLabel.offsetEnu[1],
        targetLabel.anchorEnu[2] + targetLabel.offsetEnu[2] + 1.5
      ).applyMatrix4(gs.worldGroup.matrixWorld);
      const depth = Math.max(10, gs.camera.position.distanceTo(labelWorldPos));
      const metersPerPxX = ((intr.width / intr.fx) * depth) / Math.max(1, rect.width);
      const metersPerPxY = ((intr.height / intr.fy) * depth) / Math.max(1, rect.height);

      e.currentTarget.setPointerCapture(e.pointerId);
      lotDragRef.current = {
        target: 'label',
        labelId: targetLabel.id,
        clampToGround: targetLabel.clampToGround !== false,
        startHoverZ: targetLabel.offsetEnu[2],
        hasDragged: false,
        startX: e.clientX,
        startY: e.clientY,
        startOffset: [...targetLabel.offsetEnu],
        startRot: [0, 0, 0],
        startLabelYaw: targetLabel.rotationDeg,
        startScale: targetLabel.scale,
        camRight,
        camUp,
        invWorldQuat,
        worldScale,
        metersPerPxX,
        metersPerPxY,
      };
      return;
    }

    // Determine lot centroid depth from camera for exact 1-to-1 screen-space gliding
    const primaryLot =
      (targetLotId ? project.lots.find((l) => l.id === targetLotId) : null) ??
      project.lots.find((l) => l.visible) ??
      project.lots[0];
    const centroid = primaryLot
      ? new THREE.Vector3(
          primaryLot.centroidEnu[0],
          primaryLot.centroidEnu[1],
          primaryLot.centroidEnu[2]
        ).applyMatrix4(gs.worldGroup.matrixWorld)
      : new THREE.Vector3(0, 0, 0);

    const depth = Math.max(20, gs.camera.position.distanceTo(centroid));
    const metersPerPxX = ((intr.width / intr.fx) * depth) / Math.max(1, rect.width);
    const metersPerPxY = ((intr.height / intr.fy) * depth) / Math.max(1, rect.height);

    e.currentTarget.setPointerCapture(e.pointerId);
    lotDragRef.current = {
      target: 'lot',
      hasDragged: false,
      startX: e.clientX,
      startY: e.clientY,
      startOffset: [...track.manualNudge.offsetEnu],
      startRot: [...track.manualNudge.rotationDeg],
      startScale: track.manualNudge.scale,
      camRight,
      camUp,
      invWorldQuat,
      worldScale,
      metersPerPxX,
      metersPerPxY,
    };
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = lotDragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.hasDragged) {
      // Wait for 3px movement so a clean click to select a label/lot never nudges its position!
      if (Math.hypot(dx, dy) < 3) return;
      drag.hasDragged = true;
      pushUndoSnapshot();
    }

    if (drag.target === 'label' && drag.labelId) {
      if (e.shiftKey) {
        const nextScale = Math.max(0.3, Math.min(8.0, drag.startScale * (1 + dx * 0.004)));
        updateLabel(drag.labelId, { scale: nextScale });
        return;
      }
      if (e.altKey) {
        const nextYaw = (((drag.startLabelYaw ?? 0) + dx * 0.4 + 180) % 360 + 360) % 360 - 180;
        updateLabel(drag.labelId, { rotationDeg: Math.round(nextYaw) });
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        // Ctrl+Drag raises/lowers label hover height (Z) straight up/down above the ground
        const nextZ = (drag.startHoverZ ?? drag.startOffset[2]) + -dy * drag.metersPerPxY;
        updateLabel(drag.labelId, {
          offsetEnu: [drag.startOffset[0], drag.startOffset[1], nextZ],
        });
        return;
      }

      // Clamp to Ground (default): raycast mouse straight onto the 3D DEM hillside surface so
      // dragging a label from Lot 91 -> Lot 92 -> Lot 903 follows the exact mountain elevation!
      if (drag.clampToGround && stageRef.current && sceneRef.current) {
        const rect = stageRef.current.getBoundingClientRect();
        const ndcX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
        const ndcY = -(((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1);
        const groundHit = sceneRef.current.raycastGroundEnu(ndcX, ndcY);
        if (groundHit) {
          updateLabel(drag.labelId, {
            anchorEnu: groundHit,
            offsetEnu: [0, 0, drag.startHoverZ ?? 5],
          });
          return;
        }
      }

      const moveRight = dx * drag.metersPerPxX;
      const moveUp = -dy * drag.metersPerPxY;
      const deltaWorld = new THREE.Vector3()
        .addScaledVector(drag.camRight, moveRight)
        .addScaledVector(drag.camUp, moveUp);
      const deltaLocal = deltaWorld.applyQuaternion(drag.invWorldQuat).divideScalar(drag.worldScale);

      updateLabel(drag.labelId, {
        offsetEnu: [
          drag.startOffset[0] + deltaLocal.x,
          drag.startOffset[1] + deltaLocal.y,
          drag.startOffset[2] + deltaLocal.z,
        ],
      });
      return;
    }

    if (e.shiftKey) {
      // Shift + Drag scales the 3D lot smoothly
      const nextScale = Math.max(0.4, Math.min(2.0, drag.startScale * (1 + dx * 0.003)));
      updateManualNudge({ scale: nextScale });
      return;
    }
    if (e.altKey) {
      // Alt + Drag fine-rotates Yaw
      const nextRot: [number, number, number] = [
        drag.startRot[0],
        drag.startRot[1],
        Math.max(-35, Math.min(35, drag.startRot[2] + dx * 0.08)),
      ];
      updateManualNudge({ rotationDeg: nextRot });
      return;
    }

    const moveRight = dx * drag.metersPerPxX;
    const moveUp = -dy * drag.metersPerPxY;
    const delta = new THREE.Vector3()
      .addScaledVector(drag.camRight, moveRight)
      .addScaledVector(drag.camUp, moveUp);

    updateManualNudge({
      offsetEnu: [
        drag.startOffset[0] + delta.x,
        drag.startOffset[1] + delta.y,
        drag.startOffset[2] + delta.z,
      ],
    });
  };

  const handleStagePointerUp = () => {
    lotDragRef.current = null;
  };

  return (
    <div className="relative flex flex-col flex-1 bg-[#0a0c10] overflow-hidden">
      {/* Viewport top HUD */}
      <div className="flex items-center justify-between px-3 py-1.5 bg-[#12151c] border-b border-border text-xs">
        <div className="flex items-center gap-3">
          <span className="font-semibold text-slate-200 flex items-center gap-1.5">
            <Film className="w-3.5 h-3.5 text-red-400" />
            3D Drone Viewport
          </span>
          {videoMeta && (
            <span className="text-slate-400 font-mono">
              {videoMeta.width}×{videoMeta.height} · {videoMeta.fps.toFixed(2)} fps · Frame{' '}
              {currentFrame}
            </span>
          )}
          {track && (
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                track.status === 'geo_aligned'
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                  : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
              }`}
            >
              {track.status === 'geo_aligned'
                ? track.sfmFrames && track.sfmFrames.length > 0
                  ? `3D Visual + Geo-Locked${track.reprojectionErrorPx != null ? ` (${track.reprojectionErrorPx.toFixed(2)}px)` : ''}`
                  : 'Instant DJI Telemetry Preview'
                : '3D Tracked — Pick Landmarks to Align'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            disabled={!track}
            onClick={() => setMoveLotMode((v) => !v)}
            className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] border transition disabled:opacity-40 ${
              moveLotMode
                ? isMovingLabel
                  ? 'bg-indigo-600 border-indigo-400 text-white font-semibold'
                  : 'bg-red-600 border-red-400 text-white font-semibold'
                : 'bg-surface border-border text-slate-300 hover:bg-slate-800'
            }`}
            title={
              isMovingLabel
                ? `Drag directly in the viewport to move label "${selectedLabel?.text}" (Shift+Drag = Scale, Alt+Drag = Spin Cardinal Facing)`
                : 'Grab & drag the red 3D lot directly on screen (Shift+Drag = Scale, Alt+Drag = Rotate Yaw)'
            }
          >
            <Move className="w-3 h-3" />
            {isMovingLabel ? 'Move Label' : 'Move Lot'}
          </button>
          <button
            disabled={!project.originWgs84}
            onClick={() => setShowTopo((v) => !v)}
            className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] border transition disabled:opacity-40 ${
              showTopo
                ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200'
                : 'bg-surface border-border text-slate-400 hover:bg-slate-800'
            }`}
            title="Show/hide 3D DEM elevation contour lines (10m minor / 50m major — never rendered in exports)"
          >
            {topoLoading ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Mountain className="w-3 h-3" />
            )}
            Topo
          </button>
          <button
            onClick={() => setShowPins((v) => !v)}
            className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] border transition ${
              showPins
                ? 'bg-amber-500/20 border-amber-500/40 text-amber-200'
                : 'bg-surface border-border text-slate-400 hover:bg-slate-800'
            }`}
            title="Show/hide 3D landmark pins in viewport (never rendered in exports)"
          >
            <MapPin className="w-3 h-3" />
            Pins
          </button>
          <button
            onClick={() => setCheckerboardAlpha((v) => !v)}
            className={`px-2 py-1 rounded text-[11px] border transition ${
              checkerboardAlpha
                ? 'bg-indigo-600/30 border-indigo-400/50 text-indigo-200'
                : 'bg-surface border-border text-slate-300 hover:bg-slate-800'
            }`}
            title="Preview isolated alpha overlay on transparency checkerboard"
          >
            Alpha Only
          </button>
          <button
            onClick={() => setShowOverlay((v) => !v)}
            className="flex items-center gap-1 px-2 py-1 rounded text-[11px] bg-surface border border-border text-slate-200 hover:bg-slate-800"
          >
            {showOverlay ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            Overlay
          </button>
        </div>
      </div>

      {/* Pending Landmark Instruction Banner */}
      {pendingLandmark && (
        <div className="flex items-center justify-between px-3 py-1.5 bg-amber-500/20 border-b border-amber-500/40 text-amber-200 text-xs">
          <span className="flex items-center gap-2 font-medium">
            <Crosshair className="w-4 h-4 animate-pulse" />
            Click the matching landmark on the drone video frame to pair with Satellite Pin (
            {pendingLandmark.lat.toFixed(5)}, {pendingLandmark.lon.toFixed(5)})
          </span>
          <button
            onClick={() => setPendingLandmark(null)}
            className="px-2 py-0.5 rounded bg-amber-500/30 hover:bg-amber-500/40 text-amber-100"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Centered Video + Three.js WebGL + 2D Callout Stack */}
      <div
        ref={containerRef}
        className="flex-1 flex items-center justify-center relative overflow-hidden"
      >
        {!videoMeta ? (
          <div className="text-center max-w-md p-8 rounded-xl border border-dashed border-slate-700 bg-[#12151c]/70">
            <Sparkles className="w-10 h-10 text-red-400 mx-auto mb-3" />
            <h2 className="text-base font-semibold text-slate-100 mb-1">
              Load Drone Footage & KML / KMZ
            </h2>
            <p className="text-xs text-slate-400 leading-relaxed">
              Import a raw drone clip (.mp4 / .mov) and a lot boundary file (.kmz / .kml) from the
              top toolbar. Embedded DJI telemetry automatically previews the 3D lot overlay in under
              a second!
            </p>
          </div>
        ) : (
          <div
            ref={stageRef}
            onClick={handleViewportClick}
            onPointerDown={handleStagePointerDown}
            onPointerMove={handleStagePointerMove}
            onPointerUp={handleStagePointerUp}
            style={{
              width: viewportBox.width,
              height: viewportBox.height,
              backgroundImage: checkerboardAlpha
                ? 'linear-gradient(45deg, #252933 25%, transparent 25%), linear-gradient(-45deg, #252933 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #252933 75%), linear-gradient(-45deg, transparent 75%, #252933 75%)'
                : undefined,
              backgroundSize: checkerboardAlpha ? '20px 20px' : undefined,
              backgroundPosition: checkerboardAlpha ? '0 0, 0 10px, 10px -10px, -10px 0px' : undefined,
            }}
            className={`relative rounded overflow-hidden shadow-2xl border border-slate-800 bg-black ${
              pendingLandmark
                ? 'cursor-crosshair ring-2 ring-amber-400'
                : moveLotMode
                  ? 'cursor-move ring-2 ring-red-500/70'
                  : ''
            }`}
          >
            {/* Instant Frame 0 Poster (shows immediately while proxy encodes so never black!) */}
            {posterUrl && !streamUrl && !checkerboardAlpha && (
              <img
                src={posterUrl}
                alt="Drone clip preview"
                className="absolute inset-0 w-full h-full object-contain pointer-events-none"
              />
            )}

            {/* Background Drone Video via HTTP 206 Range-Streamed Seek-Friendly Proxy */}
            {streamUrl && (
              <video
                ref={videoRef}
                key={streamUrl}
                src={streamUrl}
                poster={posterUrl ?? undefined}
                muted
                playsInline
                preload="auto"
                onLoadedMetadata={(e) => {
                  const st = useProjectStore.getState();
                  const vMeta = st.project.sourceVideo;
                  if (vMeta && st.currentFrame > 0) {
                    e.currentTarget.currentTime = st.currentFrame / vMeta.fps;
                  }
                  if (st.isPlaying && e.currentTarget.paused) {
                    e.currentTarget.play().catch(() => {});
                  }
                }}
                className={`absolute inset-0 w-full h-full object-contain pointer-events-none ${
                  checkerboardAlpha ? 'opacity-0' : 'opacity-100'
                }`}
              />
            )}

            {/* Proxy Encoding Status Pill */}
            {proxyLoading && (
              <div className="absolute top-3 left-3 z-30 flex items-center gap-2 px-3 py-1.5 rounded-full bg-black/75 border border-slate-700 text-xs text-slate-200 backdrop-blur">
                <Loader2 className="w-3.5 h-3.5 text-sky-400 animate-spin" />
                Optimizing 60fps proxy ({Math.round(proxyProgress * 100)}%) — cached for instant reopen...
              </div>
            )}

            {/* Three.js 3D Polygon + Ground-Plane Text Canvas */}
            <canvas
              ref={webglCanvasRef}
              width={viewportBox.width}
              height={viewportBox.height}
              className="absolute inset-0 w-full h-full pointer-events-none"
            />

            {/* Crisp 2D Vector Callout Labels Canvas */}
            <canvas
              ref={calloutCanvasRef}
              width={viewportBox.width}
              height={viewportBox.height}
              className="absolute inset-0 w-full h-full pointer-events-none"
            />

            {/* Persistent 3D-Projected Draggable Landmark Pins (UI-only, never exported!) */}
            {showPins &&
              projectedPins.map((pin) => {
                const isDragging = draggingPinId === pin.id;
                return (
                  <div
                    key={pin.id}
                    onPointerDown={(e) => handlePinPointerDown(e, pin.id)}
                    onPointerMove={(e) => handlePinPointerMove(e, pin.id)}
                    onPointerUp={(e) => handlePinPointerUp(e, pin.id)}
                    style={{ left: `${pin.leftPct}%`, top: `${pin.topPct}%` }}
                    title={`Pin #${pin.globalIndex + 1} (${pin.isCurrentFrameAnchor ? 'anchored here' : '3D projected'}) — drag to reposition`}
                    className={`absolute -translate-x-1/2 -translate-y-1/2 z-20 cursor-grab active:cursor-grabbing select-none ${
                      isDragging ? 'scale-125' : 'hover:scale-110'
                    } transition-transform`}
                  >
                    <div
                      className={`w-6 h-6 rounded-full border-2 shadow-lg flex items-center justify-center text-[10px] font-bold ${
                        isDragging
                          ? 'border-white bg-red-500 text-white ring-4 ring-red-500/40'
                          : pin.isCurrentFrameAnchor
                            ? 'border-white bg-amber-400 text-black'
                            : 'border-amber-300 bg-black/65 text-amber-200'
                      }`}
                    >
                      {pin.globalIndex + 1}
                    </div>
                  </div>
                );
              })}
          </div>
        )}
      </div>
    </div>
  );
};
