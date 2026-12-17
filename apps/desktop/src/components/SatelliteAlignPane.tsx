import React, { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import { Crosshair, MapPin, RotateCcw, Trash2, Wand2 } from 'lucide-react';
import type { MapProviderSettings } from '@shared/schema/project.schema';
import { useProjectStore } from '../store/projectStore';
import { solveLandmarkAlignment } from '../services/sidecarClient';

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
        return [
          `https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}`,
        ];
      }
      break;
    case 'custom':
      if (settings.customSatelliteUrl) {
        return [settings.customSatelliteUrl];
      }
      break;
  }
  // Free zero-config default: Esri World Imagery
  return [
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  ];
}

export const SatelliteAlignPane: React.FC = () => {
  const {
    project,
    activeTrackJobId,
    pendingLandmark,
    setPendingLandmark,
    removeLandmark,
    clearLandmarks,
    setCameraTrack,
    updateManualNudge,
    resetManualNudge,
  } = useProjectStore();

  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);

  const [pickMode, setPickMode] = useState(false);
  const [solving, setSolving] = useState(false);
  const [solveError, setSolveError] = useState<string | null>(null);

  const track = project.cameraTrack;
  const nudge = track?.manualNudge ?? { offsetEnu: [0, 0, 0], rotationDeg: [0, 0, 0], scale: 1 };

  // Mount MapLibre satellite view
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container) return;

    const center: [number, number] = project.originWgs84
      ? [project.originWgs84.lon, project.originWgs84.lat]
      : [-111.423, 45.243]; // Big Sky default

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
  }, [project.mapSettings.satelliteProvider, project.mapSettings.mapboxToken, project.mapSettings.maptilerKey, project.mapSettings.customSatelliteUrl]);

  // Draw KML lot polygons on the satellite map and fit bounds
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const renderLots = () => {
      const features = project.lots
        .filter((l) => l.verticesWgs84.length >= 3)
        .map((lot) => ({
          type: 'Feature' as const,
          properties: { id: lot.id, name: lot.name, color: lot.style.fillColor, visible: lot.visible },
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

  // Render landmark pins on satellite map
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    markersRef.current.forEach((m) => m.remove());
    markersRef.current = [];

    const lms = track?.landmarks ?? [];
    lms.forEach((lm, idx) => {
      const el = document.createElement('div');
      el.className =
        'w-5 h-5 rounded-full bg-amber-400 border-2 border-white text-[10px] font-bold text-black flex items-center justify-center shadow';
      el.textContent = String(idx + 1);
      const marker = new maplibregl.Marker({ element: el }).setLngLat([lm.lon, lm.lat]).addTo(map);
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
  }, [track?.landmarks, pendingLandmark]);

  const handleSolveAlignment = async () => {
    if (!track || !project.originWgs84 || track.landmarks.length < 3) return;
    setSolving(true);
    setSolveError(null);
    try {
      const res = await solveLandmarkAlignment({
        jobId: activeTrackJobId ?? undefined,
        originWgs84: project.originWgs84,
        intrinsics: track.intrinsics,
        sfmFrames: track.sfmFrames,
        landmarks: track.landmarks,
        demProvider: project.mapSettings.demProvider,
        mapboxToken: project.mapSettings.mapboxToken,
      });
      setCameraTrack({
        ...track,
        status: 'geo_aligned',
        reprojectionErrorPx: res.reprojectionErrorPx,
        frames: res.frames,
      });
    } catch (err) {
      setSolveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSolving(false);
    }
  };

  return (
    <div className="flex flex-col h-full text-xs">
      {/* Satellite Map Reference & Landmark Picker */}
      <div className="p-2.5 border-b border-border flex items-center justify-between bg-[#14171d]">
        <span className="font-semibold text-slate-200 flex items-center gap-1.5">
          <MapPin className="w-3.5 h-3.5 text-red-400" />
          Satellite Reference & Landmarks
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
          {pickMode ? 'Picking On' : 'Pick Landmarks'}
        </button>
      </div>

      <div ref={mapContainerRef} className="w-full h-56 bg-slate-900 border-b border-border" />

      {/* Scrollable Alignment & 3D Nudge Controls */}
      <div className="flex-1 overflow-y-auto p-3 space-y-4">
        {/* Landmark Pairs */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
              Landmark Pairs ({track?.landmarks.length ?? 0} / 3+ min)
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
            Enable <b>Pick Landmarks</b>, click a road bend or corner on the satellite map, then
            click the matching spot on the drone video. Add 3–4 points (across 2 frames if no DJI
            telemetry).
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
            {solving ? 'Solving 3D Alignment...' : 'Solve 3D Geo-Alignment'}
          </button>
        </div>

        {/* Live 3D Fine-Tune & Canopy Height Offset */}
        <div className="pt-3 border-t border-border space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
              3D Fine-Tune & Canopy Offset
            </span>
            <button
              onClick={resetManualNudge}
              className="flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
            >
              <RotateCcw className="w-3 h-3" /> Reset
            </button>
          </div>

          {[
            { label: 'Canopy / Height (Z)', idx: 2, min: -60, max: 60, step: 0.5, unit: 'm' },
            { label: 'East Offset (X)', idx: 0, min: -80, max: 80, step: 0.5, unit: 'm' },
            { label: 'North Offset (Y)', idx: 1, min: -80, max: 80, step: 0.5, unit: 'm' },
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

          <div className="space-y-1">
            <div className="flex justify-between text-[11px]">
              <span className="text-slate-300">Yaw Fine-Rotate</span>
              <span className="font-mono text-slate-400">{nudge.rotationDeg[2].toFixed(1)}°</span>
            </div>
            <input
              type="range"
              min={-25}
              max={25}
              step={0.2}
              value={nudge.rotationDeg[2]}
              onChange={(e) => {
                const next = [...nudge.rotationDeg] as [number, number, number];
                next[2] = parseFloat(e.target.value);
                updateManualNudge({ rotationDeg: next });
              }}
              className="w-full h-1.5"
            />
          </div>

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
