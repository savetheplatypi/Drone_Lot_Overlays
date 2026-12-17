import React from 'react';
import * as THREE from 'three';
import { Compass, Copy, Plus, Trash2, Type, Upload } from 'lucide-react';
import type {
  AnimatedLabel,
  LabelAnimationPreset,
  LabelMode,
} from '@shared/schema/project.schema';
import { useProjectStore } from '../store/projectStore';

/**
 * Compute the exact world-Z yaw angle (degrees) so a 3D Ground Text label faces
 * the drone camera horizontally and stays 100% level as you tilt it up from the ground.
 */
function computeCameraFacingYawDeg(
  frames: Array<{ frameIndex: number; quaternionEnu: [number, number, number, number] }> | undefined,
  currentFrame: number
): number {
  if (!frames || frames.length === 0) return 0;
  let best = frames[0];
  let bestDiff = Math.abs(best.frameIndex - currentFrame);
  for (let i = 1; i < frames.length; i++) {
    const d = Math.abs(frames[i].frameIndex - currentFrame);
    if (d < bestDiff) {
      best = frames[i];
      bestDiff = d;
    }
  }
  const q = new THREE.Quaternion(
    best.quaternionEnu[0],
    best.quaternionEnu[1],
    best.quaternionEnu[2],
    best.quaternionEnu[3]
  );
  // Three.js camera looks down local -Z; transform to world ENU (+X East, +Y North, +Z Up)
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
  if (fwd.x * fwd.x + fwd.y * fwd.y < 1e-6) return 0;
  return Math.round(THREE.MathUtils.radToDeg(Math.atan2(-fwd.x, fwd.y)));
}

export const LabelInspector: React.FC = () => {
  const {
    project,
    selectedLotId,
    selectedLabelId,
    currentFrame,
    trimStartFrame,
    trimEndFrame,
    availableFonts,
    selectLabel,
    addLabel,
    duplicateLabel,
    updateLabel,
    updateLabelAnimation,
    removeLabel,
    addAvailableFont,
  } = useProjectStore();

  const selectedLot = project.lots.find((l) => l.id === selectedLotId) ?? project.lots[0] ?? null;
  const selectedLabel =
    project.labels.find((lb) => lb.id === selectedLabelId) ?? project.labels[0] ?? null;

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
          : 'Homesite 901';

    const facingYaw = computeCameraFacingYawDeg(project.cameraTrack?.frames, currentFrame);

    const newLabel: AnimatedLabel = {
      id: `lbl_${Date.now().toString(36)}`,
      lotId: selectedLot?.id ?? null,
      text: defaultText,
      mode,
      anchorEnu: anchor,
      offsetEnu: [0, 0, mode === 'callout_underline' ? 6 : 5],
      rotationDeg: facingYaw,
      pitchDeg: mode === 'callout_underline' ? 65 : 45,
      rollDeg: 0,
      scale: 1.0,
      fontFamily: 'Georgia',
      fontWeight: 500,
      fontItalic: mode === 'ground_plane_3d',
      fontSize: 42,
      fontColor: '#FFFFFF',
      accentColor: '#0B2E22', // Deep forest underline matching Yellowstone Club aesthetic
      dotColor: '#FFFFFF',
      animation: {
        inFrame: trimStartFrame,
        outFrame: trimEndFrame,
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

      {/* Labels List */}
      <div className="space-y-1">
        <div className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold flex items-center gap-1.5">
          <Type className="w-3.5 h-3.5" />
          Animated Labels ({project.labels.length})
        </div>
        {project.labels.length === 0 ? (
          <p className="text-[11px] text-slate-400 py-2">
            Add an underlined <b>Callout Label</b> (e.g. &ldquo;Homesite 901&rdquo;) or{' '}
            <b>3D Ground Text</b> (e.g. &ldquo;7.16 ACRES&rdquo;) laid directly onto the slope.
          </p>
        ) : (
          project.labels.map((lb) => (
            <div
              key={lb.id}
              onClick={() => selectLabel(lb.id)}
              className={`flex items-center justify-between px-2.5 py-2 rounded cursor-pointer border ${
                selectedLabel?.id === lb.id
                  ? 'bg-red-500/15 border-red-500/50 text-white'
                  : 'bg-surface border-border text-slate-300 hover:bg-slate-800'
              }`}
            >
              <div className="truncate">
                <div className="font-medium truncate">{lb.text}</div>
                <div className="text-[10px] text-slate-400">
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
                    removeLabel(lb.id);
                  }}
                  title="Delete label"
                  className="p-1 text-slate-500 hover:text-red-400"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Selected Label Inspector */}
      {selectedLabel && (
        <div className="pt-3 border-t border-border space-y-3">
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

          {/* Scale, Rotation, and 3D Offset */}
          <div className="space-y-1">
            <div className="flex justify-between">
              <span className="text-slate-300">Scale</span>
              <span className="font-mono text-slate-400">
                {(selectedLabel.scale * 100).toFixed(0)}%
              </span>
            </div>
            <input
              type="range"
              min={0.3}
              max={3.0}
              step={0.05}
              value={selectedLabel.scale}
              onChange={(e) => updateLabel(selectedLabel.id, { scale: parseFloat(e.target.value) })}
              className="w-full h-1.5"
            />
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
