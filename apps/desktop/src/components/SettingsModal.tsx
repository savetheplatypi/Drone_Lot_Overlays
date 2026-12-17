import React from 'react';
import { Settings, X } from 'lucide-react';
import type { MapProviderSettings } from '@shared/schema/project.schema';
import { useProjectStore } from '../store/projectStore';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ open, onClose }) => {
  const { project, updateMapSettings } = useProjectStore();
  if (!open) return null;

  const s = project.mapSettings;

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-xl bg-[#161a22] border border-border shadow-2xl overflow-hidden text-xs">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-[#12151c]">
          <span className="text-sm font-semibold text-white flex items-center gap-2">
            <Settings className="w-4 h-4 text-slate-300" />
            Satellite & 3D Elevation Providers
          </span>
          <button onClick={onClose} className="text-slate-400 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3.5">
          <label className="block space-y-1">
            <span className="text-slate-300 font-medium">Satellite Imagery Basemap</span>
            <select
              value={s.satelliteProvider}
              onChange={(e) =>
                updateMapSettings({
                  satelliteProvider: e.target.value as MapProviderSettings['satelliteProvider'],
                })
              }
              className="w-full bg-surface border border-border rounded px-2.5 py-1.5 text-slate-100"
            >
              <option value="esri">Esri World Imagery (Free Default)</option>
              <option value="usgs_naip">USGS National Map Imagery (Free US)</option>
              <option value="mapbox">Mapbox Satellite (Requires Token)</option>
              <option value="maptiler">MapTiler Satellite (Requires Key)</option>
              <option value="custom">Custom XYZ Tile URL</option>
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-slate-300 font-medium">3D Terrain Elevation (DEM)</span>
            <select
              value={s.demProvider}
              onChange={(e) =>
                updateMapSettings({
                  demProvider: e.target.value as MapProviderSettings['demProvider'],
                })
              }
              className="w-full bg-surface border border-border rounded px-2.5 py-1.5 text-slate-100"
            >
              <option value="usgs_3dep_and_terrarium">
                USGS 3DEP (US) + AWS Terrarium (Free Global Default)
              </option>
              <option value="aws_terrarium">AWS Terrarium Terrain-RGB Only (Free Global)</option>
              <option value="mapbox_terrain">Mapbox Terrain-RGB (Requires Token)</option>
            </select>
          </label>

          {(s.satelliteProvider === 'mapbox' || s.demProvider === 'mapbox_terrain') && (
            <label className="block space-y-1">
              <span className="text-slate-300">Mapbox Access Token</span>
              <input
                type="password"
                placeholder="pk.eyJ..."
                value={s.mapboxToken ?? ''}
                onChange={(e) => updateMapSettings({ mapboxToken: e.target.value })}
                className="w-full bg-surface border border-border rounded px-2.5 py-1.5 text-slate-100"
              />
            </label>
          )}

          {s.satelliteProvider === 'maptiler' && (
            <label className="block space-y-1">
              <span className="text-slate-300">MapTiler API Key</span>
              <input
                type="password"
                placeholder="Your MapTiler key"
                value={s.maptilerKey ?? ''}
                onChange={(e) => updateMapSettings({ maptilerKey: e.target.value })}
                className="w-full bg-surface border border-border rounded px-2.5 py-1.5 text-slate-100"
              />
            </label>
          )}

          {s.satelliteProvider === 'custom' && (
            <label className="block space-y-1">
              <span className="text-slate-300">Custom XYZ Tile URL Template</span>
              <input
                type="text"
                placeholder="https://tiles.example.com/{z}/{x}/{y}.jpg"
                value={s.customSatelliteUrl ?? ''}
                onChange={(e) => updateMapSettings({ customSatelliteUrl: e.target.value })}
                className="w-full bg-surface border border-border rounded px-2.5 py-1.5 text-slate-100 font-mono"
              />
            </label>
          )}

          <div className="pt-2 border-t border-border flex justify-end">
            <button
              onClick={onClose}
              className="px-4 py-1.5 rounded bg-red-600 hover:bg-red-500 text-white font-semibold"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
