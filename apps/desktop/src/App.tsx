import React, { useEffect, useState } from 'react';
import {
  Compass,
  Download,
  Film,
  FolderOpen,
  Layers,
  MapPin,
  Redo2,
  Save,
  Settings,
  Sparkles,
  Type,
  Undo2,
} from 'lucide-react';
import type { LotFeature, LotProject } from '@shared/schema/project.schema';
import { useProjectStore } from './store/projectStore';
import {
  checkEngineHealth,
  fetchTelemetryPreview,
  generatePreviewProxy,
  parseKmlFile,
  pollTrackStatus,
  probeVideoFile,
  startTrackingJob,
} from './services/sidecarClient';
import { VideoViewport } from './components/VideoViewport';
import { SatelliteAlignPane } from './components/SatelliteAlignPane';
import { LotInspector } from './components/LotInspector';
import { LabelInspector } from './components/LabelInspector';
import { TimelineBar } from './components/TimelineBar';
import { ExportDialog } from './components/ExportDialog';
import { SettingsModal } from './components/SettingsModal';

export const App: React.FC = () => {
  const {
    project,
    undoStack,
    redoStack,
    projectFilePath,
    trimStartFrame,
    trimEndFrame,
    inspectorTab,
    trackProgress,
    setProject,
    setSourceVideo,
    setProxyVideoPath,
    setProxyLoading,
    setKmlData,
    setCameraTrack,
    setInspectorTab,
    setTrackProgress,
    setAvailableFonts,
    undo,
    redo,
  } = useProjectStore();

  const [engineOnline, setEngineOnline] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Poll engine health on startup & load installed system fonts
  useEffect(() => {
    let cancelled = false;
    const ping = async () => {
      try {
        await checkEngineHealth();
        if (!cancelled) setEngineOnline(true);
      } catch {
        if (!cancelled) setTimeout(ping, 1200);
      }
    };
    ping();

    if (window.lotDesktop) {
      window.lotDesktop
        .listSystemFonts()
        .then((fonts) => {
          if (!cancelled && fonts.length) {
            setAvailableFonts(fonts.map((f) => f.family));
          }
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [setAvailableFonts]);

  // Global Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z Undo/Redo shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          useProjectStore.getState().redo();
        } else {
          useProjectStore.getState().undo();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        useProjectStore.getState().redo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const tryInstantTelemetryPreview = async (
    videoPath: string,
    originWgs84?: { lat: number; lon: number; altMeters: number } | null
  ) => {
    try {
      const prev = await fetchTelemetryPreview(videoPath, originWgs84);
      if (prev.available && prev.intrinsics && prev.frames && prev.frames.length > 0) {
        setCameraTrack(
          {
            status: 'geo_aligned',
            intrinsics: prev.intrinsics,
            frames: prev.frames,
            landmarks: [],
            manualNudge: { offsetEnu: [0, 0, 0], rotationDeg: [0, 0, 0], scale: 1.0 },
          },
          null,
          prev.originWgs84
        );
        setStatusBanner(
          'Instant DJI 3D Telemetry Preview active! Scrub to inspect the lot, or click "3. Track 3D Camera" for sub-pixel lock.'
        );
      }
    } catch {
      // Optional preview; ignore if clip has no DJI telemetry
    }
  };

  const handleOpenVideo = async () => {
    if (!window.lotDesktop) return;
    const videoPath = await window.lotDesktop.openVideoDialog();
    if (!videoPath) return;
    setStatusBanner('Probing video & building seek-friendly 60fps preview proxy...');
    setProxyLoading(true);
    try {
      const meta = await probeVideoFile(videoPath);
      setSourceVideo(meta, null);

      // Kick off instant DJI telemetry preview if KML is already loaded
      const currOrigin = useProjectStore.getState().project.originWgs84;
      if (meta.hasEmbeddedDjiTelemetry || meta.srtTelemetryPath) {
        tryInstantTelemetryPreview(videoPath, currOrigin);
      }

      // Skip proxy generation completely for browser-native 8-bit H.264 clips!
      if (meta.isBrowserPlayable) {
        setProxyVideoPath(videoPath);
        setProxyLoading(false);
        setStatusBanner(
          meta.hasEmbeddedDjiTelemetry
            ? 'Direct playback ready (zero proxy needed — DJI telemetry detected!)'
            : 'Direct playback ready (zero proxy needed).'
        );
        return;
      }

      // Generate GPU-accelerated zero-B-frame proxy for 10-bit HEVC clips (cached on disk!)
      generatePreviewProxy(videoPath)
        .then((p) => {
          setProxyVideoPath(p.proxyPath);
          setProxyLoading(false);
          setStatusBanner(
            meta.hasEmbeddedDjiTelemetry
              ? 'Smooth preview ready (Embedded DJI telemetry detected — instant 3D lot preview enabled!)'
              : 'Smooth preview ready.'
          );
        })
        .catch(() => {
          setProxyLoading(false);
          setStatusBanner('Video loaded (proxy generation failed; check FFmpeg).');
        });
    } catch (err) {
      setProxyLoading(false);
      setStatusBanner(`Failed to open video: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleOpenKml = async () => {
    if (!window.lotDesktop) return;
    const kmlPath = await window.lotDesktop.openKmlDialog();
    if (!kmlPath) return;
    setStatusBanner('Parsing KML/KMZ & draping lot polygons onto 3D mountain elevation (DEM)...');
    try {
      const parsed = await parseKmlFile(
        kmlPath,
        project.mapSettings.demProvider,
        project.mapSettings.mapboxToken
      );
      const outFrame = project.sourceVideo
        ? Math.min(trimEndFrame, project.sourceVideo.frameCount - 1)
        : 300;
      const lots: LotFeature[] = parsed.lots.map((l) => ({
        ...l,
        animation: {
          inFrame: trimStartFrame,
          outFrame,
          preset: 'fade',
          transitionFrames: 24,
        },
      }));
      setKmlData(kmlPath, parsed.originWgs84, lots);
      setStatusBanner(`Loaded ${lots.length} lot(s) draped onto 3D terrain elevation.`);

      // If a DJI video is already loaded (and not visually SfM-tracked yet), snap instant telemetry preview!
      const st = useProjectStore.getState().project;
      if (
        st.sourceVideo &&
        (st.sourceVideo.hasEmbeddedDjiTelemetry || st.sourceVideo.srtTelemetryPath) &&
        (!st.cameraTrack || !st.cameraTrack.sfmFrames?.length)
      ) {
        await tryInstantTelemetryPreview(st.sourceVideo.path, parsed.originWgs84);
      }
    } catch (err) {
      setStatusBanner(`KML Error: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleRunTrack = async () => {
    if (!project.sourceVideo) return;
    setTrackProgress({ active: true, progress: 0.02, message: 'Starting 3D camera tracker...' });
    try {
      const { jobId } = await startTrackingJob({
        videoPath: project.sourceVideo.path,
        startFrame: trimStartFrame,
        endFrame: trimEndFrame,
        originWgs84: project.originWgs84,
        useTelemetryAutoAlign: true,
      });

      const poll = async () => {
        const st = await pollTrackStatus(jobId);
        if (st.status === 'running') {
          setTrackProgress({ active: true, progress: st.progress, message: st.message });
          setTimeout(poll, 600);
          return;
        }
        if (st.status === 'failed') {
          setTrackProgress({
            active: false,
            progress: 0,
            message: st.message,
            error: st.error ?? 'Tracking failed',
          });
          return;
        }
        if (st.status === 'completed' && st.result) {
          setCameraTrack(
            {
              status: st.result.status,
              intrinsics: st.result.intrinsics,
              sfmFrames: st.result.sfmFrames,
              frames: st.result.frames,
              landmarks: [],
              manualNudge: { offsetEnu: [0, 0, 0], rotationDeg: [0, 0, 0], scale: 1.0 },
              reprojectionErrorPx: st.result.reprojectionErrorPx,
              telemetryScaleMeters: st.result.telemetryScaleMeters,
            },
            jobId,
            st.result.originWgs84
          );
          setTrackProgress({ active: false, progress: 1, message: st.message });
          setStatusBanner(
            `3D Track complete in ${st.result.elapsedSec}s (${st.result.numKeyframesRegistered}/${st.result.numKeyframesExtracted} keyframes, ${st.result.reprojectionErrorPx}px error).`
          );
        }
      };
      setTimeout(poll, 500);
    } catch (err) {
      setTrackProgress({
        active: false,
        progress: 0,
        message: 'Failed to start tracking',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleSaveProject = async () => {
    if (!window.lotDesktop) return;
    const target = projectFilePath || (await window.lotDesktop.saveProjectDialog(`${project.name}.lotproj`));
    if (!target) return;
    await window.lotDesktop.writeJsonFile(target, project);
    setProject(project, target);
    setStatusBanner(`Project saved to ${target}`);
  };

  const handleOpenProject = async () => {
    if (!window.lotDesktop) return;
    const file = await window.lotDesktop.openProjectDialog();
    if (!file) return;
    const loaded = (await window.lotDesktop.readJsonFile(file)) as LotProject;
    setProject(loaded, file);
    if (loaded.sourceVideo?.path) {
      setProxyLoading(true);
      generatePreviewProxy(loaded.sourceVideo.path)
        .then((p) => {
          setProxyVideoPath(p.proxyPath);
          setProxyLoading(false);
        })
        .catch(() => setProxyLoading(false));
    }
    setStatusBanner(`Opened project ${file}`);
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0e1015] text-slate-100 overflow-hidden">
      {/* Top Workflow Toolbar */}
      <header className="h-12 px-3 bg-[#14171d] border-b border-border flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-red-500 to-rose-700 flex items-center justify-center shadow">
            <Compass className="w-4 h-4 text-white" />
          </div>
          <div>
            <div className="text-xs font-bold tracking-wide text-white leading-none">
              DRONE LOT OVERLAYS
            </div>
            <div className="text-[10px] text-slate-400 flex items-center gap-1.5 mt-0.5">
              <span
                className={`w-1.5 h-1.5 rounded-full ${engineOnline ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'}`}
              />
              {engineOnline ? 'Local 3D Engine Ready' : 'Starting 3D Engine...'}
            </div>
          </div>
        </div>

        {/* Core 4-Step Pipeline Buttons */}
        <div className="flex items-center gap-2 text-xs">
          <button
            disabled={!engineOnline}
            onClick={handleOpenVideo}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-surface border border-border hover:bg-slate-700 disabled:opacity-40 font-medium"
          >
            <Film className="w-3.5 h-3.5 text-sky-400" />
            1. Load Video
          </button>

          <button
            disabled={!engineOnline}
            onClick={handleOpenKml}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-surface border border-border hover:bg-slate-700 disabled:opacity-40 font-medium"
          >
            <MapPin className="w-3.5 h-3.5 text-emerald-400" />
            2. Load KML/KMZ
          </button>

          <button
            disabled={!engineOnline || !project.sourceVideo || trackProgress.active}
            onClick={handleRunTrack}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-700 disabled:text-slate-400 text-white font-semibold"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {trackProgress.active
              ? `Tracking ${Math.round(trackProgress.progress * 100)}%`
              : '3. Track 3D Camera'}
          </button>

          <button
            disabled={!project.sourceVideo || !project.cameraTrack}
            onClick={() => setExportOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-red-600 hover:bg-red-500 disabled:bg-slate-700 disabled:text-slate-400 text-white font-semibold"
          >
            <Download className="w-3.5 h-3.5" />
            4. Export Alpha .mov
          </button>
        </div>

        {/* Undo/Redo + Project & Settings Icons */}
        <div className="flex items-center gap-1.5">
          <button
            disabled={undoStack.length === 0}
            onClick={undo}
            className="p-1.5 rounded bg-surface border border-border hover:bg-slate-700 disabled:opacity-35 text-slate-300"
            title="Undo (Ctrl+Z)"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            disabled={redoStack.length === 0}
            onClick={redo}
            className="p-1.5 rounded bg-surface border border-border hover:bg-slate-700 disabled:opacity-35 text-slate-300 mr-1"
            title="Redo (Ctrl+Y)"
          >
            <Redo2 className="w-4 h-4" />
          </button>
          <button
            onClick={handleOpenProject}
            className="p-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-300"
            title="Open .lotproj"
          >
            <FolderOpen className="w-4 h-4" />
          </button>
          <button
            onClick={handleSaveProject}
            className="p-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-300"
            title="Save .lotproj"
          >
            <Save className="w-4 h-4" />
          </button>
          <button
            onClick={() => setSettingsOpen(true)}
            className="p-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-300"
            title="Satellite & DEM Settings"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Live Tracking Progress Bar / Status Notification */}
      {(trackProgress.active || trackProgress.error || statusBanner) && (
        <div className="px-3 py-1 bg-[#181d26] border-b border-border text-[11px] flex items-center justify-between gap-4">
          <span className={trackProgress.error ? 'text-red-300' : 'text-slate-300 truncate'}>
            {trackProgress.active
              ? trackProgress.message
              : trackProgress.error || statusBanner}
          </span>
          {trackProgress.active && (
            <div className="w-48 h-1.5 rounded-full bg-slate-800 overflow-hidden shrink-0">
              <div
                style={{ width: `${Math.round(trackProgress.progress * 100)}%` }}
                className="h-full bg-indigo-500 transition-all duration-200"
              />
            </div>
          )}
        </div>
      )}

      {/* Main Split Workspace: Left Viewport + Right Inspector */}
      <div className="flex-1 flex min-h-0">
        <div className="flex-1 flex flex-col min-w-0">
          <VideoViewport />
          <TimelineBar />
        </div>

        {/* Right Inspector Sidebar */}
        <aside className="w-[360px] shrink-0 bg-[#14171d] border-l border-border flex flex-col">
          <div className="grid grid-cols-3 border-b border-border text-xs font-semibold">
            {[
              { id: 'align' as const, label: 'Align & Map', icon: MapPin },
              { id: 'lots' as const, label: 'Lots', icon: Layers },
              { id: 'labels' as const, label: 'Labels', icon: Type },
            ].map((tab) => {
              const Icon = tab.icon;
              const active = inspectorTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setInspectorTab(tab.id)}
                  className={`flex items-center justify-center gap-1.5 py-2.5 border-b-2 transition ${
                    active
                      ? 'border-red-500 text-white bg-[#1a1f28]'
                      : 'border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex-1 min-h-0">
            {inspectorTab === 'align' && <SatelliteAlignPane />}
            {inspectorTab === 'lots' && <LotInspector />}
            {inspectorTab === 'labels' && <LabelInspector />}
          </div>
        </aside>
      </div>

      <ExportDialog open={exportOpen} onClose={() => setExportOpen(false)} />
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  );
};
