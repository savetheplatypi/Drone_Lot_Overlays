import React from 'react';
import { Eye, EyeOff, Layers } from 'lucide-react';
import type { LotAnimationPreset } from '@shared/schema/project.schema';
import { useProjectStore } from '../store/projectStore';

export const LotInspector: React.FC = () => {
  const {
    project,
    selectedLotId,
    currentFrame,
    selectLot,
    updateLot,
    updateLotStyle,
    updateLotAnimation,
  } = useProjectStore();

  const selectedLot = project.lots.find((l) => l.id === selectedLotId) ?? project.lots[0] ?? null;

  if (project.lots.length === 0) {
    return (
      <div className="p-4 text-xs text-slate-400">
        No lot polygons loaded yet. Click <b>Load KML / KMZ</b> in the top bar to import lot
        boundaries draped onto 3D mountain terrain.
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full text-xs overflow-y-auto p-3 space-y-4">
      {/* Multi-Lot Layer List */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
          <Layers className="w-3.5 h-3.5" />
          KML Lots ({project.lots.length})
        </div>
        <div className="space-y-1 max-h-40 overflow-y-auto pr-1">
          {project.lots.map((lot) => {
            const active = selectedLot?.id === lot.id;
            return (
              <div
                key={lot.id}
                onClick={() => selectLot(lot.id)}
                className={`flex items-center justify-between px-2.5 py-2 rounded cursor-pointer border transition ${
                  active
                    ? 'bg-red-500/15 border-red-500/50 text-white'
                    : 'bg-surface border-border text-slate-300 hover:bg-slate-800'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-3 h-3 rounded-sm shrink-0 border border-white/40"
                    style={{ backgroundColor: lot.style.fillColor }}
                  />
                  <div className="truncate">
                    <div className="font-medium truncate">{lot.name}</div>
                    <div className="text-[10px] text-slate-400">
                      {lot.acreage.toFixed(2)} acres · {lot.drapedVerticesEnu.length} 3D pts
                    </div>
                  </div>
                </div>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    updateLot(lot.id, { visible: !lot.visible });
                  }}
                  className="p-1 text-slate-400 hover:text-white"
                  title={lot.visible ? 'Hide lot' : 'Show lot'}
                >
                  {lot.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Selected Lot Styling */}
      {selectedLot && (
        <>
          <div className="pt-3 border-t border-border space-y-3">
            <div className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
              Fill & Border Style
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-slate-300 block">Fill Color</span>
                <div className="flex items-center gap-2 bg-surface border border-border rounded px-2 py-1">
                  <input
                    type="color"
                    value={selectedLot.style.fillColor}
                    onChange={(e) => updateLotStyle(selectedLot.id, { fillColor: e.target.value })}
                    className="w-5 h-5 bg-transparent border-0 cursor-pointer"
                  />
                  <span className="font-mono text-[11px]">{selectedLot.style.fillColor}</span>
                </div>
              </label>

              <label className="space-y-1">
                <span className="text-slate-300 block">Border Color</span>
                <div className="flex items-center gap-2 bg-surface border border-border rounded px-2 py-1">
                  <input
                    type="color"
                    value={selectedLot.style.strokeColor}
                    onChange={(e) =>
                      updateLotStyle(selectedLot.id, { strokeColor: e.target.value })
                    }
                    className="w-5 h-5 bg-transparent border-0 cursor-pointer"
                  />
                  <span className="font-mono text-[11px]">{selectedLot.style.strokeColor}</span>
                </div>
              </label>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-300">Fill Opacity</span>
                <span className="font-mono text-slate-400">
                  {Math.round(selectedLot.style.fillOpacity * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                value={selectedLot.style.fillOpacity}
                onChange={(e) =>
                  updateLotStyle(selectedLot.id, { fillOpacity: parseFloat(e.target.value) })
                }
                className="w-full h-1.5"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-300">Border Width</span>
                <span className="font-mono text-slate-400">
                  {selectedLot.style.strokeWidthPx.toFixed(1)} px
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={14}
                step={0.5}
                value={selectedLot.style.strokeWidthPx}
                onChange={(e) =>
                  updateLotStyle(selectedLot.id, { strokeWidthPx: parseFloat(e.target.value) })
                }
                className="w-full h-1.5"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-300">Border Opacity</span>
                <span className="font-mono text-slate-400">
                  {Math.round(selectedLot.style.strokeOpacity * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                value={selectedLot.style.strokeOpacity}
                onChange={(e) =>
                  updateLotStyle(selectedLot.id, { strokeOpacity: parseFloat(e.target.value) })
                }
                className="w-full h-1.5"
              />
            </div>

            <label className="flex items-center gap-2 cursor-pointer text-slate-300">
              <input
                type="checkbox"
                checked={selectedLot.style.dashed}
                onChange={(e) => updateLotStyle(selectedLot.id, { dashed: e.target.checked })}
                className="rounded"
              />
              Dashed boundary outline
            </label>

            <label className="block space-y-1">
              <span className="text-slate-300">3D Surface Fit</span>
              <select
                value={selectedLot.style.surfaceMode ?? 'raw_dem'}
                onChange={(e) =>
                  updateLotStyle(selectedLot.id, {
                    surfaceMode: e.target.value as 'slope_plane' | 'raw_dem',
                  })
                }
                className="w-full bg-surface border border-border rounded px-2 py-1.5 text-slate-100"
              >
                <option value="raw_dem">3D DEM Terrain Drape (Ridge-Occluded — Default)</option>
                <option value="slope_plane">Flat 3D Slope Plane (No Occlusion)</option>
              </select>
            </label>
          </div>

          {/* Lot Animation & Timing */}
          <div className="pt-3 border-t border-border space-y-3">
            <div className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
              Overlay Animation & Timing
            </div>

            <label className="block space-y-1">
              <span className="text-slate-300">Animation Preset</span>
              <select
                value={selectedLot.animation.preset}
                onChange={(e) =>
                  updateLotAnimation(selectedLot.id, {
                    preset: e.target.value as LotAnimationPreset,
                  })
                }
                className="w-full bg-surface border border-border rounded px-2 py-1.5 text-slate-100"
              >
                <option value="fade">Smooth Fade In / Out</option>
                <option value="border_draw">Border Draw-On + Fill Reveal</option>
                <option value="none">Always On (Cut)</option>
              </select>
            </label>

            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-300">Transition Frames</span>
                <span className="font-mono text-slate-400">
                  {selectedLot.animation.transitionFrames}f (
                  {(
                    selectedLot.animation.transitionFrames /
                    (project.sourceVideo?.fps ?? 30)
                  ).toFixed(2)}
                  s)
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={180}
                step={2}
                value={selectedLot.animation.transitionFrames}
                onChange={(e) =>
                  updateLotAnimation(selectedLot.id, {
                    transitionFrames: parseInt(e.target.value, 10),
                  })
                }
                className="w-full h-1.5"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => updateLotAnimation(selectedLot.id, { inFrame: currentFrame })}
                className="py-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-200"
              >
                Set In (F{selectedLot.animation.inFrame})
              </button>
              <button
                onClick={() => updateLotAnimation(selectedLot.id, { outFrame: currentFrame })}
                className="py-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-200"
              >
                Set Out (F{selectedLot.animation.outFrame})
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
