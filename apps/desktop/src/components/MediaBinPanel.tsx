import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  Film,
  FolderOpen,
  FolderPlus,
  Loader2,
  MapPin,
  Palette,
  Pencil,
  Plus,
  Scissors,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { KmlBin, ProjectClip } from '@shared/schema/project.schema';
import { useProjectStore } from '../store/projectStore';

type BinContextTarget =
  | { kind: 'clip'; bin: KmlBin; clip: ProjectClip }
  | { kind: 'bin'; bin: KmlBin };

type BinContextMenu = BinContextTarget & { x: number; y: number };

const VIDEO_EXT_RE = /\.(mp4|mov|mkv|avi|m4v)$/i;
const KML_EXT_RE = /\.(kml|kmz)$/i;

export function extractDroppedPaths(dataTransfer: DataTransfer): {
  videoPaths: string[];
  kmlPaths: string[];
} {
  const videoPaths: string[] = [];
  const kmlPaths: string[] = [];
  const files = Array.from(dataTransfer.files ?? []);
  for (const file of files) {
    let fullPath = '';
    try {
      fullPath = window.lotDesktop?.getPathForFile?.(file) ?? '';
    } catch {
      fullPath = '';
    }
    if (!fullPath) {
      // Fallback for older Electron environments
      fullPath = (file as unknown as { path?: string }).path ?? '';
    }
    if (!fullPath) continue;
    if (KML_EXT_RE.test(fullPath)) {
      kmlPaths.push(fullPath);
    } else if (VIDEO_EXT_RE.test(fullPath)) {
      videoPaths.push(fullPath);
    }
  }
  return { videoPaths, kmlPaths };
}

interface MediaBinPanelProps {
  width: number;
  engineOnline: boolean;
  onImportVideos: (
    targetBinId: string | null,
    videoPaths: string[],
    droppedDirectlyOnBin: boolean
  ) => void;
  onImportKmlPaths: (kmlPaths: string[], accompanyingVideoPaths?: string[]) => void;
  onBrowseVideos: (targetBinId?: string | null) => void;
  onBrowseKml: () => void;
  onSelectClip: (binId: string, clipId: string) => void;
  onClipMoved: (clipId: string, fromBinId: string, toBinId: string) => void;
  onExportSelected: () => void;
}

