import React, { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import {
  ChevronDown,
  ChevronRight,
  Compass,
  Crosshair,
  MapPin,
  RotateCcw,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';
import type { MapProviderSettings } from '@shared/schema/project.schema';
import { useProjectStore } from '../store/projectStore';
import {
  autoCalibrateTrackWithProgress,
  autoMatchLandmarks,
  fetchTelemetryPreview,
  pollTrackStatus,
  sampleDemAltitude,
  solveLandmarkAlignment,
  startTrackingJob,
} from '../services/sidecarClient';

function buildSatelliteTileUrl(settings: MapProviderSettings): string[] {
  switch (settings.satelliteProvider) {
    case 'usgs_naip':
      return [
        'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}',
      ];
    case 'mapbox':
      if (settings.mapboxToken) {
        return [
          `https://api.mapbox.com/v4/mapbox.satellite/{z}/{x}/{y}@2x.jpg90?access_token=${settings.mapboxToken}`,
        ];
      }
      break;
    case 'maptiler':
      if (settings.maptilerKey) {
        return [
          `https://api.maptiler.com/tiles/satellite-v2/{z}/{x}/{y}.jpg?key=${settings.maptilerKey}`,
        ];
      }
      break;
    case 'google':
      if (settings.googleMapsKey) {
        return [`https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}`];
      }
      break;
    case 'custom':
      if (settings.customSatelliteUrl) {
        return [settings.customSatelliteUrl];
      }
      break;
  }
  return [
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  ];
}

export const SatelliteAlignPane: React.FC = () => {
  const {
    project,
    currentFrame,
    trimStartFrame,
    trimEndFrame,
    pendingLandmark,
    setPendingLandmark,
    updateLandmark,
    setLandmarks,
    removeLandmark,
    clearLandmarks,
    setCameraTrack,
    updateManualNudge,
    resetManualNudge,
    setTrackSmoothing,
    setFocalLengthMmEq,
    setTrackProgress,
    pushUndoSnapshot,
  } = useProjectStore();

  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);

  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [mapHeight, setMapHeight] = useState(210);
  const [pickMode, setPickMode] = useState(false);

  const handleStartMapResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = mapHeight;
    const onMove = (ev: PointerEvent) => {
      const dy = ev.clientY - startY;
      setMapHeight(Math.max(130, Math.min(540, startH + dy)));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };
  const [solving, setSolving] = useState(false);
  const [autoMatching, setAutoMatching] = useState(false);
  const [calibrating, setCalibrating] = useState(false);
  const [calProgress, setCalProgress] = useState(0);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [solveError, setSolveError] = useState<string | null>(null);

  // Clear local inspector banners when New Project resets the workspace
  useEffect(() => {
    if (!project.sourceVideo && project.lots.length === 0) {
      setStatusMsg(null);
      setSolveError(null);
      setPickMode(false);
      setCalibrating(false);
      setCalProgress(0);
    }
  }, [project.sourceVideo, project.lots.length]);

  const track = project.cameraTrack;
  const nudge = track?.manualNudge ?? { offsetEnu: [0, 0, 0], rotationDeg: [0, 0, 0], scale: 1 };

  // Mount MapLibre satellite view
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container) return;

    const center: [number, number] = project.originWgs84
      ? [project.originWgs84.lon, project.originWgs84.lat]
      : [-111.423, 45.243];

    const map = new maplibregl.Map({
      container,
      style: {
        version: 8,
        sources: {
          satellite: {
            type: 'raster',
            tiles: buildSatelliteTileUrl(project.mapSettings),
            tileSize: 256,
            maxzoom: 19,
          },
        },
        layers: [{ id: 'satellite-layer', type: 'raster', source: 'satellite' }],
      },
      center,
      zoom: project.originWgs84 ? 15.5 : 12,
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'top-right');
    mapRef.current = map;

    const ro = new ResizeObserver(() => {
      map.resize();
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
    };
  }, [
    project.mapSettings.satelliteProvider,
    project.mapSettings.mapboxToken,
    project.mapSettings.maptilerKey,
    project.mapSettings.customSatelliteUrl,
  ]);

  // Draw KML lot polygons on the satellite map and fit bounds
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const renderLots = () => {
      const features = project.lots
        .filter((l) => l.verticesWgs84.length >= 3)
        .map((lot) => ({
          type: 'Feature' as const,
          properties: {
            id: lot.id,
            name: lot.name,
            color: lot.style.fillColor,
            visible: lot.visible,
          },
          geometry: {
            type: 'Polygon' as const,
            coordinates: [[...lot.verticesWgs84, lot.verticesWgs84[0]]],
          },
        }));

      const geojson = { type: 'FeatureCollection' as const, features };
      const existing = map.getSource('kml-lots') as maplibregl.GeoJSONSource | undefined;
      if (existing) {
        existing.setData(geojson);
      } else {
        map.addSource('kml-lots', { type: 'geojson', data: geojson });
        map.addLayer({
          id: 'kml-lots-fill',
          type: 'fill',
          source: 'kml-lots',
          paint: {
            'fill-color': ['get', 'color'],
            'fill-opacity': 0.38,
          },
        });
        map.addLayer({
          id: 'kml-lots-outline',
          type: 'line',
          source: 'kml-lots',
          paint: {
            'line-color': '#ffffff',
            'line-width': 2,
          },
        });
      }

      if (features.length > 0) {
        const bounds = new maplibregl.LngLatBounds();
        for (const lot of project.lots) {
          for (const [lon, lat] of lot.verticesWgs84) {
            bounds.extend([lon, lat]);
          }
        }
        map.fitBounds(bounds, { padding: 40, maxZoom: 17, duration: 500 });
      }
    };

    if (map.isStyleLoaded()) {
      renderLots();
    } else {
      map.once('load', renderLots);
    }
  }, [project.lots]);

  // Handle satellite click in Pick Landmark Mode
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const onClick = (e: maplibregl.MapMouseEvent) => {
      if (!pickMode) return;
      setPendingLandmark({ lat: e.lngLat.lat, lon: e.lngLat.lng });
    };

    map.getCanvas().style.cursor = pickMode ? 'crosshair' : '';
    map.on('click', onClick);
    return () => {
      map.off('click', onClick);
      map.getCanvas().style.cursor = '';
    };
  }, [pickMode, setPendingLandmark]);

  // Render DRAGGABLE landmark pins on satellite map
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    markersRef.current.forEach((m) => m.remove());
    markersRef.current = [];

    const lms = track?.landmarks ?? [];
    lms.forEach((lm, idx) => {
      const el = document.createElement('div');
      el.className =
        'w-6 h-6 rounded-full bg-amber-400 border-2 border-white text-[10px] font-bold text-black flex items-center justify-center shadow-md cursor-grab active:cursor-grabbing';
      el.textContent = String(idx + 1);
      el.title = `Drag Pin #${idx + 1} on satellite map to reposition`;

      const marker = new maplibregl.Marker({ element: el, draggable: true })
        .setLngLat([lm.lon, lm.lat])
        .addTo(map);

      marker.on('dragstart', () => {
        pushUndoSnapshot();
      });

      marker.on('dragend', async () => {
        const ll = marker.getLngLat();
        updateLandmark(lm.id, { lat: ll.lat, lon: ll.lng });
        try {
          const { altMeters } = await sampleDemAltitude(
            ll.lat,
            ll.lng,
            project.mapSettings.demProvider,
            project.mapSettings.mapboxToken
          );
          updateLandmark(lm.id, { altMeters });
        } catch {
          // Keep existing elevation if offline
        }
        setStatusMsg('Pin moved — click Solve in Advanced to apply (or Ctrl+Z to undo).');
      });

      markersRef.current.push(marker);
    });

    if (pendingLandmark) {
      const el = document.createElement('div');
      el.className =
        'w-5 h-5 rounded-full bg-red-500 border-2 border-white animate-pulse shadow';
      const marker = new maplibregl.Marker({ element: el })
        .setLngLat([pendingLandmark.lon, pendingLandmark.lat])
        .addTo(map);
      markersRef.current.push(marker);
    }
  }, [track?.landmarks, pendingLandmark, updateLandmark, project.mapSettings, pushUndoSnapshot]);

  const handleMultiFrameCalibrate = async () => {
    if (!project.sourceVideo) return;
    setCalibrating(true);
    setCalProgress(0.03);
    setSolveError(null);
    setStatusMsg('Starting adaptive multi-angle DJI + 3D satellite calibration...');
    setTrackProgress({
      active: true,
      progress: 0.03,
      message: 'Starting adaptive multi-angle DJI + 3D satellite calibration...',
    });
    try {
      const primaryLot = project.lots.find((l) => l.visible) ?? project.lots[0];
      const cal = await autoCalibrateTrackWithProgress(
        {
          videoPath: project.sourceVideo.path,
          originWgs84: project.originWgs84,
          lotVerticesWgs84: primaryLot?.verticesWgs84 ?? [],
          startFrame: trimStartFrame,
          endFrame: trimEndFrame,
          numSampleFrames: 16,
          satelliteProvider: project.mapSettings.satelliteProvider,
          demProvider: project.mapSettings.demProvider,
          mapboxToken: project.mapSettings.mapboxToken,
        },
        (pct, msg) => {
          setCalProgress(pct);
          setStatusMsg(msg);
          setTrackProgress({ active: true, progress: pct, message: msg });
        }
      );
      if (cal.available && cal.intrinsics && cal.frames && cal.frames.length > 0) {
        pushUndoSnapshot();
        setCameraTrack(
          {
            status: 'geo_aligned',
            intrinsics: cal.intrinsics,
            frames: cal.frames,
            landmarks: cal.landmarks ?? [],
            manualNudge: { offsetEnu: [0, 0, 0], rotationDeg: [0, 0, 0], scale: 1.0 },
            smoothingStrength: track?.smoothingStrength ?? 0.75,
            reprojectionErrorPx: cal.reprojectionErrorPx ?? null,
          },
          null,
          cal.originWgs84
        );
        const off = cal.posOffsetEnu;
        const ypr = cal.yprOffsetDeg;
        const mmEq = ((cal.intrinsics.fx / Math.max(1, cal.intrinsics.width)) * 36.0).toFixed(1);
        const confPct = cal.confidence != null ? `${Math.round(cal.confidence * 100)}% conf · ` : '';
        const summary =
          cal.applied && off && ypr
            ? `Calibrated across ${cal.sampledFrames?.length ?? 6} angles (${cal.visualMatchCount ?? 0} landmarks · ${confPct}alt ${off[2] >= 0 ? '+' : ''}${off[2]}m, yaw ${ypr[0] >= 0 ? '+' : ''}${ypr[0]}°, ${mmEq}mm).`
            : 'Snapped to 3-axis gimbal DJI telemetry (low seasonal terrain contrast — drag lot directly to nudge).';
        setStatusMsg(summary);
        setTrackProgress({ active: false, progress: 1, message: summary });
      } else {
        setSolveError(cal.reason || 'No DJI telemetry available in this clip.');
        setStatusMsg(null);
        setTrackProgress({ active: false, progress: 0, message: '' });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setSolveError(msg);
      setStatusMsg(null);
      setTrackProgress({ active: false, progress: 0, message: 'Calibration failed', error: msg });
    } finally {
      setCalibrating(false);
      setCalProgress(0);
    }
  };

  const handleSnapRawTelemetry = async () => {
    if (!project.sourceVideo) return;
    setCalibrating(true);
    setSolveError(null);
    try {
      const res = await fetchTelemetryPreview(project.sourceVideo.path, project.originWgs84);
      if (res.available && res.intrinsics && res.frames && res.frames.length > 0) {
        pushUndoSnapshot();
        setCameraTrack(
          {
            status: 'geo_aligned',
            intrinsics: res.intrinsics,
            frames: res.frames,
            landmarks: [],
            manualNudge: { offsetEnu: [0, 0, 0], rotationDeg: [0, 0, 0], scale: 1.0 },
            smoothingStrength: 0.75,
          },
          null,
          res.originWgs84
        );
        setStatusMsg('Reset cleanly to raw 3-axis gimbal DJI telemetry at 75% smoothing.');
      }
    } catch (err) {
      setSolveError(err instanceof Error ? err.message : String(err));
    } finally {
      setCalibrating(false);
    }
  };

  const handleDeepVisualSfm = async () => {
    if (!project.sourceVideo) return;
    setTrackProgress({ active: true, progress: 0.02, message: 'Starting deep visual 3D SfM track...' });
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
          setTrackProgress({ active: false, progress: 0, message: st.message, error: st.error });
          return;
        }
        if (st.status === 'completed' && st.result) {
          pushUndoSnapshot();
          setCameraTrack(
            {
              status: st.result.status,
              intrinsics: st.result.intrinsics,
              sfmFrames: st.result.sfmFrames,
              frames: st.result.frames,
              landmarks: [],
              manualNudge: { offsetEnu: [0, 0, 0], rotationDeg: [0, 0, 0], scale: 1.0 },
              smoothingStrength: 0.75,
              reprojectionErrorPx: st.result.reprojectionErrorPx,
              telemetryScaleMeters: st.result.telemetryScaleMeters,
            },
            jobId,
            st.result.originWgs84
          );
          setTrackProgress({ active: false, progress: 1, message: st.message });
        }
      };
      setTimeout(poll, 500);
    } catch (err) {
      setTrackProgress({
        active: false,
        progress: 0,
        message: 'Visual SfM failed',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleAutoMatchSingleFrame = async () => {
    if (!track || !project.sourceVideo || !project.originWgs84) return;
    const pose =
      track.frames.find((f) => f.frameIndex === currentFrame) ??
      track.frames[Math.min(track.frames.length - 1, Math.max(0, currentFrame))];
    if (!pose || !pose.rMat || !pose.tVec) return;

    setAutoMatching(true);
    setSolveError(null);
    try {
      const primaryLot = project.lots.find((l) => l.visible) ?? project.lots[0];
      const res = await autoMatchLandmarks({
        videoPath: project.sourceVideo.path,
        frameIndex: currentFrame,
        originWgs84: project.originWgs84,
        intrinsics: track.intrinsics,
        framePose: pose,
        lotVerticesWgs84: primaryLot?.verticesWgs84 ?? [],
        satelliteProvider: project.mapSettings.satelliteProvider,
        demProvider: project.mapSettings.demProvider,
        mapboxToken: project.mapSettings.mapboxToken,
      });
      if (res.landmarks.length > 0) {
        setLandmarks(res.landmarks);
        setStatusMsg(`Placed ${res.landmarks.length} pins on F${currentFrame}.`);
      }
    } catch (err) {
      setSolveError(err instanceof Error ? err.message : String(err));
    } finally {
      setAutoMatching(false);
    }
  };

  const handleSolveAlignment = async () => {
    const st = useProjectStore.getState();
    const curTrack = st.project.cameraTrack;
    const curOrigin = st.project.originWgs84;
    if (!curTrack || !curOrigin || curTrack.landmarks.length < 3) return;
    setSolving(true);
    setSolveError(null);
    try {
      const res = await solveLandmarkAlignment({
        jobId: st.activeTrackJobId ?? undefined,
        originWgs84: curOrigin,
        intrinsics: curTrack.intrinsics,
        sfmFrames:
          curTrack.sfmFrames && curTrack.sfmFrames.length ? curTrack.sfmFrames : curTrack.frames,
        landmarks: curTrack.landmarks,
        demProvider: st.project.mapSettings.demProvider,
        mapboxToken: st.project.mapSettings.mapboxToken,
      });
      pushUndoSnapshot();
      setCameraTrack({
        ...curTrack,
        status: 'geo_aligned',
        reprojectionErrorPx: res.reprojectionErrorPx,
        frames: res.frames,
      });
      setStatusMsg(`Pin alignment applied (${res.reprojectionErrorPx.toFixed(2)}px). Ctrl+Z to undo.`);
    } catch (err) {
      setSolveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSolving(false);
    }
  };

  const hasDji = Boolean(
    project.sourceVideo &&
      (project.sourceVideo.hasEmbeddedDjiTelemetry || project.sourceVideo.srtTelemetryPath)
  );

  return (
    <div className="flex flex-col h-full text-xs">
      {/* Satellite Map Reference */}
      <div className="p-2.5 border-b border-border flex items-center justify-between bg-[#14171d]">
        <span className="font-semibold text-slate-200 flex items-center gap-1.5">
          <MapPin className="w-3.5 h-3.5 text-red-400" />
          Satellite Reference
        </span>
        {advancedOpen && (
          <button
            disabled={!track}
            onClick={() => setPickMode((v) => !v)}
            className={`flex items-center gap-1 px-2 py-0.5 rounded font-medium transition ${
              pickMode
                ? 'bg-amber-500 text-black'
                : 'bg-surface border border-border text-slate-200 hover:bg-slate-700 disabled:opacity-40'
            }`}
          >
            <Crosshair className="w-3 h-3" />
            {pickMode ? 'Picking On' : 'Add Pin'}
          </button>
        )}
      </div>

      <div
        ref={mapContainerRef}
        style={{ height: mapHeight }}
        className="w-full shrink-0 bg-slate-900"
      />

      {/* Draggable Horizontal Splitter Handle for Resizing Satellite Map Height */}
      <div
        onPointerDown={handleStartMapResize}
        title="Drag up/down to resize Satellite Map"
        className="h-1.5 shrink-0 bg-[#14171d] hover:bg-red-500/70 active:bg-red-500 border-y border-border cursor-row-resize transition-colors flex items-center justify-center group"
      >
        <div className="h-0.5 w-10 rounded-full bg-slate-600 group-hover:bg-white/80" />
      </div>

      {/* Clean Main Controls */}
      <div className="flex-1 overflow-y-auto p-3 space-y-4">
        {/* Primary 1-Click Auto Calibration */}
        <div className="space-y-2">
          {hasDji && (
            <button
              disabled={calibrating}
              onClick={handleMultiFrameCalibrate}
              className="w-full flex items-center justify-center gap-1.5 py-2 rounded bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-700 font-semibold text-white transition"
              title="Adaptively scans diverse drone angles (6 -> 16 frames) and solves 3D position, altitude, gimbal, and focal length against satellite terrain"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {calibrating
                ? `Calibrating ${Math.round(calProgress * 100)}%...`
                : 'Auto-Calibrate (Multi-Angle DJI + Sat)'}
            </button>
          )}

          {statusMsg && (
            <div className="p-2 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-200 text-[11px] leading-snug">
              {statusMsg}
            </div>
          )}

          {solveError && (
            <div className="p-2 rounded bg-red-500/15 border border-red-500/40 text-red-300 text-[11px]">
              {solveError}
            </div>
          )}

          {/* Track Stabilization / Smoothing Slider (75% Default) */}
          {track && (
            <div className="p-2.5 rounded bg-surface border border-border space-y-1.5">
              <div className="flex justify-between text-[11px]">
                <span className="text-slate-200 font-medium">Track Smoothing</span>
                <span className="font-mono text-emerald-300">
                  {Math.round((track.smoothingStrength ?? 0.75) * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                value={track.smoothingStrength ?? 0.75}
                onChange={(e) => setTrackSmoothing(parseFloat(e.target.value))}
                className="w-full h-1.5"
              />
              <div className="flex justify-between text-[10px] text-slate-500">
                <span>Raw (0%)</span>
                <span>75% Default</span>
                <span>Max (100%)</span>
              </div>
            </div>
          )}

          {/* Lens Focal Length (35mm eq) Calibration Slider & Quick Drone Presets */}
          {track && (
            <div className="p-2.5 rounded bg-surface border border-border space-y-1.5">
              <div className="flex justify-between text-[11px]">
                <span className="text-slate-200 font-medium">Lens Focal Length (35mm eq)</span>
                <span className="font-mono text-sky-300">
                  {((track.intrinsics.fx / Math.max(1, track.intrinsics.width)) * 36.0).toFixed(1)}{' '}
                  mm
                </span>
              </div>
              <input
                type="range"
                min={18}
                max={90}
                step={0.5}
                value={(track.intrinsics.fx / Math.max(1, track.intrinsics.width)) * 36.0}
                onChange={(e) => setFocalLengthMmEq(parseFloat(e.target.value))}
                className="w-full h-1.5"
              />
              <div className="grid grid-cols-4 gap-1 pt-0.5">
                {[
                  { label: '24mm', mm: 24 },
                  { label: '28mm', mm: 28 },
                  { label: '35mm', mm: 35 },
                  { label: '70mm', mm: 70 },
                ].map((preset) => (
                  <button
                    key={preset.mm}
                    onClick={() => {
                      pushUndoSnapshot();
                      setFocalLengthMmEq(preset.mm);
                    }}
                    className="py-0.5 rounded bg-[#14171d] border border-border hover:bg-slate-700 text-[10px] text-slate-300 font-mono"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Manual Fine-Tune & Canopy Offset */}
        <div className="pt-3 border-t border-border space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
              Lot Position & Fine-Tune
            </span>
            <button
              onClick={resetManualNudge}
              className="flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
            >
              <RotateCcw className="w-3 h-3" /> Reset
            </button>
          </div>

          <p className="text-[11px] text-slate-400 leading-snug">
            <b>Drag directly on the lot</b> in the video to move it (<b>Shift+Drag</b> scales,{' '}
            <b>Alt+Drag</b> rotates, <b>Ctrl+Z</b> undoes).
          </p>

          {[
            { label: 'Canopy / Height (Z)', idx: 2, min: -80, max: 80, step: 0.5, unit: 'm' },
            { label: 'East Offset (X)', idx: 0, min: -100, max: 100, step: 0.5, unit: 'm' },
            { label: 'North Offset (Y)', idx: 1, min: -100, max: 100, step: 0.5, unit: 'm' },
          ].map((ctrl) => (
            <div key={ctrl.label} className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-slate-300">{ctrl.label}</span>
                <span className="font-mono text-slate-400">
                  {nudge.offsetEnu[ctrl.idx].toFixed(1)} {ctrl.unit}
                </span>
              </div>
              <input
                type="range"
                min={ctrl.min}
                max={ctrl.max}
                step={ctrl.step}
                value={nudge.offsetEnu[ctrl.idx]}
                onChange={(e) => {
                  const next = [...nudge.offsetEnu] as [number, number, number];
                  next[ctrl.idx] = parseFloat(e.target.value);
                  updateManualNudge({ offsetEnu: next });
                }}
                className="w-full h-1.5"
              />
            </div>
          ))}

          {[
            { label: 'Yaw Rotate', idx: 2, min: -25, max: 25, step: 0.2 },
            { label: 'Pitch Tilt', idx: 0, min: -15, max: 15, step: 0.2 },
            { label: 'Roll Tilt', idx: 1, min: -15, max: 15, step: 0.2 },
          ].map((rot) => (
            <div key={rot.label} className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-slate-300">{rot.label}</span>
                <span className="font-mono text-slate-400">
                  {nudge.rotationDeg[rot.idx].toFixed(1)}°
                </span>
              </div>
              <input
                type="range"
                min={rot.min}
                max={rot.max}
                step={rot.step}
                value={nudge.rotationDeg[rot.idx]}
                onChange={(e) => {
                  const next = [...nudge.rotationDeg] as [number, number, number];
                  next[rot.idx] = parseFloat(e.target.value);
                  updateManualNudge({ rotationDeg: next });
                }}
                className="w-full h-1.5"
              />
            </div>
          ))}

          <div className="space-y-1">
            <div className="flex justify-between text-[11px]">
              <span className="text-slate-300">Global Scale</span>
              <span className="font-mono text-slate-400">{(nudge.scale * 100).toFixed(0)}%</span>
            </div>
            <input
              type="range"
              min={0.5}
              max={1.5}
              step={0.01}
              value={nudge.scale}
              onChange={(e) => updateManualNudge({ scale: parseFloat(e.target.value) })}
              className="w-full h-1.5"
            />
          </div>
        </div>

        {/* Collapsible Advanced Section: Manual Pins & Deep Visual SfM */}
        <div className="pt-3 border-t border-border">
          <button
            onClick={() => setAdvancedOpen((v) => !v)}
            className="w-full flex items-center justify-between text-[11px] uppercase tracking-wider text-slate-400 hover:text-slate-200 font-semibold py-1"
          >
            <span>Advanced: Manual Pins & Deep SfM</span>
            {advancedOpen ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
          </button>

          {advancedOpen && (
            <div className="mt-2.5 space-y-2.5">
              <div className="grid grid-cols-2 gap-1.5">
                {hasDji && (
                  <button
                    disabled={calibrating}
                    onClick={handleSnapRawTelemetry}
                    className="flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-surface border border-border hover:bg-slate-700 text-slate-200 text-[11px]"
                  >
                    <Compass className="w-3 h-3 text-emerald-400" />
                    Reset DJI Raw
                  </button>
                )}
                <button
                  disabled={!project.sourceVideo}
                  onClick={handleDeepVisualSfm}
                  className="flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-surface border border-border hover:bg-slate-700 text-slate-200 text-[11px]"
                >
                  <Sparkles className="w-3 h-3 text-indigo-400" />
                  Deep 3D SfM
                </button>
              </div>

              <button
                disabled={!track || !project.sourceVideo || !project.originWgs84 || autoMatching}
                onClick={handleAutoMatchSingleFrame}
                className="w-full py-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-200 text-[11px]"
              >
                {autoMatching ? 'Matching Current Frame...' : 'Drop Pins on Current Frame'}
              </button>

              <div className="flex items-center justify-between">
                <span className="text-[10px] text-slate-400">
                  Pins ({track?.landmarks.length ?? 0} / 3+ min)
                </span>
                {(track?.landmarks.length ?? 0) > 0 && (
                  <button
                    onClick={clearLandmarks}
                    className="text-[10px] text-slate-400 hover:text-red-400"
                  >
                    Clear All
                  </button>
                )}
              </div>

              {(track?.landmarks ?? []).map((lm, i) => (
                <div
                  key={lm.id}
                  className="flex items-center justify-between px-2 py-1 rounded bg-surface border border-border"
                >
                  <div>
                    <span className="font-semibold text-amber-300 mr-1.5">#{i + 1}</span>
                    <span className="text-slate-300 font-mono text-[10px]">
                      F{lm.frameIndex} ({Math.round(lm.pixelX)}, {Math.round(lm.pixelY)})
                    </span>
                  </div>
                  <button
                    onClick={() => removeLandmark(lm.id)}
                    className="text-slate-500 hover:text-red-400"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}

              <button
                disabled={!track || track.landmarks.length < 3 || solving}
                onClick={handleSolveAlignment}
                className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded bg-red-600 hover:bg-red-500 disabled:bg-slate-700 disabled:text-slate-400 font-semibold text-white text-[11px]"
              >
                <Wand2 className="w-3.5 h-3.5" />
                {solving ? 'Solving...' : 'Solve Alignment from Pins'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
