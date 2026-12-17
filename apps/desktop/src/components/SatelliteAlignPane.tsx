import React, { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import { Compass, Crosshair, MapPin, RotateCcw, Sparkles, Trash2, Wand2 } from 'lucide-react';
import type { MapProviderSettings } from '@shared/schema/project.schema';
import { useProjectStore } from '../store/projectStore';
import {
  autoMatchLandmarks,
  fetchTelemetryPreview,
  sampleDemAltitude,
  solveLandmarkAlignment,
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
    activeTrackJobId,
    currentFrame,
    pendingLandmark,
    pinAutoSolveNonce,
    setPendingLandmark,
    updateLandmark,
    setLandmarks,
    removeLandmark,
    clearLandmarks,
    setCameraTrack,
    updateManualNudge,
    resetManualNudge,
    setTrackSmoothing,
    requestPinAutoSolve,
  } = useProjectStore();

  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);

  const [pickMode, setPickMode] = useState(false);
  const [solving, setSolving] = useState(false);
  const [autoMatching, setAutoMatching] = useState(false);
  const [snappingTelem, setSnappingTelem] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [solveError, setSolveError] = useState<string | null>(null);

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

    return () => {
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
        if ((useProjectStore.getState().project.cameraTrack?.landmarks.length ?? 0) >= 3) {
          requestPinAutoSolve();
        }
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
  }, [track?.landmarks, pendingLandmark, updateLandmark, project.mapSettings]);

  const handleSnapToTelemetry = async () => {
    if (!project.sourceVideo) return;
    setSnappingTelem(true);
    setSolveError(null);
    try {
      const res = await fetchTelemetryPreview(project.sourceVideo.path, project.originWgs84);
      if (res.available && res.intrinsics && res.frames && res.frames.length > 0) {
        setCameraTrack(
          {
            status: 'geo_aligned',
            intrinsics: res.intrinsics,
            frames: res.frames,
            landmarks: [],
            manualNudge: { offsetEnu: [0, 0, 0], rotationDeg: [0, 0, 0], scale: 1.0 },
          },
          null,
          res.originWgs84
        );
        setStatusMsg('Snapped cleanly to DJI GPS + Gimbal 3D telemetry (zero drift)!');
      } else {
        setSolveError(res.reason || 'No DJI telemetry available in this clip.');
      }
    } catch (err) {
      setSolveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSnappingTelem(false);
    }
  };

  const handleAutoMatch = async () => {
    if (!track || !project.sourceVideo || !project.originWgs84) return;
    const pose =
      track.frames.find((f) => f.frameIndex === currentFrame) ??
      track.frames[Math.min(track.frames.length - 1, Math.max(0, currentFrame))];
    if (!pose || !pose.rMat || !pose.tVec) return;

    setAutoMatching(true);
    setSolveError(null);
    setStatusMsg('Rendering 3D satellite view & matching visual landmarks...');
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
        const visualCount = res.landmarks.filter((l) => l.source === 'visual_match').length;
        setLandmarks(res.landmarks);
        setStatusMsg(
          visualCount >= 3
            ? `Auto-matched ${visualCount} visual satellite landmarks! Drag any pin to tweak, then click Solve.`
            : `Placed ${res.landmarks.length} draggable seed pins from current 3D pose. Drag pins onto exact road/lot corners, then click Solve.`
        );
      } else {
        setStatusMsg('No visible landmarks found on this frame — scrub to a frame showing the lot.');
      }
    } catch (err) {
      setSolveError(err instanceof Error ? err.message : String(err));
      setStatusMsg(null);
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
      setCameraTrack({
        ...curTrack,
        status: 'geo_aligned',
        reprojectionErrorPx: res.reprojectionErrorPx,
        frames: res.frames,
      });
      setStatusMsg(`3D Alignment updated (${res.reprojectionErrorPx.toFixed(2)}px RMSE).`);
    } catch (err) {
      setSolveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSolving(false);
    }
  };

  // Automatically re-solve alignment whenever a landmark pin finishes being dragged!
  useEffect(() => {
    if (pinAutoSolveNonce === 0) return;
    handleSolveAlignment();
  }, [pinAutoSolveNonce]);

  return (
    <div className="flex flex-col h-full text-xs">
      {/* Satellite Map Reference & Landmark Picker */}
      <div className="p-2.5 border-b border-border flex items-center justify-between bg-[#14171d]">
        <span className="font-semibold text-slate-200 flex items-center gap-1.5">
          <MapPin className="w-3.5 h-3.5 text-red-400" />
          Satellite & Alignment
        </span>
        <button
          disabled={!track}
          onClick={() => setPickMode((v) => !v)}
          className={`flex items-center gap-1 px-2.5 py-1 rounded font-medium transition ${
            pickMode
              ? 'bg-amber-500 text-black'
              : 'bg-surface border border-border text-slate-200 hover:bg-slate-700 disabled:opacity-40'
          }`}
        >
          <Crosshair className="w-3.5 h-3.5" />
          {pickMode ? 'Picking On' : 'Add Pin'}
        </button>
      </div>

      <div ref={mapContainerRef} className="w-full h-52 bg-slate-900 border-b border-border" />

      {/* Scrollable Alignment & 3D Nudge Controls */}
      <div className="flex-1 overflow-y-auto p-3 space-y-4">
        {/* Instant DJI Telemetry Snap + Auto-Match */}
        <div className="space-y-2">
          {project.sourceVideo &&
            (project.sourceVideo.hasEmbeddedDjiTelemetry ||
              project.sourceVideo.srtTelemetryPath) && (
            <button
              disabled={snappingTelem}
              onClick={handleSnapToTelemetry}
              className="w-full flex items-center justify-center gap-1.5 py-2 rounded bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-700 font-semibold text-white transition"
              title="Recompute clean 3D camera poses directly from DJI GPS + 3-axis gimbal stabilized yaw/pitch/roll"
            >
              <Compass className="w-3.5 h-3.5" />
              {snappingTelem ? 'Snapping to DJI Telemetry...' : 'Snap Track to DJI Telemetry (0.2s)'}
            </button>
          )}

          {/* Live Real-Time Camera Track Stabilization / Smoothing Slider */}
          {track && (
            <div className="p-2.5 rounded bg-surface border border-border space-y-1.5">
              <div className="flex justify-between text-[11px]">
                <span className="text-slate-200 font-medium">Track Stabilization / Smoothing</span>
                <span className="font-mono text-emerald-300">
                  {Math.round((track.smoothingStrength ?? 0.35) * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                value={track.smoothingStrength ?? 0.35}
                onChange={(e) => setTrackSmoothing(parseFloat(e.target.value))}
                className="w-full h-1.5"
              />
              <div className="flex justify-between text-[10px] text-slate-500">
                <span>Raw (0%)</span>
                <span>Balanced</span>
                <span>Ultra-Smooth (100%)</span>
              </div>
            </div>
          )}

          <button
            disabled={!track || !project.sourceVideo || !project.originWgs84 || autoMatching}
            onClick={handleAutoMatch}
            className="w-full flex items-center justify-center gap-1.5 py-2 rounded bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-700 disabled:text-slate-400 font-semibold text-white transition"
            title="Renders a 3D perspective satellite view from the drone camera and matches features against the video frame"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {autoMatching ? 'Matching 3D Satellite ↔ Video...' : 'Auto-Match Landmarks (3D Sat ↔ Video)'}
          </button>

          {statusMsg && (
            <div className="p-2 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-200 text-[11px] leading-snug">
              {statusMsg}
            </div>
          )}

          <div className="flex items-center justify-between pt-1">
            <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
              Draggable Pins ({track?.landmarks.length ?? 0} / 3+ min)
            </span>
            {(track?.landmarks.length ?? 0) > 0 && (
              <button
                onClick={clearLandmarks}
                className="text-[11px] text-slate-400 hover:text-red-400"
              >
                Clear All
              </button>
            )}
          </div>

          <p className="text-[11px] text-slate-400 leading-snug">
            Drag any numbered pin on the <b>Satellite Map</b> or <b>Drone Video</b> to adjust its
            exact position, or click <b>Add Pin</b> for manual pairs.
          </p>

          {(track?.landmarks ?? []).map((lm, i) => (
            <div
              key={lm.id}
              className="flex items-center justify-between px-2 py-1.5 rounded bg-surface border border-border"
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

          {solveError && (
            <div className="p-2 rounded bg-red-500/15 border border-red-500/40 text-red-300 text-[11px]">
              {solveError}
            </div>
          )}

          <button
            disabled={!track || track.landmarks.length < 3 || solving}
            onClick={handleSolveAlignment}
            className="w-full flex items-center justify-center gap-1.5 py-2 rounded bg-red-600 hover:bg-red-500 disabled:bg-slate-700 disabled:text-slate-400 font-semibold text-white transition"
          >
            <Wand2 className="w-3.5 h-3.5" />
            {solving ? 'Solving 3D Alignment...' : 'Solve 3D Alignment from Pins'}
          </button>
        </div>

        {/* Live 3D Fine-Tune & Canopy Height Offset */}
        <div className="pt-3 border-t border-border space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
              Live 3D Fine-Tune & Canopy Offset
            </span>
            <button
              onClick={resetManualNudge}
              className="flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
            >
              <RotateCcw className="w-3 h-3" /> Reset
            </button>
          </div>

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
            { label: 'Yaw Fine-Rotate', idx: 2, min: -25, max: 25, step: 0.2 },
            { label: 'Pitch Fine-Tilt', idx: 0, min: -15, max: 15, step: 0.2 },
            { label: 'Roll Fine-Tilt', idx: 1, min: -15, max: 15, step: 0.2 },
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
      </div>
    </div>
  );
};
