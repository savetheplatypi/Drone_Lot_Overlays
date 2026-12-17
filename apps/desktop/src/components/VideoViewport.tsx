import React, { useEffect, useRef, useState } from 'react';
import { Crosshair, Eye, EyeOff, Film, Loader2, Sparkles } from 'lucide-react';
import type { CameraFramePose } from '@shared/schema/project.schema';
import { useProjectStore } from '../store/projectStore';
import { GeospatialScene } from '../three/GeospatialScene';
import { getFrameExtractUrl, getStreamMediaUrl } from '../services/sidecarClient';

function findPoseForFrame(frames: CameraFramePose[], frameIndex: number): CameraFramePose | null {
  if (!frames.length) return null;
  const firstIdx = frames[0].frameIndex;
  const guess = frameIndex - firstIdx;
  if (guess >= 0 && guess < frames.length && frames[guess].frameIndex === frameIndex) {
    return frames[guess];
  }
  let best = frames[0];
  let bestDist = Math.abs(frames[0].frameIndex - frameIndex);
  for (let i = 1; i < frames.length; i++) {
    const d = Math.abs(frames[i].frameIndex - frameIndex);
    if (d < bestDist) {
      best = frames[i];
      bestDist = d;
    }
  }
  return best;
}

export const VideoViewport: React.FC = () => {
  const {
    project,
    proxyVideoPath,
    proxyLoading,
    currentFrame,
    seekNonce,
    isPlaying,
    pendingLandmark,
    setIsPlaying,
    addLandmark,
    updateLandmark,
    setPendingLandmark,
  } = useProjectStore();

  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const webglCanvasRef = useRef<HTMLCanvasElement>(null);
  const calloutCanvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<GeospatialScene | null>(null);
  const showOverlayRef = useRef(true);

  const [showOverlay, setShowOverlay] = useState(true);
  const [checkerboardAlpha, setCheckerboardAlpha] = useState(false);
  const [viewportBox, setViewportBox] = useState({ width: 960, height: 540 });
  const [streamUrl, setStreamUrl] = useState<string | null>(null);
  const [posterUrl, setPosterUrl] = useState<string | null>(null);
  const [draggingPinId, setDraggingPinId] = useState<string | null>(null);

  const videoMeta = project.sourceVideo;
  const track = project.cameraTrack;

  useEffect(() => {
    showOverlayRef.current = showOverlay;
  }, [showOverlay]);

  // Immediately fetch crisp Frame 0 poster via FFmpeg so user never stares at a black screen
  useEffect(() => {
    if (!videoMeta?.path) {
      setPosterUrl(null);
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

  // Stream ONLY the seek-friendly zero-B-frame proxy via proper HTTP 206 byte-range endpoint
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

  // Initialize Three.js GeospatialScene once canvas mounts
  useEffect(() => {
    const canvas = webglCanvasRef.current;
    if (!canvas) return;
    const gs = new GeospatialScene(canvas, viewportBox.width, viewportBox.height);
    sceneRef.current = gs;
    return () => {
      gs.dispose();
      sceneRef.current = null;
    };
  }, []);

  // Resize WebGL & Callout canvas cleanly
  useEffect(() => {
    if (sceneRef.current) {
      sceneRef.current.resize(viewportBox.width, viewportBox.height);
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
  }, [project.lots, project.labels, viewportBox]);

  // Control play / pause cleanly
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || !streamUrl) return;
    if (isPlaying) {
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

    const tick = () => {
      const st = useProjectStore.getState();
      const vid = videoRef.current;
      const vMeta = st.project.sourceVideo;
      const trk = st.project.cameraTrack;

      let activeFrame = st.currentFrame;
      if (st.isPlaying && vid && vMeta && !vid.paused && vid.readyState >= 2) {
        activeFrame = Math.round(vid.currentTime * vMeta.fps);
        if (activeFrame >= st.trimEndFrame) {
          activeFrame = st.trimStartFrame;
          vid.currentTime = st.trimStartFrame / vMeta.fps;
        }
        if (activeFrame !== lastReportedFrame) {
          lastReportedFrame = activeFrame;
          // Pass isUserSeek=false so we never trigger a feedback seek on <video>
          st.setCurrentFrame(activeFrame, false);
        }
      }

      const gs = sceneRef.current;
      const calloutCtx = calloutCanvasRef.current?.getContext('2d') ?? null;
      if (gs) {
        if (showOverlayRef.current && trk && trk.frames.length > 0) {
          gs.applyIntrinsics(trk.intrinsics);
          gs.applyManualNudge(trk.manualNudge);
          const pose = findPoseForFrame(trk.frames, activeFrame);
          if (pose) {
            gs.applyCameraPose(pose);
            gs.renderFrame(activeFrame, st.project.lots, st.project.labels, calloutCtx);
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

  // Pointer drag handlers for moving placed landmark pins pixel-by-pixel on the drone video
  const handlePinPointerDown = (e: React.PointerEvent, pinId: string) => {
    e.stopPropagation();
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

  const frameLandmarks =
    track?.landmarks
      .map((lm, idx) => ({ lm, globalIndex: idx }))
      .filter(({ lm }) => Math.abs(lm.frameIndex - currentFrame) <= 3) ?? [];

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
              pendingLandmark ? 'cursor-crosshair ring-2 ring-amber-400' : ''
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
                className={`absolute inset-0 w-full h-full object-contain pointer-events-none ${
                  checkerboardAlpha ? 'opacity-0' : 'opacity-100'
                }`}
              />
            )}

            {/* Proxy Encoding Status Pill */}
            {proxyLoading && (
              <div className="absolute top-3 left-3 z-30 flex items-center gap-2 px-3 py-1.5 rounded-full bg-black/75 border border-slate-700 text-xs text-slate-200 backdrop-blur">
                <Loader2 className="w-3.5 h-3.5 text-sky-400 animate-spin" />
                Optimizing smooth 60fps preview proxy...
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

            {/* Draggable Landmark Pins Overlay */}
            {frameLandmarks.map(({ lm, globalIndex }) => {
              const leftPct = (lm.pixelX / videoMeta.width) * 100;
              const topPct = (lm.pixelY / videoMeta.height) * 100;
              const isDragging = draggingPinId === lm.id;
              return (
                <div
                  key={lm.id}
                  onPointerDown={(e) => handlePinPointerDown(e, lm.id)}
                  onPointerMove={(e) => handlePinPointerMove(e, lm.id)}
                  onPointerUp={(e) => handlePinPointerUp(e, lm.id)}
                  style={{ left: `${leftPct}%`, top: `${topPct}%` }}
                  title={`Drag Pin #${globalIndex + 1} to fine-tune (${Math.round(lm.pixelX)}, ${Math.round(lm.pixelY)})`}
                  className={`absolute -translate-x-1/2 -translate-y-1/2 z-20 cursor-grab active:cursor-grabbing select-none ${
                    isDragging ? 'scale-125' : 'hover:scale-110'
                  } transition-transform`}
                >
                  <div
                    className={`w-6 h-6 rounded-full border-2 shadow-lg flex items-center justify-center text-[10px] font-bold ${
                      isDragging
                        ? 'border-white bg-red-500 text-white ring-4 ring-red-500/40'
                        : 'border-white bg-amber-400 text-black'
                    }`}
                  >
                    {globalIndex + 1}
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