export const MediaBinPanel: React.FC<MediaBinPanelProps> = ({
  width,
  engineOnline,
  onImportVideos,
  onImportKmlPaths,
  onBrowseVideos,
  onBrowseKml,
  onSelectClip,
  onClipMoved,
  onExportSelected,
}) => {
  const {
    project,
    clipRuntime,
    selectedClipIds,
    setSelectedClipIds,
    selectBin,
    removeClip,
    removeClips,
    removeKmlBin,
    renameKmlBin,
    applyBinStylesToBin,
  } = useProjectStore();

  const bins = project.kmlBins ?? [];
  const activeBinId = project.activeBinId ?? null;
  const activeClipId = project.activeClipId ?? null;
  const realKmlBins = bins.filter((b) => b.kmlSourcePath !== null || b.lots.length > 0);

  const allOrderedClips: Array<{ binId: string; clipId: string }> = [];
  for (const b of bins) {
    for (const c of b.clips) {
      allOrderedClips.push({ binId: b.id, clipId: c.id });
    }
  }
  const allClipIdSet = new Set(allOrderedClips.map((x) => x.clipId));
  const validSelectedClipIds = selectedClipIds.filter((id) => allClipIdSet.has(id));
  const multiSelectedCount = validSelectedClipIds.length;

  const [anchorClipId, setAnchorClipId] = useState<string | null>(activeClipId);
  const [collapsedBins, setCollapsedBins] = useState<Record<string, boolean>>({});
  const [dragOverBinId, setDragOverBinId] = useState<string | null>(null);
  const [dragOverPanel, setDragOverPanel] = useState(false);
  const [editingBinId, setEditingBinId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [styleMenuBinId, setStyleMenuBinId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<BinContextMenu | null>(null);

  const isMac =
    window.lotDesktop?.platform === 'darwin' ||
    (typeof navigator !== 'undefined' && /mac/i.test(navigator.platform));
  const revealLabel = isMac ? 'Reveal in Finder' : 'Reveal in Explorer';

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  const openContextMenu = (e: React.MouseEvent, menu: BinContextTarget) => {
    e.preventDefault();
    e.stopPropagation();
    const x = Math.min(e.clientX, Math.max(8, window.innerWidth - 210));
    const y = Math.min(e.clientY, Math.max(8, window.innerHeight - 160));
    setContextMenu({ ...menu, x, y });
  };

  const toggleCollapse = (binId: string) => {
    setCollapsedBins((prev) => ({ ...prev, [binId]: !prev[binId] }));
  };

  const commitRename = () => {
    if (editingBinId && editingName.trim()) {
      renameKmlBin(editingBinId, editingName.trim());
    }
    setEditingBinId(null);
    setEditingName('');
  };

  const handlePanelDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = e.dataTransfer.types.includes('application/x-dlo-clip')
      ? 'move'
      : 'copy';
    setDragOverPanel(true);
  };

  const handlePanelDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragOverPanel(false);
    setDragOverBinId(null);
  };

  const handleDropOnTarget = (e: React.DragEvent, targetBinId: string | null) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverPanel(false);
    setDragOverBinId(null);

    // 1. Check internal clip drag between KML bins (supports single or multi-selected clips!)
    const internalRaw = e.dataTransfer.getData('application/x-dlo-clip');
    if (internalRaw) {
      try {
        const parsed = JSON.parse(internalRaw) as
          | { items: Array<{ clipId: string; fromBinId: string }> }
          | { clipId: string; fromBinId: string };
        const items = 'items' in parsed ? parsed.items : [parsed];
        if (targetBinId) {
          for (const item of items) {
            if (item.clipId && item.fromBinId && item.fromBinId !== targetBinId) {
              onClipMoved(item.clipId, item.fromBinId, targetBinId);
            }
          }
        }
      } catch {
        // Ignore malformed drag payload
      }
      return;
    }

    if (!engineOnline) return;

    // 2. External Explorer / Finder file drop
    const { videoPaths, kmlPaths } = extractDroppedPaths(e.dataTransfer);
    if (kmlPaths.length > 0) {
      onImportKmlPaths(kmlPaths, videoPaths);
    } else if (videoPaths.length > 0) {
      onImportVideos(targetBinId, videoPaths, targetBinId !== null);
    }
  };

  // Detect any background clip currently being processed (not the active clip)
  const bgActiveClip = (() => {
    for (const b of bins) {
      for (const c of b.clips) {
        if (c.id === activeClipId) continue;
        const rt = clipRuntime[c.id];
        if (rt && (rt.phase === 'probing' || rt.phase === 'proxying' || rt.phase === 'tracking')) {
          return { clip: c, rt };
        }
      }
    }
    return null;
  })();

  const handleClipClick = (e: React.MouseEvent, binId: string, clipId: string) => {
    if (e.shiftKey) {
      e.preventDefault();
      const orderedIds = allOrderedClips.map((x) => x.clipId);
      const base =
        anchorClipId && orderedIds.includes(anchorClipId)
          ? anchorClipId
          : activeClipId && orderedIds.includes(activeClipId)
            ? activeClipId
            : clipId;
      const i0 = orderedIds.indexOf(base);
      const i1 = orderedIds.indexOf(clipId);
      if (i0 >= 0 && i1 >= 0) {
        const [lo, hi] = i0 <= i1 ? [i0, i1] : [i1, i0];
        setSelectedClipIds(orderedIds.slice(lo, hi + 1));
        return;
      }
    }

    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const baseList =
        validSelectedClipIds.length > 0
          ? validSelectedClipIds
          : activeClipId && allClipIdSet.has(activeClipId)
            ? [activeClipId]
            : [];
      const next = baseList.includes(clipId)
        ? baseList.filter((id) => id !== clipId)
        : [...baseList, clipId];
      setSelectedClipIds(next.length > 0 ? next : [clipId]);
      setAnchorClipId(clipId);
      return;
    }

    setAnchorClipId(clipId);
    onSelectClip(binId, clipId);
  };

  const renderClipCard = (bin: KmlBin, clip: ProjectClip) => {
    const isActive = bin.id === activeBinId && clip.id === activeClipId;
    const isMultiSelected =
      multiSelectedCount > 1 && validSelectedClipIds.includes(clip.id);
    const rt = clipRuntime[clip.id];
    const isTracked = Boolean(clip.cameraTrack && clip.cameraTrack.frames.length > 0);
    const isBusy =
      rt && (rt.phase === 'probing' || rt.phase === 'proxying' || rt.phase === 'tracking');
    const meta = clip.sourceVideo;
    const maxF = meta ? Math.max(1, meta.frameCount - 1) : 300;
    const hasTrimmedWorkRange =
      Boolean(meta) && (clip.trimStartFrame > 0 || clip.trimEndFrame < maxF);

    return (
      <div
        key={clip.id}
        draggable
        onDragStart={(e) => {
          const dragItems =
            isMultiSelected
              ? allOrderedClips
                  .filter((x) => validSelectedClipIds.includes(x.clipId))
                  .map((x) => ({ clipId: x.clipId, fromBinId: x.binId }))
              : [{ clipId: clip.id, fromBinId: bin.id }];
          e.dataTransfer.setData(
            'application/x-dlo-clip',
            JSON.stringify({ items: dragItems })
          );
          e.dataTransfer.effectAllowed = 'move';
        }}
        onClick={(e) => handleClipClick(e, bin.id, clip.id)}
        onContextMenu={(e) => openContextMenu(e, { kind: 'clip', bin, clip })}
        title={`${clip.name}${meta ? ` (${meta.width}×${meta.height} · ${meta.fps.toFixed(1)}fps)` : ''}\nClick to open · Shift/Ctrl+Click to multi-select for Batch Export · Right-click for options`}
        className={`group flex items-center gap-2 p-1.5 rounded-md border cursor-pointer transition select-none ${
          isMultiSelected
            ? isActive
              ? 'bg-sky-500/20 border-sky-400 ring-1 ring-red-400/70 text-white shadow-sm'
              : 'bg-sky-500/15 border-sky-400/75 text-white shadow-sm'
            : isActive
              ? 'bg-red-500/15 border-red-500/65 text-white shadow-sm'
              : 'bg-[#171b24] border-slate-800/90 text-slate-300 hover:bg-[#1e2431] hover:border-slate-700'
        }`}
      >
        {/* 16:9 Thumbnail + Live Status Overlay */}
        <div className="relative w-14 h-8 rounded overflow-hidden bg-black border border-slate-700/80 shrink-0 flex items-center justify-center">
          {rt?.thumbnailUrl ? (
            <img
              src={rt.thumbnailUrl}
              alt={clip.name}
              className="w-full h-full object-cover pointer-events-none"
            />
          ) : (
            <Film className="w-3.5 h-3.5 text-slate-600" />
          )}

          {isMultiSelected && (
            <div className="absolute top-0.5 left-0.5 w-3.5 h-3.5 rounded-sm bg-sky-500 border border-white/80 flex items-center justify-center shadow">
              <Check className="w-2.5 h-2.5 text-white stroke-[3]" />
            </div>
          )}

          {isBusy ? (
            <div className="absolute inset-0 bg-black/65 flex flex-col items-center justify-center">
              <Loader2 className="w-3 h-3 text-sky-300 animate-spin" />
              {rt.progress > 0 && (
                <span className="text-[8px] font-mono text-sky-200 leading-none mt-0.5">
                  {Math.round(rt.progress * 100)}%
                </span>
              )}
            </div>
          ) : rt?.phase === 'error' ? (
            <div
              className="absolute bottom-0.5 right-0.5 bg-black/80 rounded-full p-0.5"
              title={rt.error || rt.message}
            >
              <AlertTriangle className="w-2.5 h-2.5 text-red-400" />
            </div>
          ) : isTracked ? (
            <div
              className="absolute bottom-0.5 right-0.5 bg-black/75 rounded-full"
              title="3D Tracked & Geo-Aligned"
            >
              <CheckCircle2 className="w-3 h-3 text-emerald-400" />
            </div>
          ) : null}

          {isBusy && rt.progress > 0 && (
            <div className="absolute bottom-0 inset-x-0 h-0.5 bg-slate-800">
              <div
                style={{ width: `${Math.round(rt.progress * 100)}%` }}
                className="h-full bg-sky-400 transition-all duration-200"
              />
            </div>
          )}
        </div>

        {/* Clip Info */}
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-medium truncate leading-tight">{clip.name}</div>
          <div className="flex items-center gap-1.5 mt-0.5 text-[9.5px] text-slate-400 font-mono">
            {meta ? (
              <span>
                {meta.durationSec.toFixed(1)}s · {Math.round(meta.fps)}p
              </span>
            ) : (
              <span>{rt?.message || 'Loading...'}</span>
            )}
            {hasTrimmedWorkRange && (
              <span
                title={`Work Range F${clip.trimStartFrame}–F${clip.trimEndFrame}`}
                className="inline-flex items-center text-amber-300"
              >
                <Scissors className="w-2.5 h-2.5" />
              </span>
            )}
          </div>
          {isBusy && (
            <div className="text-[9px] text-sky-300 truncate leading-tight mt-0.5">
              {rt.phase === 'proxying'
                ? `Proxy ${Math.round(rt.progress * 100)}%`
                : rt.phase === 'tracking'
                  ? `Aligning ${Math.round(rt.progress * 100)}%`
                  : 'Probing...'}
            </div>
          )}
        </div>

        {/* Hover Delete Clip Button */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            removeClip(bin.id, clip.id);
          }}
          title="Remove clip from bin (Ctrl+Z to undo)"
          className="opacity-0 group-hover:opacity-100 p-1 rounded text-slate-500 hover:text-red-400 hover:bg-red-500/10 transition shrink-0"
        >
          <Trash2 className="w-3 h-3" />
        </button>
      </div>
    );
  };

  return (
    <aside
      style={{ width }}
      onDragOver={handlePanelDragOver}
      onDragLeave={handlePanelDragLeave}
      onDrop={(e) => handleDropOnTarget(e, null)}
      className={`bg-[#12151c] border-r border-border flex flex-col shrink-0 overflow-hidden transition-colors ${
        dragOverPanel && !dragOverBinId ? 'ring-2 ring-inset ring-sky-400/70 bg-sky-950/20' : ''
      }`}
    >
      {/* Panel Header */}
      <div className="flex items-center justify-between px-2.5 py-2 border-b border-border bg-[#14171d] shrink-0">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
          <FolderOpen className="w-3.5 h-3.5 text-emerald-400" />
          Media Bins
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={!engineOnline}
            onClick={onBrowseKml}
            title="Add a new KML / KMZ bin to this project"
            className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-surface border border-emerald-500/35 hover:bg-emerald-500/20 text-[10px] font-medium text-emerald-200 disabled:opacity-40"
          >
            <FolderPlus className="w-3 h-3" />
            KML
          </button>
          <button
            type="button"
            disabled={!engineOnline}
            onClick={() => onBrowseVideos(activeBinId)}
            title="Import one or more drone video clips"
            className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-surface border border-sky-500/35 hover:bg-sky-500/20 text-[10px] font-medium text-sky-200 disabled:opacity-40"
          >
            <Plus className="w-3 h-3" />
            Clips
          </button>
        </div>
      </div>

      {/* Multi-Select Batch Action Strip (appears when 2+ clips are Shift/Ctrl-selected) */}
      {multiSelectedCount > 1 && (
        <div className="px-2 py-1.5 border-b border-sky-500/35 bg-sky-500/10 flex items-center justify-between gap-1 shrink-0 text-[10px]">
          <span className="font-semibold text-sky-200 truncate">
            {multiSelectedCount} clips selected
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onExportSelected}
              title={`Queue ${multiSelectedCount} selected clips for Batch Export`}
              className="flex items-center gap-1 px-2 py-0.5 rounded bg-red-600 hover:bg-red-500 text-white font-semibold"
            >
              <Download className="w-2.5 h-2.5" />
              Export ({multiSelectedCount})
            </button>
            <button
              type="button"
              onClick={() => removeClips(validSelectedClipIds)}
              title={`Remove ${multiSelectedCount} selected clips (Ctrl+Z to undo)`}
              className="p-1 rounded bg-red-500/15 border border-red-500/35 hover:bg-red-500/30 text-red-200"
            >
              <Trash2 className="w-2.5 h-2.5" />
            </button>
            <button
              type="button"
              onClick={() => setSelectedClipIds(activeClipId ? [activeClipId] : [])}
              title="Clear multi-selection"
              className="p-1 rounded text-slate-400 hover:text-white"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        </div>
      )}

      {/* Bin Tree List */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2">
        {bins.length === 0 ? (
          <div className="h-full min-h-[220px] flex flex-col items-center justify-center text-center p-4 rounded-lg border border-dashed border-slate-700/90 bg-[#151922]/70 space-y-3">
            <div className="w-10 h-10 rounded-full bg-emerald-500/15 border border-emerald-400/35 flex items-center justify-center">
              <Upload className="w-4 h-4 text-emerald-300" />
            </div>
            <div className="space-y-1">
              <div className="text-xs font-semibold text-slate-200">
                Drop Clips or KML / KMZ
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Drag drone videos and KML lot files straight from Explorer or Finder. Clips are
                grouped by KML so styles stay synced across shots.
              </p>
            </div>
            <div className="flex flex-col w-full gap-1.5 pt-1">
              <button
                type="button"
                disabled={!engineOnline}
                onClick={onBrowseKml}
                className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded bg-emerald-600/20 border border-emerald-500/45 hover:bg-emerald-600/35 text-emerald-200 text-[11px] font-medium disabled:opacity-40"
              >
                <MapPin className="w-3.5 h-3.5" />
                Add KML / KMZ Bin
              </button>
              <button
                type="button"
                disabled={!engineOnline}
                onClick={() => onBrowseVideos(null)}
                className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-200 text-[11px] font-medium disabled:opacity-40"
              >
                <Film className="w-3.5 h-3.5 text-sky-400" />
                Import Drone Clips
              </button>
            </div>
          </div>
        ) : (
          bins.map((bin) => {
            const isCollapsed = Boolean(collapsedBins[bin.id]);
            const isBinActive = bin.id === activeBinId;
            const isUnassigned = bin.kmlSourcePath === null && bin.lots.length === 0;
            const isDragHover = dragOverBinId === bin.id;
            const otherRealBins = realKmlBins.filter((b) => b.id !== bin.id);

            return (
              <div
                key={bin.id}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = e.dataTransfer.types.includes(
                    'application/x-dlo-clip'
                  )
                    ? 'move'
                    : 'copy';
                  setDragOverBinId(bin.id);
                  setDragOverPanel(false);
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                  if (dragOverBinId === bin.id) setDragOverBinId(null);
                }}
                onDrop={(e) => handleDropOnTarget(e, bin.id)}
                className={`rounded-lg border transition overflow-visible ${
                  isDragHover
                    ? 'border-emerald-400 bg-emerald-500/15 ring-2 ring-emerald-400/40'
                    : isBinActive
                      ? 'border-slate-600/90 bg-[#151923]'
                      : 'border-slate-800/90 bg-[#131720]'
                }`}
              >
                {/* Bin Folder Header */}
                <div
                  onClick={() => selectBin(bin.id)}
                  onContextMenu={(e) => openContextMenu(e, { kind: 'bin', bin })}
                  className={`group/bin flex items-center justify-between gap-1 px-2 py-1.5 rounded-t-lg cursor-pointer select-none ${
                    isBinActive ? 'bg-[#1b2130]' : 'hover:bg-[#191e2a]'
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleCollapse(bin.id);
                      }}
                      className="p-0.5 text-slate-400 hover:text-white shrink-0"
                    >
                      {isCollapsed ? (
                        <ChevronRight className="w-3 h-3" />
                      ) : (
                        <ChevronDown className="w-3 h-3" />
                      )}
                    </button>
                    {isUnassigned ? (
                      <FolderOpen className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    ) : (
                      <MapPin className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    )}

                    {editingBinId === bin.id ? (
                      <input
                        autoFocus
                        value={editingName}
                        onFocus={(e) => e.currentTarget.select()}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setEditingName(e.target.value)}
                        onBlur={commitRename}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitRename();
                          if (e.key === 'Escape') setEditingBinId(null);
                        }}
                        className="w-full px-1 py-0.5 text-[11px] rounded bg-[#0e1117] border border-sky-400 text-white outline-none"
                      />
                    ) : (
                      <span
                        onClick={(e) => {
                          e.stopPropagation();
                          selectBin(bin.id);
                          setEditingBinId(bin.id);
                          setEditingName(bin.name);
                        }}
                        title={`${bin.name}${bin.kmlSourcePath ? `\n${bin.kmlSourcePath}` : ''}\nClick name to rename`}
                        className="text-[11px] font-semibold text-slate-100 truncate cursor-text hover:text-white hover:underline decoration-dotted decoration-slate-400/80 underline-offset-2"
                      >
                        {bin.name}
                      </span>
                    )}
                  </div>

                  {/* Bin Badges & Quick Actions */}
                  <div className="flex items-center gap-0.5 shrink-0 relative">
                    <span className="px-1.5 py-0.2 rounded bg-slate-800/90 text-[9.5px] font-mono text-slate-400 mr-0.5">
                      {bin.clips.length}
                    </span>

                    {!isUnassigned && otherRealBins.length > 0 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (otherRealBins.length === 1) {
                            applyBinStylesToBin(otherRealBins[0].id, bin.id);
                          } else {
                            setStyleMenuBinId((cur) => (cur === bin.id ? null : bin.id));
                          }
                        }}
                        title={
                          otherRealBins.length === 1
                            ? `Copy lot & label styles from "${otherRealBins[0].name}" onto this bin`
                            : 'Match lot & label styles from another KML bin'
                        }
                        className="p-1 rounded text-slate-400 hover:text-amber-300 hover:bg-amber-500/15"
                      >
                        <Palette className="w-3 h-3" />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditingBinId(bin.id);
                        setEditingName(bin.name);
                      }}
                      title="Rename bin (or double-click name / right-click)"
                      className="opacity-0 group-hover/bin:opacity-100 p-1 rounded text-slate-400 hover:text-white hover:bg-slate-700/60 transition"
                    >
                      <Pencil className="w-2.5 h-2.5" />
                    </button>

                    <button
                      type="button"
                      disabled={!engineOnline}
                      onClick={(e) => {
                        e.stopPropagation();
                        onBrowseVideos(bin.id);
                      }}
                      title={`Add drone video clips to "${bin.name}"`}
                      className="p-1 rounded text-slate-400 hover:text-sky-300 hover:bg-sky-500/15 disabled:opacity-40"
                    >
                      <Plus className="w-3 h-3" />
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (
                          bin.clips.length > 0 &&
                          !window.confirm(
                            `Remove KML bin "${bin.name}" and its ${bin.clips.length} clip(s) from this project? (You can Undo with Ctrl+Z)`
                          )
                        ) {
                          return;
                        }
                        removeKmlBin(bin.id);
                      }}
                      title="Remove KML bin (Ctrl+Z to undo)"
                      className="p-1 rounded text-slate-500 hover:text-red-400 hover:bg-red-500/10"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>

                    {/* Multi-bin style source picker popover */}
                    {styleMenuBinId === bin.id && otherRealBins.length > 1 && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="absolute right-0 top-6 z-40 w-48 rounded-lg bg-[#161a22] border border-slate-600 shadow-xl p-1.5 space-y-1"
                      >
                        <div className="px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                          Copy Styles From:
                        </div>
                        {otherRealBins.map((src) => (
                          <button
                            key={src.id}
                            type="button"
                            onClick={() => {
                              applyBinStylesToBin(src.id, bin.id);
                              setStyleMenuBinId(null);
                            }}
                            className="w-full text-left px-2 py-1 rounded text-[11px] text-slate-200 hover:bg-amber-500/20 hover:text-amber-100 truncate"
                          >
                            {src.name}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Bin Sub-meta Strip */}
                {!isCollapsed && (
                  <div className="px-2 pb-2 pt-1 space-y-1.5">
                    {!isUnassigned && (
                      <div className="flex items-center justify-between text-[10px] text-slate-400 px-0.5">
                        <span>
                          {bin.lots.length} lot{bin.lots.length === 1 ? '' : 's'} ·{' '}
                          {bin.labels.length} label{bin.labels.length === 1 ? '' : 's'}
                        </span>
                      </div>
                    )}

                    {bin.clips.length === 0 ? (
                      <div
                        onClick={() => engineOnline && onBrowseVideos(bin.id)}
                        className="py-3 px-2 rounded border border-dashed border-slate-700/80 hover:border-sky-400/50 text-center text-[10.5px] text-slate-400 hover:text-slate-200 cursor-pointer transition"
                      >
                        Drop drone clips here or click to browse
                      </div>
                    ) : (
                      <div className="space-y-1">
                        {bin.clips.map((clip) => renderClipCard(bin, clip))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Background Queue Live Status Footer */}
      {bgActiveClip && (
        <div className="px-2.5 py-1.5 border-t border-border bg-[#141821] text-[10px] text-sky-200 flex items-center gap-1.5 shrink-0">
          <Sparkles className="w-3 h-3 text-sky-400 animate-pulse shrink-0" />
          <span className="truncate flex-1">
            Queue: {bgActiveClip.clip.name} (
            {bgActiveClip.rt.phase === 'proxying'
              ? `Proxy ${Math.round(bgActiveClip.rt.progress * 100)}%`
              : bgActiveClip.rt.phase === 'tracking'
                ? `Align ${Math.round(bgActiveClip.rt.progress * 100)}%`
                : 'Probing...'}
            )
          </span>
        </div>
      )}

      {/* Right-Click Context Menu for Clips & KML Bins */}
      {contextMenu && (
        <div
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onPointerDown={(e) => e.stopPropagation()}
          className="fixed z-50 w-48 rounded-lg bg-[#181c26] border border-slate-600/90 shadow-2xl py-1 text-xs text-slate-200 select-none"
        >
          {contextMenu.kind === 'clip' ? (
            <>
              {multiSelectedCount > 1 && validSelectedClipIds.includes(contextMenu.clip.id) ? (
                <button
                  type="button"
                  onClick={() => {
                    setContextMenu(null);
                    onExportSelected();
                  }}
                  className="w-full px-3 py-1.5 text-left hover:bg-red-500/20 text-red-200 hover:text-white flex items-center gap-2 font-medium"
                >
                  <Download className="w-3.5 h-3.5 text-red-400 shrink-0" />
                  Export Selected ({multiSelectedCount})…
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    onSelectClip(contextMenu.bin.id, contextMenu.clip.id);
                    setContextMenu(null);
                    onExportSelected();
                  }}
                  className="w-full px-3 py-1.5 text-left hover:bg-red-500/20 text-slate-200 hover:text-white flex items-center gap-2"
                >
                  <Download className="w-3.5 h-3.5 text-red-400 shrink-0" />
                  Export Clip…
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  void window.lotDesktop?.revealInFolder(contextMenu.clip.videoPath);
                  setContextMenu(null);
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 hover:text-white flex items-center gap-2"
              >
                <ExternalLink className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                {revealLabel}
              </button>
              <div className="my-1 border-t border-slate-700/80" />
              {multiSelectedCount > 1 && validSelectedClipIds.includes(contextMenu.clip.id) ? (
                <button
                  type="button"
                  onClick={() => {
                    removeClips(validSelectedClipIds);
                    setContextMenu(null);
                  }}
                  className="w-full px-3 py-1.5 text-left hover:bg-red-500/20 text-red-300 hover:text-red-200 flex items-center gap-2"
                >
                  <Trash2 className="w-3.5 h-3.5 shrink-0" />
                  Remove {multiSelectedCount} Selected
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    removeClip(contextMenu.bin.id, contextMenu.clip.id);
                    setContextMenu(null);
                  }}
                  className="w-full px-3 py-1.5 text-left hover:bg-red-500/20 text-red-300 hover:text-red-200 flex items-center gap-2"
                >
                  <Trash2 className="w-3.5 h-3.5 shrink-0" />
                  Remove Clip
                </button>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setEditingBinId(contextMenu.bin.id);
                  setEditingName(contextMenu.bin.name);
                  setContextMenu(null);
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-slate-700/80 hover:text-white flex items-center gap-2"
              >
                <Pencil className="w-3.5 h-3.5 text-slate-300 shrink-0" />
                Rename Bin
              </button>
              {contextMenu.bin.kmlSourcePath && (
                <button
                  type="button"
                  onClick={() => {
                    void window.lotDesktop?.revealInFolder(contextMenu.bin.kmlSourcePath!);
                    setContextMenu(null);
                  }}
                  className="w-full px-3 py-1.5 text-left hover:bg-sky-500/20 hover:text-white flex items-center gap-2"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  {revealLabel}
                </button>
              )}
              <button
                type="button"
                disabled={!engineOnline}
                onClick={() => {
                  onBrowseVideos(contextMenu.bin.id);
                  setContextMenu(null);
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-emerald-500/20 hover:text-white flex items-center gap-2 disabled:opacity-40"
              >
                <Plus className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                Add Clips to Bin…
              </button>
              <div className="my-1 border-t border-slate-700/80" />
              <button
                type="button"
                onClick={() => {
                  const target = contextMenu.bin;
                  setContextMenu(null);
                  if (
                    target.clips.length > 0 &&
                    !window.confirm(
                      `Remove KML bin "${target.name}" and its ${target.clips.length} clip(s) from this project? (You can Undo with Ctrl+Z)`
                    )
                  ) {
                    return;
                  }
                  removeKmlBin(target.id);
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-red-500/20 text-red-300 hover:text-red-200 flex items-center gap-2"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                Remove Bin
              </button>
            </>
          )}
        </div>
      )}
    </aside>
  );
};
