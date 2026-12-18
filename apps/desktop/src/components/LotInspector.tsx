import React, { useEffect, useState } from 'react';
import {
  ClipboardCheck,
  ClipboardCopy,
  ClipboardPaste,
  Eye,
  EyeOff,
  Layers,
  MapPin,
  Trash2,
} from 'lucide-react';
import type { LotAnimationPreset, LotFeature } from '@shared/schema/project.schema';
import { useProjectStore } from '../store/projectStore';
import { parseKmlFile } from '../services/sidecarClient';

export const LotInspector: React.FC = () => {
  const {
    project,
    selectedLotId,
    currentFrame,
    trimEndFrame,
    copiedLotStyle,
    kmlLotsBackup,
    selectLot,
    updateLot,
    setLotsVisibility,
    updateLotStyle,
    updateLotAnimation,
    copyLotStyle,
    pasteLotStyle,
    removeLots,
    restoreKmlLots,
  } = useProjectStore();

  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    selectedLotId ? [selectedLotId] : []
  );
  const [anchorId, setAnchorId] = useState<string | null>(selectedLotId);
  const [justCopiedId, setJustCopiedId] = useState<string | null>(null);
  const [justPasted, setJustPasted] = useState(false);
  const [restoring, setRestoring] = useState(false);

  // Keep local multi-selection synced when primary lot changes externally (viewport/timeline click)
  useEffect(() => {
    const valid = new Set(project.lots.map((l) => l.id));
    setSelectedIds((prev) => {
      const cleaned = prev.filter((id) => valid.has(id));
      if (selectedLotId && valid.has(selectedLotId) && !cleaned.includes(selectedLotId)) {
        return [selectedLotId];
      }
      if (cleaned.length === 0 && selectedLotId && valid.has(selectedLotId)) {
        return [selectedLotId];
      }
      return cleaned;
    });
    if (selectedLotId) {
      setAnchorId((cur) => (cur && valid.has(cur) ? cur : selectedLotId));
    }
  }, [selectedLotId, project.lots]);

  const selectedLot = project.lots.find((l) => l.id === selectedLotId) ?? project.lots[0] ?? null;
  const activeSelection = selectedIds.length > 0 ? selectedIds : selectedLot ? [selectedLot.id] : [];
  const multiCount = activeSelection.length;
  const canRestoreKml = kmlLotsBackup.length > 0 || Boolean(project.kmlSourcePath);

  const handleRowClick = (e: React.MouseEvent, id: string) => {
    const allIds = project.lots.map((l) => l.id);
    if (e.shiftKey) {
      const base = anchorId && allIds.includes(anchorId) ? anchorId : selectedLot?.id ?? id;
      const i0 = allIds.indexOf(base);
      const i1 = allIds.indexOf(id);
      if (i0 >= 0 && i1 >= 0) {
        const [lo, hi] = i0 <= i1 ? [i0, i1] : [i1, i0];
        setSelectedIds(allIds.slice(lo, hi + 1));
        selectLot(id);
        return;
      }
    }
    if (e.ctrlKey || e.metaKey) {
      setSelectedIds((prev) => {
        if (prev.includes(id)) {
          const next = prev.filter((x) => x !== id);
          return next.length > 0 ? next : [id];
        }
        return [...prev, id];
      });
      setAnchorId(id);
      selectLot(id);
      return;
    }
    setSelectedIds([id]);
    setAnchorId(id);
    selectLot(id);
  };

  const handleCopyStyle = (id: string) => {
    copyLotStyle(id);
    setJustCopiedId(id);
    window.setTimeout(() => setJustCopiedId((cur) => (cur === id ? null : cur)), 1400);
  };

  const handlePasteStyle = (targetId: string) => {
    const targets =
      selectedIds.length > 1 && selectedIds.includes(targetId) ? selectedIds : [targetId];
    pasteLotStyle(targets);
    if (targets.length === 1) {
      setSelectedIds([targetId]);
      setAnchorId(targetId);
    }
    setJustPasted(true);
    window.setTimeout(() => setJustPasted(false), 1200);
  };

  const handleToggleVisibility = (lot: LotFeature) => {
    const nextVis = !lot.visible;
    if (selectedIds.length > 1 && selectedIds.includes(lot.id)) {
      setLotsVisibility(selectedIds, nextVis);
    } else {
      updateLot(lot.id, { visible: nextVis });
    }
  };

  const handleDeleteLots = (targetId: string) => {
    const targets =
      selectedIds.length > 1 && selectedIds.includes(targetId) ? selectedIds : [targetId];
    removeLots(targets);
    setSelectedIds([]);
  };

  const handleRestoreKmlLots = async () => {
    if (kmlLotsBackup.length > 0) {
      restoreKmlLots();
      return;
    }
    if (!project.kmlSourcePath) return;
    setRestoring(true);
    try {
      const parsed = await parseKmlFile(
        project.kmlSourcePath,
        project.mapSettings.demProvider,
        project.mapSettings.mapboxToken
      );
      const maxF = project.sourceVideo
        ? Math.max(1, project.sourceVideo.frameCount - 1)
        : trimEndFrame;
      const restored: LotFeature[] = parsed.lots.map((l) => ({
        ...l,
        animation: {
          inFrame: 0,
          outFrame: maxF,
          preset: 'fade',
          transitionFrames: 24,
        },
      }));
      restoreKmlLots(restored);
    } catch {
      // Ignore if file moved
    } finally {
      setRestoring(false);
    }
  };

  if (project.lots.length === 0) {
    return (
      <div className="p-4 text-xs text-slate-400 space-y-3">
        <p>
          No lot polygons loaded. Click <b>Load KML / KMZ</b> in the top bar to import lot
          boundaries draped onto 3D mountain terrain.
        </p>
        {canRestoreKml && (
          <button
            disabled={restoring}
            onClick={handleRestoreKmlLots}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-600/20 border border-emerald-500/40 hover:bg-emerald-600/35 text-emerald-200 font-medium"
          >
            <MapPin className="w-3.5 h-3.5" />
            {restoring ? 'Restoring...' : 'Restore KML Lots'}
          </button>
        )}
      </div>
    );
  }

  const anySelectedHidden = project.lots.some(
    (l) => activeSelection.includes(l.id) && !l.visible
  );

  return (
    <div className="flex flex-col h-full text-xs overflow-y-auto p-3 space-y-4">
      {/* Multi-Lot Layer List */}
      <div className="space-y-1.5 select-none">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
            <Layers className="w-3.5 h-3.5" />
            KML Lots ({project.lots.length})
          </div>
          {canRestoreKml && (
            <button
              disabled={restoring}
              onClick={handleRestoreKmlLots}
              title="Re-import any deleted KML lot boundaries"
              className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-600/20 border border-emerald-500/35 hover:bg-emerald-600/35 text-[10px] font-medium text-emerald-200 disabled:opacity-40"
            >
              <MapPin className="w-3 h-3" />
              {restoring ? 'Restoring...' : 'Restore KML'}
            </button>
          )}
        </div>

        {/* Multi-Select Batch Action Strip */}
        {multiCount > 1 && (
          <div className="flex items-center justify-between gap-1 px-2 py-1 rounded bg-indigo-500/15 border border-indigo-400/40 text-[10px]">
            <span className="text-indigo-200 font-semibold">{multiCount} selected</span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setLotsVisibility(activeSelection, anySelectedHidden)}
                className="px-1.5 py-0.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-200"
                title={anySelectedHidden ? 'Show all selected lots' : 'Hide all selected lots'}
              >
                {anySelectedHidden ? 'Show All' : 'Hide All'}
              </button>
              <button
                disabled={!copiedLotStyle}
                onClick={() => {
                  pasteLotStyle(activeSelection);
                  setJustPasted(true);
                  window.setTimeout(() => setJustPasted(false), 1200);
                }}
                className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/45 hover:bg-amber-500/35 text-amber-200 disabled:opacity-35"
              >
                Paste Style
              </button>
              <button
                onClick={() => {
                  removeLots(activeSelection);
                  setSelectedIds([]);
                }}
                className="px-1.5 py-0.5 rounded bg-red-500/20 border border-red-500/40 hover:bg-red-500/35 text-red-200"
              >
                Delete
              </button>
            </div>
          </div>
        )}

        <div className="space-y-1 max-h-48 overflow-y-auto pr-0.5">
          {project.lots.map((lot) => {
            const isPrimary = selectedLot?.id === lot.id;
            const isInMulti = activeSelection.includes(lot.id);
            return (
              <div
                key={lot.id}
                onClick={(e) => handleRowClick(e, lot.id)}
                title="Click to select · Shift+Click for range · Ctrl+Click to multi-select"
                className={`flex items-center justify-between gap-1 px-2 py-1.5 rounded cursor-pointer border transition ${
                  isPrimary
                    ? 'bg-red-500/15 border-red-500/60 text-white'
                    : isInMulti
                      ? 'bg-indigo-500/15 border-indigo-400/55 text-white'
                      : 'bg-surface border-border text-slate-300 hover:bg-slate-800'
                } ${!lot.visible ? 'opacity-55' : ''}`}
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
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleToggleVisibility(lot);
                    }}
                    className={`p-1 ${
                      lot.visible
                        ? 'text-slate-300 hover:text-white'
                        : 'text-slate-500 hover:text-slate-300'
                    }`}
                    title={
                      multiCount > 1 && isInMulti
                        ? lot.visible
                          ? `Hide ${multiCount} selected lots`
                          : `Show ${multiCount} selected lots`
                        : lot.visible
                          ? 'Hide lot'
                          : 'Show lot'
                    }
                  >
                    {lot.visible ? (
                      <Eye className="w-3.5 h-3.5" />
                    ) : (
                      <EyeOff className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleCopyStyle(lot.id);
                    }}
                    title="Copy lot fill, border, surface fit & animation style"
                    className={`p-1 ${
                      justCopiedId === lot.id
                        ? 'text-emerald-400'
                        : 'text-slate-400 hover:text-sky-300'
                    }`}
                  >
                    {justCopiedId === lot.id ? (
                      <ClipboardCheck className="w-3.5 h-3.5" />
                    ) : (
                      <ClipboardCopy className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <button
                    disabled={!copiedLotStyle}
                    onClick={(e) => {
                      e.stopPropagation();
                      handlePasteStyle(lot.id);
                    }}
                    title={
                      copiedLotStyle
                        ? multiCount > 1 && isInMulti
                          ? `Paste style onto ${multiCount} selected lots`
                          : 'Paste copied style onto this lot'
                        : 'Copy a lot style first to enable Paste Style'
                    }
                    className={`p-1 disabled:opacity-25 ${
                      copiedLotStyle
                        ? 'text-amber-300 hover:text-amber-200'
                        : 'text-slate-500'
                    }`}
                  >
                    <ClipboardPaste className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteLots(lot.id);
                    }}
                    title={
                      multiCount > 1 && isInMulti
                        ? `Delete ${multiCount} selected lots`
                        : 'Delete lot'
                    }
                    className="p-1 text-slate-500 hover:text-red-400"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Selected Lot Styling */}
      {selectedLot && (
        <>
          <div className="pt-3 border-t border-border space-y-3">
            {/* Quick Style Transfer Bar */}
            <div className="grid grid-cols-2 gap-1.5">
              <button
                onClick={() => handleCopyStyle(selectedLot.id)}
                className={`flex items-center justify-center gap-1 py-1.5 px-2 rounded border text-[11px] font-medium transition ${
                  justCopiedId === selectedLot.id
                    ? 'bg-emerald-600/25 border-emerald-500/60 text-emerald-200'
                    : 'bg-surface border-border hover:bg-slate-700 text-slate-200'
                }`}
                title="Copy fill color, opacity, border width/style, 3D surface fit & animation"
              >
                {justCopiedId === selectedLot.id ? (
                  <ClipboardCheck className="w-3 h-3" />
                ) : (
                  <ClipboardCopy className="w-3 h-3 text-sky-400" />
                )}
                {justCopiedId === selectedLot.id ? 'Style Copied!' : 'Copy Style'}
              </button>
              <button
                disabled={!copiedLotStyle}
                onClick={() => handlePasteStyle(selectedLot.id)}
                className={`flex items-center justify-center gap-1 py-1.5 px-2 rounded border text-[11px] font-medium transition disabled:opacity-35 ${
                  justPasted
                    ? 'bg-emerald-600/25 border-emerald-500/60 text-emerald-200'
                    : copiedLotStyle
                      ? 'bg-amber-500/15 border-amber-500/50 hover:bg-amber-500/25 text-amber-200'
                      : 'bg-surface border-border text-slate-400'
                }`}
                title={
                  multiCount > 1
                    ? `Apply copied style to all ${multiCount} selected lots`
                    : 'Apply copied style to this lot (keeps geometry & In/Out timing)'
                }
              >
                <ClipboardPaste className="w-3 h-3" />
                {justPasted
                  ? 'Pasted!'
                  : multiCount > 1
                    ? `Paste Style (${multiCount})`
                    : 'Paste Style'}
              </button>
            </div>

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
