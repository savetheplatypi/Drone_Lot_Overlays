import React, { useEffect, useState } from 'react';
import { FolderOpen, HardDrive, Loader2, Settings, Trash2, X } from 'lucide-react';
import type { MapProviderSettings } from '@shared/schema/project.schema';
import { useProjectStore } from '../store/projectStore';
import {
  clearEngineCache,
  fetchCacheInfo,
  type CacheInfoResponse,
} from '../services/sidecarClient';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ open, onClose }) => {
  const { project, updateMapSettings } = useProjectStore();
  const [cacheInfo, setCacheInfo] = useState<CacheInfoResponse | null>(null);
  const [loadingCache, setLoadingCache] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);
  const [cacheNotice, setCacheNotice] = useState<string | null>(null);

  const isMac =
    window.lotDesktop?.platform === 'darwin' ||
    (typeof navigator !== 'undefined' && /mac/i.test(navigator.platform));
  const openFolderLabel = isMac ? 'Open in Finder' : 'Open in Explorer';

  const refreshCacheInfo = async () => {
    setLoadingCache(true);
    try {
      const info = await fetchCacheInfo();
      setCacheInfo(info);
    } catch {
      setCacheInfo(null);
    } finally {
      setLoadingCache(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setCacheNotice(null);
    void refreshCacheInfo();
  }, [open]);

  if (!open) return null;

  const s = project.mapSettings;

  const handleClearCache = async () => {
    if (
      !window.confirm(
        'Clear all cached 60fps video proxies, satellite tiles, and 3D DEM elevation tiles? Proxies will rebuild automatically when clips are reopened.'
      )
    ) {
      return;
    }
    setClearingCache(true);
    setCacheNotice(null);
    try {
      const res = await clearEngineCache();
      setCacheNotice(
        `Cleared ${formatBytes(res.clearedBytes)} (${res.filesRemoved} file${res.filesRemoved === 1 ? '' : 's'}).${
          res.skippedFiles > 0
            ? ` ${res.skippedFiles} active file(s) in use were skipped.`
            : ''
        }`
      );
      await refreshCacheInfo();
    } catch (err) {
      setCacheNotice(
        `Failed to clear cache: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setClearingCache(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-xl bg-[#161a22] border border-border shadow-2xl overflow-hidden text-xs">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-[#12151c]">
          <span className="text-sm font-semibold text-white flex items-center gap-2">
            <Settings className="w-4 h-4 text-slate-300" />
            Settings & Local Cache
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

          {/* Local Cache Location & Clear Cache */}
          <div className="pt-3 border-t border-border space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5 text-sky-400" />
                Local Proxy &amp; Tile Cache
              </span>
              {cacheInfo && (
                <span className="font-mono text-[11px] text-slate-300">
                  {formatBytes(cacheInfo.totalBytes)}
                </span>
              )}
            </div>

            <div className="p-2.5 rounded-lg bg-[#11141b] border border-slate-800 space-y-2">
              {loadingCache && !cacheInfo ? (
                <div className="flex items-center gap-1.5 text-slate-400 text-[11px]">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Inspecting cache folder...
                </div>
              ) : cacheInfo ? (
                <>
                  <div className="space-y-0.5">
                    <div className="text-[10px] text-slate-400">Cache Directory:</div>
                    <div
                      title={cacheInfo.cacheDir}
                      className="font-mono text-[10.5px] text-slate-200 break-all select-text bg-[#0b0e13] px-2 py-1 rounded border border-slate-800"
                    >
                      {cacheInfo.cacheDir}
                    </div>
                  </div>
                  <div className="text-[10.5px] text-slate-400 flex flex-wrap gap-x-3 gap-y-0.5 font-mono">
                    <span>
                      Proxies ({cacheInfo.proxyCount}): {formatBytes(cacheInfo.proxyBytes)}
                    </span>
                    <span>Satellite: {formatBytes(cacheInfo.satBytes)}</span>
                    <span>DEM: {formatBytes(cacheInfo.demBytes)}</span>
                  </div>
                  <div className="flex items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => void window.lotDesktop?.openFolder(cacheInfo.cacheDir)}
                      className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-200 font-medium"
                    >
                      <FolderOpen className="w-3.5 h-3.5 text-sky-400" />
                      {openFolderLabel}
                    </button>
                    <button
                      type="button"
                      disabled={clearingCache || cacheInfo.totalBytes === 0}
                      onClick={handleClearCache}
                      className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded bg-red-500/15 border border-red-500/45 hover:bg-red-500/30 text-red-200 font-medium disabled:opacity-35"
                    >
                      {clearingCache ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5" />
                      )}
                      {clearingCache ? 'Clearing...' : 'Clear Cache'}
                    </button>
                  </div>
                </>
              ) : (
                <div className="text-[11px] text-slate-400">
                  Engine cache info unavailable while local 3D engine is offline.
                </div>
              )}

              {cacheNotice && (
                <div className="text-[10.5px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded px-2 py-1">
                  {cacheNotice}
                </div>
              )}
            </div>
          </div>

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
