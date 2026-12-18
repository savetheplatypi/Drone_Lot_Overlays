import React, { useEffect, useState } from 'react';
import {
  ClipboardCheck,
  ClipboardCopy,
  ClipboardPaste,
  Compass,
  Copy,
  Eye,
  EyeOff,
  MapPin,
  Plus,
  Trash2,
  Type,
  Upload,
} from 'lucide-react';
import type {
  AnimatedLabel,
  LabelAnimationPreset,
  LabelMode,
} from '@shared/schema/project.schema';
import { useProjectStore } from '../store/projectStore';
import { buildLabelFromKmlPoint, computeCameraFacingYawDeg } from '../utils/kmlLabels';

export const LabelInspector: React.FC = () => {
  const {
    project,
    selectedLotId,
    selectedLabelId,
    currentFrame,
    trimStartFrame,
    trimEndFrame,
    availableFonts,
    copiedLabelStyle,
    selectLabel,
    addLabel,
    duplicateLabel,
    copyLabelStyle,
    pasteLabelStyle,
    updateLabel,
    setLabelsVisibility,
    updateLabelAnimation,
    removeLabels,
    addAvailableFont,
  } = useProjectStore();

  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    selectedLabelId ? [selectedLabelId] : []
  );
  const [anchorId, setAnchorId] = useState<string | null>(selectedLabelId);
  const [justCopiedId, setJustCopiedId] = useState<string | null>(null);
  const [justPastedId, setJustPastedId] = useState<string | null>(null);

  // Keep local multi-selection synced when primary label changes externally (viewport/timeline click)
  useEffect(() => {
    const valid = new Set(project.labels.map((lb) => lb.id));
    setSelectedIds((prev) => {
      const cleaned = prev.filter((id) => valid.has(id));
      if (selectedLabelId && valid.has(selectedLabelId) && !cleaned.includes(selectedLabelId)) {
        return [selectedLabelId];
      }
      if (cleaned.length === 0 && selectedLabelId && valid.has(selectedLabelId)) {
        return [selectedLabelId];
      }
      return cleaned;
    });
    if (selectedLabelId) {
      setAnchorId((cur) => (cur && valid.has(cur) ? cur : selectedLabelId));
    }
  }, [selectedLabelId, project.labels]);

  const selectedLabel =
    project.labels.find((lb) => lb.id === selectedLabelId) ?? project.labels[0] ?? null;
  const activeSelection =
    selectedIds.length > 0 ? selectedIds : selectedLabel ? [selectedLabel.id] : [];
  const multiCount = activeSelection.length;
  const linkedLot = selectedLabel?.lotId
    ? project.lots.find((l) => l.id === selectedLabel.lotId) ?? null
    : null;
  const selectedLot =
    linkedLot ?? project.lots.find((l) => l.id === selectedLotId) ?? project.lots[0] ?? null;
  const kmlPoints = project.kmlPoints ?? [];

  const handleRowClick = (e: React.MouseEvent, id: string) => {
    const allIds = project.labels.map((lb) => lb.id);
    if (e.shiftKey) {
      const base = anchorId && allIds.includes(anchorId) ? anchorId : selectedLabel?.id ?? id;
      const i0 = allIds.indexOf(base);
      const i1 = allIds.indexOf(id);
      if (i0 >= 0 && i1 >= 0) {
        const [lo, hi] = i0 <= i1 ? [i0, i1] : [i1, i0];
        setSelectedIds(allIds.slice(lo, hi + 1));
        selectLabel(id);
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
      selectLabel(id);
      return;
    }
    setSelectedIds([id]);
    setAnchorId(id);
    selectLabel(id);
  };

  const handleCopyStyle = (id: string) => {
    copyLabelStyle(id);
    setJustCopiedId(id);
    window.setTimeout(() => setJustCopiedId((cur) => (cur === id ? null : cur)), 1400);
  };

  const handlePasteStyle = (id: string) => {
    const targets = selectedIds.length > 1 && selectedIds.includes(id) ? selectedIds : [id];
    pasteLabelStyle(targets);
    if (targets.length === 1) {
      setSelectedIds([id]);
      setAnchorId(id);
    }
    setJustPastedId(id);
    window.setTimeout(() => setJustPastedId((cur) => (cur === id ? null : cur)), 1200);
  };

  const handleToggleVisibility = (lb: AnimatedLabel) => {
    const nextVis = lb.visible === false;
    if (selectedIds.length > 1 && selectedIds.includes(lb.id)) {
      setLabelsVisibility(selectedIds, nextVis);
    } else {
      updateLabel(lb.id, { visible: nextVis });
    }
  };

  const handleDeleteLabels = (id: string) => {
    const targets = selectedIds.length > 1 && selectedIds.includes(id) ? selectedIds : [id];
    removeLabels(targets);
    setSelectedIds([]);
  };

  const handleRestoreKmlLabels = () => {
    if (kmlPoints.length === 0) return;
    const facingYaw = computeCameraFacingYawDeg(project.cameraTrack?.frames, currentFrame);
    const maxF = project.sourceVideo ? Math.max(1, project.sourceVideo.frameCount - 1) : 300;
    const existingNames = new Set(project.labels.map((lb) => lb.text));
    const missing = kmlPoints.filter((pt) => !existingNames.has(pt.name));
    const toAdd = missing.length > 0 ? missing : kmlPoints;
    for (const pt of toAdd) {
      addLabel(
        buildLabelFromKmlPoint(pt, project.lots, {
          inFrame: 0,
          outFrame: maxF,
          fps: project.sourceVideo?.fps ?? 30,
          facingYawDeg: facingYaw,
        })
      );
    }
  };

  const createLabel = (mode: LabelMode) => {
    const anchor: [number, number, number] = selectedLot
      ? [...selectedLot.centroidEnu]
      : [0, 0, 0];
    const defaultText =
      mode === 'ground_plane_3d'
        ? selectedLot
          ? `${selectedLot.acreage.toFixed(2)} ACRES`
          : '7.16 ACRES'
        : selectedLot
          ? selectedLot.name
          : 'Parcel Label';

    const facingYaw = computeCameraFacingYawDeg(project.cameraTrack?.frames, currentFrame);
    const maxF = project.sourceVideo ? Math.max(1, project.sourceVideo.frameCount - 1) : 300;
    const safeIn = Math.max(0, Math.min(trimStartFrame, currentFrame));
    const safeOut = Math.min(maxF, Math.max(trimEndFrame, currentFrame + 1, safeIn + 2));

    const newLabel: AnimatedLabel = {
      id: `lbl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      lotId: selectedLot?.id ?? null,
      visible: true,
      text: defaultText,
      mode,
      anchorEnu: anchor,
      offsetEnu: [0, 0, mode === 'callout_underline' ? 6 : 5],
      clampToGround: true,
      rotationDeg: facingYaw,
      pitchDeg: mode === 'callout_underline' ? 65 : 45,
      rollDeg: 0,
      scale: 1.0,
      fontFamily: 'Georgia',
      fontWeight: 500,
      fontItalic: mode === 'ground_plane_3d',
      fontSize: 42,
      fontColor: '#FFFFFF',
      accentColor: '#0B2E22',
      dotColor: '#FFFFFF',
      animation: {
        inFrame: safeIn,
        outFrame: safeOut,
        preset: mode === 'callout_underline' ? 'underline_reveal' : 'fade',
        transitionFrames: Math.max(24, Math.round(project.sourceVideo?.fps ?? 30)),
      },
    };
    addLabel(newLabel);
  };

  const handleImportFont = async () => {
    if (!window.lotDesktop) return;
    const loaded = await window.lotDesktop.openFontDialog();
    if (!loaded) return;
    try {
      const face = new FontFace(loaded.family, `url(${loaded.dataUrl})`);
      await face.load();
      document.fonts.add(face);
      addAvailableFont(loaded.family);
      if (selectedLabel) {
        updateLabel(selectedLabel.id, { fontFamily: loaded.family });
      }
    } catch (err) {
      console.error('Font import failed:', err);
    }
  };

  return (
    <div className="flex flex-col h-full text-xs overflow-y-auto p-3 space-y-4">
      {/* Add Label Buttons */}
      <div className="grid grid-cols-2 gap-2">
        <button
          onClick={() => createLabel('callout_underline')}
          className="flex items-center justify-center gap-1 py-2 px-2 rounded bg-red-600 hover:bg-red-500 text-white font-semibold transition"
        >
          <Plus className="w-3.5 h-3.5" />
          Callout Label
        </button>
        <button
          onClick={() => createLabel('ground_plane_3d')}
          className="flex items-center justify-center gap-1 py-2 px-2 rounded bg-surface border border-border hover:bg-slate-700 text-slate-100 font-semibold transition"
        >
          <Plus className="w-3.5 h-3.5" />
          3D Ground Text
        </button>
      </div>

      {/* Labels List (Auto-Imported from KML + Custom Labels) */}
      <div className="space-y-1.5 select-none">
        <div className="flex items-center justify-between">
          <div className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold flex items-center gap-1.5">
            <Type className="w-3.5 h-3.5" />
            Animated Labels ({project.labels.length})
          </div>
          {kmlPoints.length > 0 && (
            <button
              onClick={handleRestoreKmlLabels}
              title="Re-import any missing KML point placemarks as animated labels"
              className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-600/20 border border-emerald-500/35 hover:bg-emerald-600/35 text-[10px] font-medium text-emerald-200"
            >
              <MapPin className="w-3 h-3" />
              Restore KML
            </button>
          )}
        </div>

        {/* Multi-Select Batch Action Strip */}
        {multiCount > 1 && (
          <div className="flex items-center justify-between gap-1 px-2 py-1 rounded bg-indigo-500/15 border border-indigo-400/40 text-[10px]">
            <span className="text-indigo-200 font-semibold">{multiCount} selected</span>
            <div className="flex items-center gap-1">
              {(() => {
                const anyHidden = project.labels.some(
                  (lb) => activeSelection.includes(lb.id) && lb.visible === false
                );
                return (
                  <button
                    onClick={() => setLabelsVisibility(activeSelection, anyHidden)}
                    className="px-1.5 py-0.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-200"
                    title={anyHidden ? 'Show all selected labels' : 'Hide all selected labels'}
                  >
                    {anyHidden ? 'Show All' : 'Hide All'}
                  </button>
                );
              })()}
              <button
                disabled={!copiedLabelStyle}
                onClick={() => {
                  pasteLabelStyle(activeSelection);
                  setJustPastedId(activeSelection[activeSelection.length - 1] ?? null);
                  window.setTimeout(() => setJustPastedId(null), 1200);
                }}
                className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/45 hover:bg-amber-500/35 text-amber-200 disabled:opacity-35"
              >
                Paste Style
              </button>
              <button
                onClick={() => {
                  removeLabels(activeSelection);
                  setSelectedIds([]);
                }}
                className="px-1.5 py-0.5 rounded bg-red-500/20 border border-red-500/40 hover:bg-red-500/35 text-red-200"
              >
                Delete
              </button>
            </div>
          </div>
        )}

        {project.labels.length === 0 ? (
          <p className="text-[11px] text-slate-400 py-2">
            Add an underlined <b>Callout Label</b> or <b>3D Ground Text</b>, or load a KML/KMZ to
            auto-import all placemark labels.
          </p>
        ) : (
          <div className="max-h-52 overflow-y-auto space-y-1 pr-0.5">
            {project.labels.map((lb) => {
              const isVisible = lb.visible !== false;
              const isPrimary = selectedLabel?.id === lb.id;
              const isInMulti = activeSelection.includes(lb.id);
              return (
                <div
                  key={lb.id}
                  onClick={(e) => handleRowClick(e, lb.id)}
                  title="Click to select · Shift+Click for range · Ctrl+Click to multi-select"
                  className={`flex items-center justify-between gap-1 px-2 py-1.5 rounded cursor-pointer border transition ${
                    isPrimary
                      ? 'bg-red-500/15 border-red-500/60 text-white'
                      : isInMulti
                        ? 'bg-indigo-500/15 border-indigo-400/55 text-white'
                        : 'bg-surface border-border text-slate-300 hover:bg-slate-800'
                  } ${!isVisible ? 'opacity-55' : ''}`}
                >
                  <div className="truncate min-w-0">
                    <div className="font-medium truncate">{lb.text}</div>
                    <div className="text-[10px] text-slate-400 truncate">
                      {lb.mode === 'callout_underline' ? 'Callout' : '3D Plane'} · {lb.fontFamily} ·{' '}
                      <span className="font-mono text-indigo-300">
                        F{lb.animation.inFrame}–F{lb.animation.outFrame}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleVisibility(lb);
                      }}
                      title={
                        multiCount > 1 && isInMulti
                          ? isVisible
                            ? `Hide ${multiCount} selected labels`
                            : `Show ${multiCount} selected labels`
                          : isVisible
                            ? 'Hide label'
                            : 'Show label'
                      }
                      className={`p-1 ${
                        isVisible
                          ? 'text-slate-300 hover:text-white'
                          : 'text-slate-500 hover:text-slate-300'
                      }`}
                    >
                      {isVisible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCopyStyle(lb.id);
                      }}
                      title="Copy label style (font, colors, scale, tilt, animation & hover height)"
                      className={`p-1 ${
                        justCopiedId === lb.id
                          ? 'text-emerald-400'
                          : 'text-slate-400 hover:text-sky-300'
                      }`}
                    >
                      {justCopiedId === lb.id ? (
                        <ClipboardCheck className="w-3.5 h-3.5" />
                      ) : (
                        <ClipboardCopy className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <button
                      disabled={!copiedLabelStyle}
                      onClick={(e) => {
                        e.stopPropagation();
                        handlePasteStyle(lb.id);
                      }}
                      title={
                        copiedLabelStyle
                          ? multiCount > 1 && isInMulti
                            ? `Paste style onto ${multiCount} selected labels`
                            : 'Paste copied style onto this label (keeps text, GPS position & timing)'
                          : 'Copy a label style first to enable Paste Style'
                      }
                      className={`p-1 disabled:opacity-25 ${
                        justPastedId === lb.id
                          ? 'text-emerald-400'
                          : copiedLabelStyle
                            ? 'text-amber-300 hover:text-amber-200'
                            : 'text-slate-500'
                      }`}
                    >
                      <ClipboardPaste className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        duplicateLabel(lb.id);
                      }}
                      title="Duplicate label (keeps exact font, scale, rotation, location & animation)"
                      className="p-1 text-slate-400 hover:text-indigo-300"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteLabels(lb.id);
                      }}
                      title={
                        multiCount > 1 && isInMulti
                          ? `Delete ${multiCount} selected labels`
                          : 'Delete label'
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
        )}
      </div>

      {/* Selected Label Inspector */}
      {selectedLabel && (
        <div className="pt-3 border-t border-border space-y-3">
          {/* Quick Style Transfer & Duplicate Bar */}
          <div className="grid grid-cols-3 gap-1.5">
            <button
              onClick={() => handleCopyStyle(selectedLabel.id)}
              className={`flex items-center justify-center gap-1 py-1.5 px-2 rounded border text-[11px] font-medium transition ${
                justCopiedId === selectedLabel.id
                  ? 'bg-emerald-600/25 border-emerald-500/60 text-emerald-200'
                  : 'bg-surface border-border hover:bg-slate-700 text-slate-200'
              }`}
              title="Copy font, colors, scale, tilt, facing, hover height & animation style"
            >
              {justCopiedId === selectedLabel.id ? (
                <ClipboardCheck className="w-3 h-3" />
              ) : (
                <ClipboardCopy className="w-3 h-3 text-sky-400" />
              )}
              {justCopiedId === selectedLabel.id ? 'Copied!' : 'Copy Style'}
            </button>
            <button
              disabled={!copiedLabelStyle}
              onClick={() => handlePasteStyle(selectedLabel.id)}
              className={`flex items-center justify-center gap-1 py-1.5 px-2 rounded border text-[11px] font-medium transition disabled:opacity-35 ${
                justPastedId === selectedLabel.id
                  ? 'bg-emerald-600/25 border-emerald-500/60 text-emerald-200'
                  : copiedLabelStyle
                    ? 'bg-amber-500/15 border-amber-500/50 hover:bg-amber-500/25 text-amber-200'
                    : 'bg-surface border-border text-slate-400'
              }`}
              title={
                multiCount > 1
                  ? `Apply copied style onto all ${multiCount} selected labels`
                  : 'Apply copied style onto this label without changing its text, position, or In/Out'
              }
            >
              <ClipboardPaste className="w-3 h-3" />
              {justPastedId === selectedLabel.id
                ? 'Pasted!'
                : multiCount > 1
                  ? `Paste (${multiCount})`
                  : 'Paste Style'}
            </button>
            <button
              onClick={() => duplicateLabel(selectedLabel.id)}
              className="flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-surface border border-border hover:bg-slate-700 text-[11px] font-medium text-slate-200 transition"
              title="Duplicate this label"
            >
              <Copy className="w-3 h-3 text-indigo-300" />
              Duplicate
            </button>
          </div>
          <label className="block space-y-1">
            <span className="text-slate-300">Label Text</span>
            <input
              type="text"
              value={selectedLabel.text}
              onChange={(e) => updateLabel(selectedLabel.id, { text: e.target.value })}
              className="w-full bg-surface border border-border rounded px-2.5 py-1.5 text-slate-100"
            />
          </label>

          {selectedLot && (
            <button
              onClick={() =>
                updateLabel(selectedLabel.id, { text: `${selectedLot.acreage.toFixed(2)} ACRES` })
              }
              className="text-[11px] text-red-400 hover:text-red-300 underline"
            >
              Insert {selectedLot.name} acreage ({selectedLot.acreage.toFixed(2)} ACRES)
            </button>
          )}

          {/* Font Selector + Custom TTF/OTF Import */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-slate-300">Font Family</span>
              <button
                onClick={handleImportFont}
                className="flex items-center gap-1 text-[11px] text-indigo-300 hover:text-indigo-200"
              >
                <Upload className="w-3 h-3" /> Import .ttf/.otf
              </button>
            </div>
            <select
              value={selectedLabel.fontFamily}
              onChange={(e) => updateLabel(selectedLabel.id, { fontFamily: e.target.value })}
              className="w-full bg-surface border border-border rounded px-2 py-1.5 text-slate-100"
            >
              {availableFonts.map((f) => (
                <option key={f} value={f} style={{ fontFamily: f }}>
                  {f}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="block space-y-1">
              <span className="text-slate-300">Style Mode</span>
              <select
                value={selectedLabel.mode}
                onChange={(e) => {
                  const nextMode = e.target.value as LabelMode;
                  updateLabel(selectedLabel.id, {
                    mode: nextMode,
                    pitchDeg: selectedLabel.pitchDeg ?? (nextMode === 'callout_underline' ? 65 : 45),
                  });
                }}
                className="w-full bg-surface border border-border rounded px-2 py-1.5 text-slate-100"
              >
                <option value="callout_underline">3D Callout Underline</option>
                <option value="ground_plane_3d">3D Ground Text</option>
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-slate-300">Animation</span>
              <select
                value={selectedLabel.animation.preset}
                onChange={(e) =>
                  updateLabelAnimation(selectedLabel.id, {
                    preset: e.target.value as LabelAnimationPreset,
                  })
                }
                className="w-full bg-surface border border-border rounded px-2 py-1.5 text-slate-100"
              >
                <option value="underline_reveal">Underline Reveal</option>
                <option value="slide_up">Slide Up + Fade</option>
                <option value="fade">Smooth Fade</option>
                <option value="none">Static Cut</option>
              </select>
            </label>
          </div>

          {/* Transition Duration (Frames & Seconds) */}
          <div className="space-y-1">
            <div className="flex justify-between">
              <span className="text-slate-300">Animation Duration</span>
              <span className="font-mono text-slate-400">
                {selectedLabel.animation.transitionFrames}f (
                {(
                  selectedLabel.animation.transitionFrames /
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
              value={selectedLabel.animation.transitionFrames}
              onChange={(e) =>
                updateLabelAnimation(selectedLabel.id, {
                  transitionFrames: parseInt(e.target.value, 10),
                })
              }
              className="w-full h-1.5"
            />
          </div>

          {/* Colors */}
          <div className="grid grid-cols-3 gap-2">
            <label className="space-y-1">
              <span className="text-slate-400 text-[10px]">Text</span>
              <input
                type="color"
                value={selectedLabel.fontColor}
                onChange={(e) => updateLabel(selectedLabel.id, { fontColor: e.target.value })}
                className="w-full h-7 rounded bg-surface border border-border cursor-pointer"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400 text-[10px]">Bar</span>
              <input
                type="color"
                value={selectedLabel.accentColor}
                onChange={(e) => updateLabel(selectedLabel.id, { accentColor: e.target.value })}
                className="w-full h-7 rounded bg-surface border border-border cursor-pointer"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400 text-[10px]">Dot</span>
              <input
                type="color"
                value={selectedLabel.dotColor}
                onChange={(e) => updateLabel(selectedLabel.id, { dotColor: e.target.value })}
                className="w-full h-7 rounded bg-surface border border-border cursor-pointer"
              />
            </label>
          </div>

          <div className="flex items-center gap-4">
            <label className="flex items-center gap-1.5 cursor-pointer text-slate-300">
              <input
                type="checkbox"
                checked={selectedLabel.fontItalic}
                onChange={(e) => updateLabel(selectedLabel.id, { fontItalic: e.target.checked })}
              />
              Italic
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer text-slate-300">
              <input
                type="checkbox"
                checked={selectedLabel.fontWeight >= 700}
                onChange={(e) =>
                  updateLabel(selectedLabel.id, { fontWeight: e.target.checked ? 700 : 400 })
                }
              />
              Bold
            </label>
          </div>

          {/* Scale, Distance Scaling, Rotation, and 3D Offset */}
          <div className="space-y-1.5">
            <div className="flex justify-between">
              <span className="text-slate-300">Scale</span>
              <span className="font-mono text-slate-400">
                {(selectedLabel.scale * 100).toFixed(0)}%
              </span>
            </div>
            <input
              type="range"
              min={0.3}
              max={8.0}
              step={0.05}
              value={selectedLabel.scale}
              onChange={(e) => updateLabel(selectedLabel.id, { scale: parseFloat(e.target.value) })}
              className="w-full h-1.5"
            />
            <label className="flex items-center justify-between cursor-pointer text-[11px] text-slate-300 pt-0.5">
              <span>Auto-Scale by Camera Distance</span>
              <input
                type="checkbox"
                checked={selectedLabel.autoScaleByDistance !== false}
                onChange={(e) =>
                  updateLabel(selectedLabel.id, { autoScaleByDistance: e.target.checked })
                }
                className="rounded"
              />
            </label>
          </div>

          {/* Ground Clamping & 1-Click Snap to Lot / KML Placemark */}
          <div className="p-2 rounded bg-surface/60 border border-border/80 space-y-2">
            <label className="flex items-center justify-between cursor-pointer text-slate-200">
              <span className="text-[11px] font-medium">
                Clamp to Ground (Drag hugs 3D hillside)
              </span>
              <input
                type="checkbox"
                checked={selectedLabel.clampToGround !== false}
                onChange={(e) =>
                  updateLabel(selectedLabel.id, { clampToGround: e.target.checked })
                }
                className="rounded"
              />
            </label>
            <div className="space-y-1">
              <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                Snap Position To Lot or KML Point
              </span>
              <select
                value=""
                onChange={(e) => {
                  const val = e.target.value;
                  if (!val) return;
                  if (val.startsWith('lot:')) {
                    const targetLot = project.lots.find((l) => l.id === val.slice(4));
                    if (targetLot) {
                      updateLabel(selectedLabel.id, {
                        lotId: targetLot.id,
                        anchorEnu: [...targetLot.centroidEnu] as [number, number, number],
                        offsetEnu: [0, 0, selectedLabel.offsetEnu[2] || 6],
                      });
                    }
                  } else if (val.startsWith('pt:')) {
                    const targetPt = kmlPoints.find((p) => p.id === val.slice(3));
                    if (targetPt) {
                      updateLabel(selectedLabel.id, {
                        anchorEnu: [...targetPt.enu] as [number, number, number],
                        offsetEnu: [0, 0, selectedLabel.offsetEnu[2] || 6],
                      });
                    }
                  }
                }}
                className="w-full bg-[#141821] border border-border rounded px-2 py-1 text-[11px] text-slate-200"
              >
                <option value="">Choose Lot or KML Placemark...</option>
                {project.lots.length > 0 && (
                  <optgroup label="Lots (Center)">
                    {project.lots.map((l) => (
                      <option key={l.id} value={`lot:${l.id}`}>
                        {l.name} ({l.acreage.toFixed(2)} ac)
                      </option>
                    ))}
                  </optgroup>
                )}
                {kmlPoints.length > 0 && (
                  <optgroup label="KML Text Placemarks">
                    {kmlPoints.map((pt) => (
                      <option key={pt.id} value={`pt:${pt.id}`}>
                        {pt.name}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </div>
            <div className="text-[10px] text-slate-400">
              Drag in viewport to glide across terrain · <b>Ctrl+Drag</b> = Hover Height ·{' '}
              <b>Shift+Drag</b> = Scale
            </div>
          </div>

          {/* 3D Tilt Up From Ground (Default for ALL Labels — Always Level to Horizon!) */}
          <div className="space-y-1">
            <div className="flex justify-between">
              <span className="text-slate-200 font-medium">Tilt Up From Ground</span>
              <span className="font-mono text-amber-300">
                {(selectedLabel.pitchDeg ?? (selectedLabel.mode === 'callout_underline' ? 65 : 45)).toFixed(0)}°
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={90}
              step={1}
              value={Math.max(
                0,
                Math.min(
                  90,
                  selectedLabel.pitchDeg ?? (selectedLabel.mode === 'callout_underline' ? 65 : 45)
                )
              )}
              onChange={(e) =>
                updateLabel(selectedLabel.id, { pitchDeg: parseFloat(e.target.value) })
              }
              className="w-full h-1.5"
            />
            <div className="flex justify-between text-[10px] text-slate-500">
              <span>0° Flat on Ground</span>
              <span>45° Angled</span>
              <span>90° Upright</span>
            </div>
          </div>

          {/* Cardinal Facing Direction (N / E / S / W + Face Camera + 360° Compass) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-slate-300">Facing Direction (Cardinal)</span>
              <span className="font-mono text-slate-400">
                {((((180 - selectedLabel.rotationDeg) % 360) + 360) % 360).toFixed(0)}°
              </span>
            </div>
            <div className="grid grid-cols-5 gap-1">
              {[
                { label: 'N', deg: 180, title: 'Face North' },
                { label: 'E', deg: 90, title: 'Face East' },
                { label: 'S', deg: 0, title: 'Face South' },
                { label: 'W', deg: -90, title: 'Face West' },
              ].map((card) => {
                const active = Math.abs((((selectedLabel.rotationDeg - card.deg + 180) % 360) + 360) % 360 - 180) < 3;
                return (
                  <button
                    key={card.label}
                    onClick={() => updateLabel(selectedLabel.id, { rotationDeg: card.deg })}
                    title={card.title}
                    className={`py-1 rounded text-[11px] font-semibold border transition ${
                      active
                        ? 'bg-indigo-600 border-indigo-400 text-white'
                        : 'bg-surface border-border hover:bg-slate-700 text-slate-200'
                    }`}
                  >
                    {card.label}
                  </button>
                );
              })}
              <button
                onClick={() =>
                  updateLabel(selectedLabel.id, {
                    rotationDeg: computeCameraFacingYawDeg(
                      project.cameraTrack?.frames,
                      currentFrame
                    ),
                  })
                }
                className="flex items-center justify-center gap-0.5 py-1 rounded bg-surface border border-indigo-500/40 hover:bg-indigo-500/20 text-[10px] font-semibold text-indigo-300"
                title="Aim straight at the drone camera"
              >
                <Compass className="w-3 h-3" />
                Cam
              </button>
            </div>
            <input
              type="range"
              min={-180}
              max={180}
              step={1}
              value={selectedLabel.rotationDeg}
              onChange={(e) =>
                updateLabel(selectedLabel.id, { rotationDeg: parseFloat(e.target.value) })
              }
              className="w-full h-1.5"
            />
          </div>

          <div className="space-y-1">
            <div className="flex justify-between">
              <span className="text-slate-300">Horizon Roll (0° = Level)</span>
              <span className="font-mono text-slate-400">
                {(selectedLabel.rollDeg ?? 0).toFixed(0)}°
              </span>
            </div>
            <input
              type="range"
              min={-45}
              max={45}
              step={1}
              value={selectedLabel.rollDeg ?? 0}
              onChange={(e) =>
                updateLabel(selectedLabel.id, { rollDeg: parseFloat(e.target.value) })
              }
              className="w-full h-1.5"
            />
          </div>

          {[
            { name: 'Offset East (X)', idx: 0 },
            { name: 'Offset North (Y)', idx: 1 },
            { name: 'Offset Height (Z)', idx: 2 },
          ].map((ax) => (
            <div key={ax.name} className="space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-300">{ax.name}</span>
                <span className="font-mono text-slate-400">
                  {selectedLabel.offsetEnu[ax.idx].toFixed(1)}m
                </span>
              </div>
              <input
                type="range"
                min={-60}
                max={60}
                step={0.5}
                value={selectedLabel.offsetEnu[ax.idx]}
                onChange={(e) => {
                  const next = [...selectedLabel.offsetEnu] as [number, number, number];
                  next[ax.idx] = parseFloat(e.target.value);
                  updateLabel(selectedLabel.id, { offsetEnu: next });
                }}
                className="w-full h-1.5"
              />
            </div>
          ))}

          {/* Timing Buttons */}
          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-border">
            <button
              onClick={() => updateLabelAnimation(selectedLabel.id, { inFrame: currentFrame })}
              className="py-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-200"
            >
              Set In (F{selectedLabel.animation.inFrame})
            </button>
            <button
              onClick={() => updateLabelAnimation(selectedLabel.id, { outFrame: currentFrame })}
              className="py-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-200"
            >
              Set Out (F{selectedLabel.animation.outFrame})
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
