import React, { useEffect, useRef, useState } from 'react';
import { Crosshair, Eye, EyeOff, Film, Sparkles } from 'lucide-react';
import type { CameraFramePose } from '@shared/schema/project.schema';
import { useProjectStore } from '../store/projectStore';
import { GeospatialScene } from '../three/GeospatialScene';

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
    currentFrame,
    isPlaying,
    trimStartFrame,
    trimEndFrame,
    pendingLandmark,
    setCurrentFrame,
    setIsPlaying,
    addLandmark,
    setPendingLandmark,
  } = useProjectStore();

  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const webglCanvasRef = useRef<HTMLCanvasElement>(null);
  const calloutCanvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<GeospatialScene | null>(null);

  const [showOverlay, setShowOverlay] = useState(true);
  const [checkerboardAlpha, setCheckerboardAlpha] = useState(false);
  const [viewportBox, setViewportBox] = useState({ width: 960, height: 540 });

  const videoMeta = project.sourceVideo;
  const track = project.cameraTrack;

  const videoSrcUrl =
    proxyVideoPath && window.lotDesktop
      ? window.lotDesktop.toMediaUrl(proxyVideoPath)
      : videoMeta?.path && window.lotDesktop
        ? window.lotDesktop.toMediaUrl(videoMeta.path)
        : null;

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

  // Playback loop synchronized to video time
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || !videoMeta) return;

    if (isPlaying) {
      vid.play().catch(() => setIsPlaying(false));
    } else {
      vid.pause();
    }
  }, [isPlaying, videoMeta, setIsPlaying]);

  // Seek video when scrubbing while paused
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || !videoMeta || isPlaying) return;
    const targetSec = currentFrame / videoMeta.fps;
    if (Math.abs(vid.currentTime - targetSec) > 0.012) {
      vid.currentTime = targetSec;
    }
  }, [currentFrame, videoMeta, isPlaying]);

  // AnimationFrame loop: updates currentFrame during playback + renders Three.js + Callout labels
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const vid = videoRef.current;
      let activeFrame = currentFrame;
      if (isPlaying && vid && videoMeta) {
        activeFrame = Math.round(vid.currentTime * videoMeta.fps);
        if (activeFrame >= trimEndFrame) {
          activeFrame = trimStartFrame;
          vid.currentTime = trimStartFrame / videoMeta.fps;
        }
        setCurrentFrame(activeFrame);
      }

      const gs = sceneRef.current;
      const calloutCtx = calloutCanvasRef.current?.getContext('2d') ?? null;
      if (gs) {
        if (showOverlay && track && track.frames.length > 0) {
          gs.applyIntrinsics(track.intrinsics);
          gs.applyManualNudge(track.manualNudge);
          const pose = findPoseForFrame(track.frames, activeFrame);
          if (pose) {
            gs.applyCameraPose(pose);
            gs.renderFrame(activeFrame, project.lots, project.labels, calloutCtx);
          }
        } else {
          // Clear overlay canvases when hidden or untracked
          const glCanvas = gs.getDomElement();
          const ctx2 = calloutCtx;
          ctx2?.clearRect(0, 0, glCanvas.width, glCanvas.height);
          gs.renderFrame(-99999, [], [], null);
        }
      }

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [
    currentFrame,
    isPlaying,
    videoMeta,
    trimStartFrame,
    trimEndFrame,
    showOverlay,
    track,
    project.lots,
    project.labels,
    setCurrentFrame,
  ]);

  const handleViewportClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!pendingLandmark || !videoMeta || !track) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const normX = (e.clientX - rect.left) / rect.width;
    const normY = (e.clientY - rect.top) / rect.height;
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

  const frameLandmarks =
    track?.landmarks.filter((lm) => Math.abs(lm.frameIndex - currentFrame) <= 2) ?? [];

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
                ? `3D Geo-Locked${track.reprojectionErrorPx != null ? ` (${track.reprojectionErrorPx.toFixed(2)}px)` : ''}`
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
              top toolbar. Embedded DJI telemetry is detected automatically, and 3D camera tracking
              runs locally on your machine.
            </p>
          </div>
        ) : (
          <div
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
            {/* Background Drone Video */}
            {videoSrcUrl && (
              <video
                ref={videoRef}
                src={videoSrcUrl}
                muted
                playsInline
                preload="auto"
                className={`absolute inset-0 w-full h-full object-contain pointer-events-none ${
                  checkerboardAlpha ? 'opacity-0' : 'opacity-100'
                }`}
              />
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

            {/* Landmark Pins Overlay */}
            {frameLandmarks.map((lm, idx) => {
              const leftPct = (lm.pixelX / videoMeta.width) * 100;
              const topPct = (lm.pixelY / videoMeta.height) * 100;
              return (
                <div
                  key={lm.id}
                  style={{ left: `${leftPct}%`, top: `${topPct}%` }}
                  className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none flex items-center gap-1"
                >
                  <div className="w-4 h-4 rounded-full border-2 border-amber-300 bg-amber-500/80 shadow flex items-center justify-center text-[9px] font-bold text-black">
                    {idx + 1}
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
