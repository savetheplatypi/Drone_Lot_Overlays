import React, { useEffect, useState } from 'react';
import {
  Check,
  Film,
  FolderPlus,
  HelpCircle,
  Layers,
  MapPin,
  MoveRight,
  Palette,
  Sparkles,
  X,
} from 'lucide-react';
import type { KmlBin } from '@shared/schema/project.schema';
import { fileNameFromPath } from '../utils/projectBins';

export interface PendingVideoDrop {
  videoPaths: string[];
  /** Suggested bin if user dropped directly onto a specific bin */
  suggestedBinId: string | null;
  /** True on the user's very first drag-and-drop when a KML exists */
  isFirstTime: boolean;
}

interface ImportDropModalProps {
  pending: PendingVideoDrop | null;
  bins: KmlBin[];
  activeBinId: string | null;
  onCancel: () => void;
  onAssignExistingBin: (binId: string, rememberDirectDrops: boolean) => void;
  onLoadNewKml: (inheritStyleFromBinId: string | null, rememberDirectDrops: boolean) => void;
  onAssignUnassigned: (rememberDirectDrops: boolean) => void;
}

export const ImportDropModal: React.FC<ImportDropModalProps> = ({
  pending,
  bins,
  activeBinId,
  onCancel,
  onAssignExistingBin,
  onLoadNewKml,
  onAssignUnassigned,
}) => {
  const realKmlBins = bins.filter((b) => b.kmlSourcePath !== null || b.lots.length > 0);
  const defaultBinId =
    (pending?.suggestedBinId && realKmlBins.some((b) => b.id === pending.suggestedBinId)
      ? pending.suggestedBinId
      : null) ??
    (activeBinId && realKmlBins.some((b) => b.id === activeBinId) ? activeBinId : null) ??
    realKmlBins[0]?.id ??
    null;

  const [selectedBinId, setSelectedBinId] = useState<string | null>(defaultBinId);
  const [inheritStyles, setInheritStyles] = useState(true);
  const [rememberDirect, setRememberDirect] = useState(true);
  const [showWalkthrough, setShowWalkthrough] = useState(Boolean(pending?.isFirstTime));

  useEffect(() => {
    setSelectedBinId(defaultBinId);
    setShowWalkthrough(Boolean(pending?.isFirstTime));
  }, [pending, defaultBinId]);

  if (!pending) return null;

  const fileNames = pending.videoPaths.map((p) => fileNameFromPath(p));
  const selectedBin = realKmlBins.find((b) => b.id === selectedBinId) ?? realKmlBins[0] ?? null;
  const hasRealKml = realKmlBins.length > 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4 backdrop-blur-[1px]"
      onClick={onCancel}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-xl bg-[#161a22] border border-border shadow-2xl overflow-hidden text-xs"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-[#12151c]">
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 rounded-md bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center">
              <Film className="w-3.5 h-3.5 text-emerald-300" />
            </div>
            <div>
              <div className="text-sm font-semibold text-white leading-tight">
                Import {fileNames.length === 1 ? 'Drone Clip' : `${fileNames.length} Drone Clips`}
              </div>
              <div className="text-[10px] text-slate-400">
                {hasRealKml
                  ? 'Choose whether to group with an existing KML bin or load a new KML'
                  : 'Attach a KML/KMZ lot boundary file now or drop clips into Unassigned'}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowWalkthrough((v) => !v)}
              className={`p-1 rounded transition ${
                showWalkthrough
                  ? 'bg-sky-500/20 text-sky-300'
                  : 'text-slate-400 hover:text-white'
              }`}
              title="Toggle quick walkthrough of KML Media Bins"
            >
              <HelpCircle className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="p-1 text-slate-400 hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-4 space-y-3.5">
          {/* Dropped Clip Pills */}
          <div className="flex flex-wrap gap-1.5 p-2.5 rounded-lg bg-[#101319] border border-slate-800">
            {fileNames.slice(0, 4).map((name, idx) => (
              <span
                key={`${name}_${idx}`}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-surface border border-border text-[11px] font-mono text-slate-200 max-w-[200px] truncate"
                title={pending.videoPaths[idx]}
              >
                <Film className="w-3 h-3 text-sky-400 shrink-0" />
                <span className="truncate">{name}</span>
              </span>
            ))}
            {fileNames.length > 4 && (
              <span className="px-2 py-0.5 rounded bg-slate-800 text-[11px] text-slate-300 font-medium">
                +{fileNames.length - 4} more
              </span>
            )}
          </div>

          {/* First-Time Mini-Walkthrough */}
          {showWalkthrough && (
            <div className="p-3 rounded-lg bg-sky-500/10 border border-sky-400/35 space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-sky-200">
                <Sparkles className="w-3.5 h-3.5 text-sky-300" />
                Quick Guide: How KML Media Bins Work
              </div>
              <ul className="space-y-1.5 text-[11px] text-slate-300 leading-snug">
                <li className="flex items-start gap-2">
                  <Layers className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  <span>
                    <b className="text-slate-100">Grouped by KML:</b> Every clip in the same KML bin
                    shares your lot &amp; label styling while keeping independent 3D tracking,
                    alignment, work range, In/Out timing, and layer visibility.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <MoveRight className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                  <span>
                    <b className="text-slate-100">Direct Drag &amp; Drop:</b> Drop clips right onto
                    any KML bin to add them, drop a <code className="text-amber-200">.kmz/.kml</code>{' '}
                    to create a new bin, or drag clips between bins to reassign.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <Palette className="w-3.5 h-3.5 text-indigo-400 shrink-0 mt-0.5" />
                  <span>
                    <b className="text-slate-100">Keep Styles Across KMLs:</b> Load multiple KMLs in
                    one project and inherit or Copy/Paste styles seamlessly between them.
                  </span>
                </li>
              </ul>
            </div>
          )}

          {/* Assignment Choices */}
          {hasRealKml ? (
            <div className="space-y-2.5">
              <div className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                Add to Existing KML Bin
              </div>
              <div className="space-y-1.5 max-h-36 overflow-y-auto pr-0.5">
                {realKmlBins.map((bin) => {
                  const isSel = selectedBin?.id === bin.id;
                  return (
                    <button
                      key={bin.id}
                      type="button"
                      onClick={() => setSelectedBinId(bin.id)}
                      className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg border text-left transition ${
                        isSel
                          ? 'bg-emerald-500/15 border-emerald-400/65 text-white'
                          : 'bg-surface border-border text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <MapPin
                          className={`w-3.5 h-3.5 shrink-0 ${
                            isSel ? 'text-emerald-300' : 'text-slate-400'
                          }`}
                        />
                        <div className="min-w-0">
                          <div className="font-semibold truncate">{bin.name}</div>
                          <div className="text-[10px] text-slate-400">
                            {bin.lots.length} lot{bin.lots.length === 1 ? '' : 's'} ·{' '}
                            {bin.labels.length} label{bin.labels.length === 1 ? '' : 's'} ·{' '}
                            {bin.clips.length} clip{bin.clips.length === 1 ? '' : 's'}
                          </div>
                        </div>
                      </div>
                      {isSel && <Check className="w-4 h-4 text-emerald-300 shrink-0" />}
                    </button>
                  );
                })}
              </div>

              {/* New KML Style Match Toggle */}
              {selectedBin && (
                <label className="flex items-center gap-2 px-2.5 py-1.5 rounded bg-surface/60 border border-border/70 cursor-pointer text-[11px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={inheritStyles}
                    onChange={(e) => setInheritStyles(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  <span>
                    If loading a new KML, match lot &amp; label styles from{' '}
                    <b className="text-slate-100">{selectedBin.name}</b>
                  </span>
                </label>
              )}

              {/* Remember direct bin drops toggle */}
              {pending.isFirstTime && (
                <label className="flex items-center gap-2 px-2.5 py-1 text-[11px] text-slate-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rememberDirect}
                    onChange={(e) => setRememberDirect(e.target.checked)}
                    className="accent-sky-500"
                  />
                  <span>Don&apos;t prompt next time when dropping directly onto a KML bin</span>
                </label>
              )}
            </div>
          ) : (
            <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-400/35 text-[11px] text-amber-100/90 leading-relaxed">
              No KML/KMZ lot file is loaded yet. You can pick a KML now so these clips auto-align
              immediately, or drop them into <b>Unassigned Clips</b> and add a KML anytime.
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-t border-border bg-[#12151c]">
          <button
            type="button"
            onClick={onCancel}
            className="px-3 py-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-300"
          >
            Cancel
          </button>

          <div className="flex items-center gap-2">
            {hasRealKml ? (
              <>
                <button
                  type="button"
                  onClick={() =>
                    onLoadNewKml(inheritStyles ? selectedBin?.id ?? null : null, rememberDirect)
                  }
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-surface border border-amber-500/50 hover:bg-amber-500/20 text-amber-200 font-medium"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  Load New KML…
                </button>
                <button
                  type="button"
                  disabled={!selectedBin}
                  onClick={() =>
                    selectedBin && onAssignExistingBin(selectedBin.id, rememberDirect)
                  }
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold disabled:opacity-40"
                >
                  <Check className="w-3.5 h-3.5" />
                  Use {selectedBin?.name ?? 'Current KML'}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onAssignUnassigned(rememberDirect)}
                  className="px-3 py-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-200 font-medium"
                >
                  Add to Unassigned
                </button>
                <button
                  type="button"
                  onClick={() => onLoadNewKml(null, rememberDirect)}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold"
                >
                  <MapPin className="w-3.5 h-3.5" />
                  Load KML / KMZ…
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
