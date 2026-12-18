import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Film, Pause, Play, Scissors } from 'lucide-react';
import { getUnifiedTimelineOrder, useProjectStore } from '../store/projectStore';

function formatTimecode(frame: number, fps: number): string {
  const safeFps = fps || 29.97;
  const totalSec = frame / safeFps;
  const mins = Math.floor(totalSec / 60);
  const secs = Math.floor(totalSec % 60);
  const remFrames = Math.floor(frame % Math.round(safeFps));
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}:${String(remFrames).padStart(2, '0')}`;
}

type DragAction =
  | { kind: 'playhead' }
  | { kind: 'work_in' }
  | { kind: 'work_out' }
  | {
      kind: 'work_move';
      startX: number;
      origStart: number;
      origEnd: number;
      hasMoved: boolean;
    }
  | {
      kind: 'lot' | 'label';
      id: string;
      itemKey: string;
      rowIndex: number;
      edge: 'in' | 'out' | 'move' | 'reorder_only';
      axisLock: 'none' | 'horizontal' | 'vertical';
      startX: number;
      startY: number;
      origIn: number;
      origOut: number;
    };

export const TimelineBar: React.FC = () => {
  const {
    project,
    currentFrame,
    isPlaying,
    trimStartFrame,
    trimEndFrame,
    trimmedViewRange,
    selectedLotId,
    selectedLotIds,
    selectedLabelId,
    selectedLabelIds,
    selectedTimelineKeys,
    inspectorTab,
    timelineFocus,
    setCurrentFrame,
    setIsPlaying,
    setTrimRange,
    trimCompToWorkArea,
    releaseTrimmedComp,
    selectLot,
    selectLabel,
    setSelectedTimelineKeys,
    setInspectorTab,
    setTimelineFocus,
    updateLotAnimation,
    updateLabelAnimation,
    reorderTimelineItem,
    pushUndoSnapshot,
  } = useProjectStore();

  const tracksAreaRef = useRef<HTMLDivElement>(null);
  const listContainerRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<DragAction | null>(null);
  const [dropTargetIdx, setDropTargetIdx] = useState<number | null>(null);
  const [timelineHeight, setTimelineHeight] = useState(208);
  const [anchorKey, setAnchorKey] = useState<string | null>(null);

  // Auto-scroll and center the newly selected Lot or Label track row in the lower timeline
  // whenever the user selects a single layer in the 3D viewport or right inspector!
  useEffect(() => {
    if (drag || selectedTimelineKeys.length > 1) return;
    const container = listContainerRef.current;
    if (!container) return;
    let targetKey: string | null = null;
    if (timelineFocus === 'label' && selectedLabelId) {
      targetKey = `label:${selectedLabelId}`;
    } else if (timelineFocus === 'lot' && selectedLotId) {
      targetKey = `lot:${selectedLotId}`;
    } else if (inspectorTab === 'labels' && selectedLabelId) {
      targetKey = `label:${selectedLabelId}`;
    } else if (inspectorTab === 'lots' && selectedLotId) {
      targetKey = `lot:${selectedLotId}`;
    }
    if (!targetKey) return;
    const rowEl = container.querySelector<HTMLElement>(
      `[data-track-key="${CSS.escape(targetKey)}"]`
    );
    if (rowEl) {
      rowEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [selectedLotId, selectedLabelId, timelineFocus, inspectorTab]);

  const beginHeightResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = timelineHeight;
    const onMove = (ev: PointerEvent) => {
      const nextH = Math.max(144, Math.min(420, startH + (startY - ev.clientY)));
      setTimelineHeight(nextH);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const video = project.sourceVideo;
  const maxFrame = video ? Math.max(1, video.frameCount - 1) : 300;
  const fps = video?.fps ?? 29.97;

  const isCompTrimmed = trimmedViewRange !== null;
  const viewStart = trimmedViewRange
    ? Math.max(0, Math.min(maxFrame - 1, trimmedViewRange.start))
    : 0;
  const viewEnd = trimmedViewRange
    ? Math.max(viewStart + 1, Math.min(maxFrame, trimmedViewRange.end))
    : maxFrame;
  const viewSpan = Math.max(1, viewEnd - viewStart);

  const visibleWorkStart = Math.max(viewStart, Math.min(viewEnd, trimStartFrame));
  const visibleWorkEnd = Math.max(visibleWorkStart, Math.min(viewEnd, trimEndFrame));
  const canTrimComp = Boolean(video) && (trimStartFrame > viewStart || trimEndFrame < viewEnd);
  const canSlideWorkArea = Boolean(video) && trimEndFrame - trimStartFrame < viewSpan;

  const toPct = (f: number) => Math.max(0, Math.min(100, ((f - viewStart) / viewSpan) * 100));

  const clientXToFrame = (clientX: number): number => {
    const el = tracksAreaRef.current;
    if (!el) return viewStart;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return Math.round(viewStart + ratio * viewSpan);
  };

  const clientDxToFrames = (dx: number): number => {
    const el = tracksAreaRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    return Math.round((dx / Math.max(1, rect.width)) * viewSpan);
  };

  const lotMap = new Map(project.lots.map((l) => [l.id, l]));
  const labelMap = new Map(project.labels.map((lb) => [lb.id, lb]));
  const unifiedItems = getUnifiedTimelineOrder(project).filter((key) => {
    if (key.startsWith('lot:')) {
      return Boolean(lotMap.get(key.slice(4))?.visible);
    }
    if (key.startsWith('label:')) {
      const lb = labelMap.get(key.slice(6));
      return Boolean(lb && lb.visible !== false);
    }
    return false;
  });

  const computeTargetRowFromClientY = (clientY: number): number => {
    const container = listContainerRef.current;
    if (!container || unifiedItems.length === 0) return 0;
    const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-track-row]'));
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i].getBoundingClientRect();
      if (clientY < r.top + r.height * 0.5) {
        return i;
      }
    }
    return Math.max(0, rows.length - 1);
  };

  const unifiedSet = new Set(unifiedItems);
  const validTimelineSelected = selectedTimelineKeys.filter((k) => unifiedSet.has(k));

  const beginDrag = (e: React.PointerEvent, action: DragAction) => {
    if (!video) return;
    e.stopPropagation();

    // Shift+Click (range) and Ctrl/Cmd+Click (toggle) multi-select across BOTH lots & labels in timeline!
    if ((action.kind === 'lot' || action.kind === 'label') && (e.shiftKey || e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      const key = action.itemKey;
      const fallbackActiveKey =
        timelineFocus === 'label' && selectedLabelId
          ? `label:${selectedLabelId}`
          : timelineFocus === 'lot' && selectedLotId
            ? `lot:${selectedLotId}`
            : validTimelineSelected[0] ?? key;

      if (e.shiftKey) {
        const base = anchorKey && unifiedSet.has(anchorKey) ? anchorKey : fallbackActiveKey;
        const i0 = unifiedItems.indexOf(base);
        const i1 = unifiedItems.indexOf(key);
        if (i0 >= 0 && i1 >= 0) {
          const [lo, hi] = i0 <= i1 ? [i0, i1] : [i1, i0];
          setSelectedTimelineKeys(unifiedItems.slice(lo, hi + 1));
          return;
        }
      }

      if (e.ctrlKey || e.metaKey) {
        const baseList =
          validTimelineSelected.length > 0
            ? validTimelineSelected
            : unifiedSet.has(fallbackActiveKey)
              ? [fallbackActiveKey]
              : [];
        const next = baseList.includes(key)
          ? baseList.filter((k) => k !== key)
          : [...baseList, key];
        setSelectedTimelineKeys(next.length > 0 ? next : [key]);
        setAnchorKey(key);
        return;
      }
    }

    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (action.kind === 'lot') {
      if (action.edge !== 'reorder_only') pushUndoSnapshot();
      setAnchorKey(action.itemKey);
      selectLot(action.id);
      setInspectorTab('lots');
    } else if (action.kind === 'label') {
      if (action.edge !== 'reorder_only') pushUndoSnapshot();
      setAnchorKey(action.itemKey);
      selectLabel(action.id);
      setInspectorTab('labels');
    }
    setDrag(action);
    if (action.kind === 'lot' || action.kind === 'label') {
      if (action.axisLock === 'vertical') {
        setDropTargetIdx(action.rowIndex);
      } else {
        setDropTargetIdx(null);
      }
    }
    if (action.kind === 'playhead') {
      setIsPlaying(false);
      setCurrentFrame(clientXToFrame(e.clientX));
    } else if (
      action.kind === 'work_in' ||
      action.kind === 'work_out' ||
      action.kind === 'work_move'
    ) {
      setTimelineFocus('work_range');
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!drag || !video) return;
    e.stopPropagation();

    if (drag.kind === 'playhead') {
      setCurrentFrame(clientXToFrame(e.clientX));
      return;
    }

    if (drag.kind === 'work_in') {
      const f = Math.min(clientXToFrame(e.clientX), trimEndFrame - 2);
      setTrimRange(Math.max(viewStart, f), trimEndFrame);
      return;
    }

    if (drag.kind === 'work_out') {
      const f = Math.max(clientXToFrame(e.clientX), trimStartFrame + 2);
      setTrimRange(trimStartFrame, Math.min(viewEnd, f));
      return;
    }

    if (drag.kind === 'work_move') {
      const dx = e.clientX - drag.startX;
      if (!drag.hasMoved) {
        if (Math.abs(dx) < 4) return;
        setDrag({ ...drag, hasMoved: true });
      }
      const df = clientDxToFrames(dx);
      const dur = drag.origEnd - drag.origStart;
      const nextStart = Math.max(viewStart, Math.min(viewEnd - dur, drag.origStart + df));
      setTrimRange(nextStart, nextStart + dur);
      return;
    }

    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    let activeLock = drag.axisLock;

    // Smart gesture disambiguation on clip middle drag:
    // - Clear vertical pull (>= 16px & predominantly vertical) locks into layer reordering
    //   and restores exact original In/Out so timing never shifts accidentally.
    // - Clear horizontal drag (>= 6px & predominantly horizontal) locks into time sliding
    //   so vertical reordering never interferes with shifting clip timing.
    if (drag.edge === 'move' && activeLock === 'none') {
      if (Math.abs(dy) >= 16 && Math.abs(dy) > Math.abs(dx) * 1.15) {
        activeLock = 'vertical';
        setDrag({ ...drag, axisLock: 'vertical' });
        if (drag.kind === 'lot') {
          updateLotAnimation(drag.id, { inFrame: drag.origIn, outFrame: drag.origOut });
        } else {
          updateLabelAnimation(drag.id, { inFrame: drag.origIn, outFrame: drag.origOut });
        }
      } else if (Math.abs(dx) >= 6 && Math.abs(dx) >= Math.abs(dy)) {
        activeLock = 'horizontal';
        setDrag({ ...drag, axisLock: 'horizontal' });
      } else {
        return; // Inside deadzone — wait for clear horizontal or vertical intent
      }
    }

    if (activeLock === 'vertical') {
      const nextTarget = computeTargetRowFromClientY(e.clientY);
      setDropTargetIdx(nextTarget);
      return;
    }

    // Horizontal In / Out trim or clip time slide
    const df = clientDxToFrames(dx);
    const minLen = 4;
    let nextIn = drag.origIn;
    let nextOut = drag.origOut;

    if (drag.edge === 'in') {
      const baseIn = drag.origIn < viewStart ? viewStart : drag.origIn;
      nextIn = Math.max(0, Math.min(drag.origOut - minLen, baseIn + df));
    } else if (drag.edge === 'out') {
      const baseOut = drag.origOut > viewEnd ? viewEnd : drag.origOut;
      nextOut = Math.min(maxFrame, Math.max(drag.origIn + minLen, baseOut + df));
    } else {
      const dur = drag.origOut - drag.origIn;
      nextIn = Math.max(0, Math.min(maxFrame - dur, drag.origIn + df));
      nextOut = nextIn + dur;
    }

    if (drag.kind === 'lot') {
      updateLotAnimation(drag.id, { inFrame: nextIn, outFrame: nextOut });
    } else {
      updateLabelAnimation(drag.id, { inFrame: nextIn, outFrame: nextOut });
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (drag && drag.kind === 'work_move' && !drag.hasMoved) {
      // A simple click (no horizontal drag) on the slim top work-area strip still jumps the playhead!
      setIsPlaying(false);
      setCurrentFrame(clientXToFrame(e.clientX));
    }
    if (
      drag &&
      (drag.kind === 'lot' || drag.kind === 'label') &&
      drag.axisLock === 'vertical' &&
      dropTargetIdx !== null &&
      dropTargetIdx !== drag.rowIndex
    ) {
      reorderTimelineItem(drag.itemKey, dropTargetIdx);
    }
    setDrag(null);
    setDropTargetIdx(null);
  };

  const playheadPct = toPct(currentFrame);
  const workInPct = toPct(visibleWorkStart);
  const workOutPct = toPct(visibleWorkEnd);
  const isVerticalDragging =
    drag !== null && (drag.kind === 'lot' || drag.kind === 'label') && drag.axisLock === 'vertical';

  return (
    <div
      style={{ height: timelineHeight }}
      className={`bg-[#12151c] border-t border-border flex flex-col select-none shrink-0 relative ${
        isVerticalDragging ? 'cursor-ns-resize' : ''
      }`}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
    >
      {/* Draggable Top Resizer Handle */}
      <div
        onPointerDown={beginHeightResize}
        title="Drag up/down to resize Timeline height"
        className="h-1.5 -mt-0.5 w-full cursor-row-resize hover:bg-red-500/50 active:bg-red-500/80 transition-colors shrink-0"
      />

      {/* Transport & Work Range Controls */}
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-border/70 text-xs shrink-0">
        <div className="flex items-center gap-2">
          <button
            disabled={!video}
            onClick={() => setCurrentFrame(Math.max(viewStart, currentFrame - 1))}
            className="p-1 rounded bg-surface border border-border hover:bg-slate-700 disabled:opacity-40"
            title="Previous frame"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            disabled={!video}
            onClick={() => setIsPlaying(!isPlaying)}
            className="flex items-center gap-1 px-3 py-1 rounded bg-red-600 hover:bg-red-500 text-white font-semibold disabled:opacity-40"
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {isPlaying ? 'Pause' : 'Play'}
          </button>
          <button
            disabled={!video}
            onClick={() => setCurrentFrame(Math.min(viewEnd, currentFrame + 1))}
            className="p-1 rounded bg-surface border border-border hover:bg-slate-700 disabled:opacity-40"
            title="Next frame"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
          <span className="font-mono text-slate-200 ml-2 shrink-0">
            {formatTimecode(currentFrame, fps)}{' '}
            <span className="text-slate-500">
              {isCompTrimmed
                ? `(F${currentFrame} · F${viewStart}–${viewEnd})`
                : `(F${currentFrame} / ${maxFrame})`}
            </span>
          </span>
          {video && (
            <span
              title={video.path}
              className="ml-2 px-2 py-0.5 rounded bg-surface border border-border/80 text-[11px] font-mono text-slate-300 flex items-center gap-1.5 max-w-[240px] truncate"
            >
              <Film className="w-3 h-3 text-red-400 shrink-0" />
              <span className="truncate">{video.path.split(/[\\/]/).pop()}</span>
            </span>
          )}
          {validTimelineSelected.length > 1 && (
            <span
              title="Press [ or ] to trim In/Out of all selected tracks to the playhead (Ctrl+A selects all)"
              className="ml-1 px-2 py-0.5 rounded bg-amber-500/15 border border-amber-400/50 text-[10.5px] font-medium text-amber-200 flex items-center gap-1.5 shrink-0"
            >
              <span>{validTimelineSelected.length} tracks selected ([ / ] to trim)</span>
              <button
                type="button"
                onClick={() => setSelectedTimelineKeys([])}
                className="text-amber-300/80 hover:text-white font-bold leading-none"
                title="Clear track multi-selection"
              >
                ×
              </button>
            </span>
          )}
        </div>

        {/* Work Range Quick Buttons */}
        <div
          onClick={() => setTimelineFocus('work_range')}
          className={`flex items-center gap-1.5 text-[11px] px-2 py-0.5 rounded cursor-pointer transition ${
            timelineFocus === 'work_range'
              ? 'bg-amber-500/15 ring-1 ring-amber-400/50'
              : 'hover:bg-slate-800/60'
          }`}
          title="Work Range (press I / O keys anytime to set In / Out; use [ / ] to trim selected Lot or Label)"
        >
          <Scissors className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <button
            disabled={!canTrimComp}
            onClick={(e) => {
              e.stopPropagation();
              trimCompToWorkArea();
            }}
            className={`px-2 py-0.5 rounded border font-medium transition disabled:opacity-35 ${
              canTrimComp
                ? 'bg-amber-500/20 border-amber-400/60 hover:bg-amber-500/35 text-amber-100'
                : 'bg-surface border-border text-slate-400'
            }`}
            title={
              canTrimComp
                ? `Trim timeline to Work Range (F${trimStartFrame}–F${trimEndFrame}) and hide frames outside`
                : 'Adjust Work Range In/Out first, then click Trim to hide frames outside the Work Range'
            }
          >
            Trim
          </button>
          <button
            disabled={!isCompTrimmed}
            onClick={(e) => {
              e.stopPropagation();
              releaseTrimmedComp();
            }}
            className={`px-2 py-0.5 rounded border font-medium transition disabled:opacity-35 ${
              isCompTrimmed
                ? 'bg-sky-500/20 border-sky-400/60 hover:bg-sky-500/35 text-sky-100'
                : 'bg-surface border-border text-slate-400'
            }`}
            title={
              isCompTrimmed
                ? `Release trimmed view and show all frames (F0–F${maxFrame})`
                : 'Showing full clip timeline'
            }
          >
            Release
          </button>
          <span className="text-slate-600 mx-0.5">|</span>
          <span className="text-slate-400">Work Range:</span>
          <button
            disabled={!video}
            onClick={() =>
              setTrimRange(Math.max(viewStart, Math.min(currentFrame, trimEndFrame - 2)), trimEndFrame)
            }
            className="px-2 py-0.5 rounded bg-surface border border-amber-500/40 hover:bg-amber-500/20 text-amber-200 font-mono"
            title="Set Work Range In to Playhead (or drag left amber bracket on top bar)"
          >
            In: F{trimStartFrame}
          </button>
          <button
            disabled={!video}
            onClick={() =>
              setTrimRange(trimStartFrame, Math.min(viewEnd, Math.max(currentFrame, trimStartFrame + 2)))
            }
            className="px-2 py-0.5 rounded bg-surface border border-amber-500/40 hover:bg-amber-500/20 text-amber-200 font-mono"
            title="Set Work Range Out to Playhead (or drag right amber bracket on top bar)"
          >
            Out: F{trimEndFrame}
          </button>
          <span className="text-slate-400 font-mono">
            ({((trimEndFrame - trimStartFrame + 1) / fps).toFixed(1)}s)
          </span>
        </div>
      </div>

      {/* Full-Width Interactive Ruler + Direct Drag-to-Reorder Overlay Tracks */}
      <div className="flex-1 min-h-0 px-3 py-2 flex flex-col gap-1.5 overflow-hidden">
        {/* Interactive Playbar (full height) + Slim Top Gold Work Area Strip */}
        <div
          ref={tracksAreaRef}
          onPointerDown={(e) => beginDrag(e, { kind: 'playhead' })}
          onDoubleClick={() => setTimelineFocus('work_range')}
          className={`relative h-7 rounded bg-[#1a1f29] border cursor-pointer overflow-visible shrink-0 ${
            isCompTrimmed
              ? 'border-sky-400/65'
              : timelineFocus === 'work_range'
                ? 'border-amber-400/70'
                : 'border-slate-700/80'
          }`}
        >
          {/* Dimmed Out-Of-Work-Range Regions (pointer-events-none so playhead scrubs freely) */}
          <div
            style={{ left: '0%', width: `${workInPct}%` }}
            className="absolute inset-y-0 bg-black/45 rounded-l pointer-events-none"
          />
          <div
            style={{ left: `${workOutPct}%`, width: `${100 - workOutPct}%` }}
            className="absolute inset-y-0 bg-black/45 rounded-r pointer-events-none"
          />

          {/* Subtle Timeline Tick Marks along lower playhead scrub zone */}
          {[10, 20, 30, 40, 50, 60, 70, 80, 90].map((p) => (
            <div
              key={p}
              style={{ left: `${p}%` }}
              className="absolute bottom-0 h-2 w-px bg-slate-500/40 pointer-events-none"
            />
          ))}

          {/* Thin Non-Blocking Vertical Guidelines below IN/OUT handles */}
          <div
            style={{ left: `${workInPct}%` }}
            className="absolute top-2 bottom-0 w-px bg-amber-400/35 pointer-events-none z-10"
          />
          <div
            style={{ left: `${workOutPct}%` }}
            className="absolute top-2 bottom-0 w-px bg-amber-400/35 pointer-events-none z-10"
          />

          {/* Slim Gold/Yellow Work Area Strip along the top edge (drag horizontally to slide range) */}
          <div
            onPointerDown={(e) => {
              if (!canSlideWorkArea) {
                beginDrag(e, { kind: 'playhead' });
                return;
              }
              beginDrag(e, {
                kind: 'work_move',
                startX: e.clientX,
                origStart: trimStartFrame,
                origEnd: trimEndFrame,
                hasMoved: false,
              });
            }}
            style={{ left: `${workInPct}%`, width: `${Math.max(0.5, workOutPct - workInPct)}%` }}
            title={
              canSlideWorkArea
                ? `Work Range (F${trimStartFrame}–F${trimEndFrame}) — Drag gold bar left/right to move range; click/drag ruler below for playhead`
                : `Work Range (F${trimStartFrame}–F${trimEndFrame}) — Drag handles to narrow range; click/drag ruler for playhead`
            }
            className={`absolute top-0 h-2 z-[15] bg-gradient-to-b from-yellow-300/95 via-amber-400/90 to-amber-500/85 hover:from-yellow-200 hover:via-amber-300 hover:to-amber-400 border-b border-yellow-200/70 shadow-[0_1px_4px_rgba(251,191,36,0.35)] transition-colors ${
              canSlideWorkArea ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
            }`}
          />

          {/* Draggable Work Range IN Bracket Handle (top strip only, leaving lower bar unobstructed) */}
          <div
            onPointerDown={(e) => beginDrag(e, { kind: 'work_in' })}
            style={{ left: `${workInPct}%` }}
            title={`Drag Work Range In (F${trimStartFrame})`}
            className="absolute top-0 h-2.5 -translate-x-1/2 z-20 w-3 cursor-ew-resize flex items-start justify-center group"
          >
            <div className="w-1.5 h-full bg-yellow-300 group-hover:bg-yellow-100 rounded-tl rounded-bl shadow" />
          </div>

          {/* Draggable Work Range OUT Bracket Handle (top strip only, leaving lower bar unobstructed) */}
          <div
            onPointerDown={(e) => beginDrag(e, { kind: 'work_out' })}
            style={{ left: `${workOutPct}%` }}
            title={`Drag Work Range Out (F${trimEndFrame})`}
            className="absolute top-0 h-2.5 -translate-x-1/2 z-20 w-3 cursor-ew-resize flex items-start justify-center group"
          >
            <div className="w-1.5 h-full bg-yellow-300 group-hover:bg-yellow-100 rounded-tr rounded-br shadow" />
          </div>

          {/* Playhead Vertical Line & Top Diamond Handle */}
          <div
            style={{ left: `${playheadPct}%` }}
            className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-red-500/95 pointer-events-none z-30"
          />
          <div
            style={{ left: `${playheadPct}%` }}
            className="absolute -top-1 -translate-x-1/2 z-30 pointer-events-none"
          >
            <div className="w-3 h-3 bg-red-500 border border-white rotate-45 shadow" />
          </div>
        </div>

        {/* Unified Scrollable Track Rows — Drag Left/Right to Slide, Pull Up/Down to Reorder Layers! */}
        <div
          ref={listContainerRef}
          className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-1.5"
        >
          {unifiedItems.map((itemKey, idx) => {
            const isLot = itemKey.startsWith('lot:');
            const lot = isLot ? lotMap.get(itemKey.slice(4)) : undefined;
            const lb = !isLot ? labelMap.get(itemKey.slice(6)) : undefined;
            const isBeingReordered =
              isVerticalDragging &&
              (drag.kind === 'lot' || drag.kind === 'label') &&
              drag.itemKey === itemKey;
            const showDropBefore =
              isVerticalDragging &&
              dropTargetIdx === idx &&
              (drag.kind === 'lot' || drag.kind === 'label') &&
              idx < drag.rowIndex;
            const showDropAfter =
              isVerticalDragging &&
              dropTargetIdx === idx &&
              (drag.kind === 'lot' || drag.kind === 'label') &&
              idx > drag.rowIndex;

            if (lot) {
              const isOutsideView =
                lot.animation.outFrame < viewStart || lot.animation.inFrame > viewEnd;
              const clippedLeft = lot.animation.inFrame < viewStart;
              const clippedRight = lot.animation.outFrame > viewEnd;
              const leftPct = toPct(Math.max(viewStart, lot.animation.inFrame));
              const rightPct = toPct(Math.min(viewEnd, lot.animation.outFrame));
              const widthPct = Math.max(1.5, rightPct - leftPct);
              const isMultiSelected =
                validTimelineSelected.length > 1 && validTimelineSelected.includes(itemKey);
              const isSelected =
                isMultiSelected ||
                ((inspectorTab === 'lots' || timelineFocus === 'lot') &&
                  (selectedLotId === lot.id || selectedLotIds.includes(lot.id)));
              return (
                <div
                  key={itemKey}
                  data-track-row={idx}
                  data-track-key={itemKey}
                  onPointerDown={(e) =>
                    beginDrag(e, {
                      kind: 'lot',
                      id: lot.id,
                      itemKey,
                      rowIndex: idx,
                      edge: 'reorder_only',
                      axisLock: 'vertical',
                      startX: e.clientX,
                      startY: e.clientY,
                      origIn: lot.animation.inFrame,
                      origOut: lot.animation.outFrame,
                    })
                  }
                  className={`relative h-6 rounded overflow-visible border transition ${
                    isBeingReordered
                      ? 'bg-amber-500/15 border-amber-400 opacity-80'
                      : isSelected
                        ? 'bg-[#212735] border-amber-400/70'
                        : 'bg-[#171b24] border-slate-800/80'
                  }`}
                >
                  {showDropBefore && (
                    <div className="absolute -top-1 left-0 right-0 h-0.5 bg-amber-400 shadow-[0_0_6px_#fbbf24] z-30 pointer-events-none" />
                  )}
                  {showDropAfter && (
                    <div className="absolute -bottom-1 left-0 right-0 h-0.5 bg-amber-400 shadow-[0_0_6px_#fbbf24] z-30 pointer-events-none" />
                  )}

                  {isOutsideView ? (
                    <div className="absolute inset-0 px-2 flex items-center justify-between text-[10px] text-slate-500 italic pointer-events-none">
                      <span className="truncate">{lot.name}</span>
                      <span className="font-mono text-[9px] shrink-0">
                        Outside trimmed range (F{lot.animation.inFrame}–{lot.animation.outFrame})
                      </span>
                    </div>
                  ) : (
                    <div
                      style={{
                        left: `${leftPct}%`,
                        width: `${widthPct}%`,
                        backgroundColor: lot.style.fillColor,
                      }}
                      title={`${lot.name} (F${lot.animation.inFrame}–F${lot.animation.outFrame}) — Drag left/right to shift timing, pull up/down to reorder layer, drag edges to trim In/Out`}
                      className={`absolute inset-y-0.5 ${clippedLeft ? 'rounded-l-none' : 'rounded-l'} ${clippedRight ? 'rounded-r-none' : 'rounded-r'} flex items-center transition-all shadow ${
                        isBeingReordered
                          ? 'ring-2 ring-amber-300 cursor-ns-resize'
                          : isSelected
                            ? 'opacity-100 ring-2 ring-white shadow-white/25'
                            : 'opacity-80 hover:opacity-95'
                      }`}
                    >
                      {/* Left IN Handle */}
                      <div
                        onPointerDown={(e) =>
                          beginDrag(e, {
                            kind: 'lot',
                            id: lot.id,
                            itemKey,
                            rowIndex: idx,
                            edge: 'in',
                            axisLock: 'horizontal',
                            startX: e.clientX,
                            startY: e.clientY,
                            origIn: lot.animation.inFrame,
                            origOut: lot.animation.outFrame,
                          })
                        }
                        className={`w-2.5 h-full cursor-ew-resize bg-white/35 hover:bg-white/75 ${clippedLeft ? '' : 'rounded-l'} shrink-0 flex items-center justify-center`}
                      >
                        <div className="w-0.5 h-3 bg-black/50 rounded" />
                      </div>

                      {/* Draggable Middle Body (Horizontal = Slide Time, Vertical >= 16px = Reorder Layer) */}
                      <div
                        onPointerDown={(e) =>
                          beginDrag(e, {
                            kind: 'lot',
                            id: lot.id,
                            itemKey,
                            rowIndex: idx,
                            edge: 'move',
                            axisLock: 'none',
                            startX: e.clientX,
                            startY: e.clientY,
                            origIn: lot.animation.inFrame,
                            origOut: lot.animation.outFrame,
                          })
                        }
                        className="flex-1 h-full cursor-grab active:cursor-grabbing px-1.5 text-[10px] font-semibold text-white truncate flex items-center justify-between"
                      >
                        <span className="truncate flex items-center gap-1">
                          {isSelected && (
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-300 shrink-0" />
                          )}
                          {lot.name}
                        </span>
                        <span className="font-mono text-[9px] opacity-85 ml-2 shrink-0">
                          F{lot.animation.inFrame}–{lot.animation.outFrame}
                        </span>
                      </div>

                      {/* Right OUT Handle */}
                      <div
                        onPointerDown={(e) =>
                          beginDrag(e, {
                            kind: 'lot',
                            id: lot.id,
                            itemKey,
                            rowIndex: idx,
                            edge: 'out',
                            axisLock: 'horizontal',
                            startX: e.clientX,
                            startY: e.clientY,
                            origIn: lot.animation.inFrame,
                            origOut: lot.animation.outFrame,
                          })
                        }
                        className={`w-2.5 h-full cursor-ew-resize bg-white/35 hover:bg-white/75 ${clippedRight ? '' : 'rounded-r'} shrink-0 flex items-center justify-center`}
                      >
                        <div className="w-0.5 h-3 bg-black/50 rounded" />
                      </div>
                    </div>
                  )}

                  {/* Per-Row Playhead Marker */}
                  <div
                    style={{ left: `${playheadPct}%` }}
                    className="absolute inset-y-0 w-0.5 bg-red-500/85 pointer-events-none z-20"
                  />
                </div>
              );
            }

            if (lb) {
              const isOutsideView =
                lb.animation.outFrame < viewStart || lb.animation.inFrame > viewEnd;
              const clippedLeft = lb.animation.inFrame < viewStart;
              const clippedRight = lb.animation.outFrame > viewEnd;
              const leftPct = toPct(Math.max(viewStart, lb.animation.inFrame));
              const rightPct = toPct(Math.min(viewEnd, lb.animation.outFrame));
              const widthPct = Math.max(1.5, rightPct - leftPct);
              const isMultiSelected =
                validTimelineSelected.length > 1 && validTimelineSelected.includes(itemKey);
              const isSelected =
                isMultiSelected ||
                ((inspectorTab === 'labels' || timelineFocus === 'label') &&
                  (selectedLabelId === lb.id || selectedLabelIds.includes(lb.id)));
              return (
                <div
                  key={itemKey}
                  data-track-row={idx}
                  data-track-key={itemKey}
                  onPointerDown={(e) =>
                    beginDrag(e, {
                      kind: 'label',
                      id: lb.id,
                      itemKey,
                      rowIndex: idx,
                      edge: 'reorder_only',
                      axisLock: 'vertical',
                      startX: e.clientX,
                      startY: e.clientY,
                      origIn: lb.animation.inFrame,
                      origOut: lb.animation.outFrame,
                    })
                  }
                  className={`relative h-6 rounded overflow-visible border transition ${
                    isBeingReordered
                      ? 'bg-amber-500/15 border-amber-400 opacity-80'
                      : isSelected
                        ? 'bg-[#212735] border-amber-400/70'
                        : 'bg-[#171b24] border-slate-800/80'
                  }`}
                >
                  {showDropBefore && (
                    <div className="absolute -top-1 left-0 right-0 h-0.5 bg-amber-400 shadow-[0_0_6px_#fbbf24] z-30 pointer-events-none" />
                  )}
                  {showDropAfter && (
                    <div className="absolute -bottom-1 left-0 right-0 h-0.5 bg-amber-400 shadow-[0_0_6px_#fbbf24] z-30 pointer-events-none" />
                  )}

                  {isOutsideView ? (
                    <div className="absolute inset-0 px-2 flex items-center justify-between text-[10px] text-slate-500 italic pointer-events-none">
                      <span className="truncate">T: {lb.text}</span>
                      <span className="font-mono text-[9px] shrink-0">
                        Outside trimmed range (F{lb.animation.inFrame}–{lb.animation.outFrame})
                      </span>
                    </div>
                  ) : (
                    <div
                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                      title={`Label "${lb.text}" (F${lb.animation.inFrame}–F${lb.animation.outFrame}) — Drag left/right to shift timing, pull up/down to reorder layer, drag edges to trim In/Out`}
                      className={`absolute inset-y-0.5 ${clippedLeft ? 'rounded-l-none' : 'rounded-l'} ${clippedRight ? 'rounded-r-none' : 'rounded-r'} flex items-center transition-all shadow ${
                        isBeingReordered
                          ? 'bg-indigo-500 ring-2 ring-amber-300 cursor-ns-resize opacity-100'
                          : isSelected
                            ? 'bg-indigo-500 ring-2 ring-amber-300 opacity-100'
                            : 'bg-indigo-600/75 hover:bg-indigo-500/90 opacity-90'
                      }`}
                    >
                      {/* Left IN Handle */}
                      <div
                        onPointerDown={(e) =>
                          beginDrag(e, {
                            kind: 'label',
                            id: lb.id,
                            itemKey,
                            rowIndex: idx,
                            edge: 'in',
                            axisLock: 'horizontal',
                            startX: e.clientX,
                            startY: e.clientY,
                            origIn: lb.animation.inFrame,
                            origOut: lb.animation.outFrame,
                          })
                        }
                        className={`w-2.5 h-full cursor-ew-resize bg-white/35 hover:bg-white/75 ${clippedLeft ? '' : 'rounded-l'} shrink-0 flex items-center justify-center`}
                      >
                        <div className="w-0.5 h-3 bg-black/50 rounded" />
                      </div>

                      {/* Draggable Middle Body (Horizontal = Slide Time, Vertical >= 16px = Reorder Layer) */}
                      <div
                        onPointerDown={(e) =>
                          beginDrag(e, {
                            kind: 'label',
                            id: lb.id,
                            itemKey,
                            rowIndex: idx,
                            edge: 'move',
                            axisLock: 'none',
                            startX: e.clientX,
                            startY: e.clientY,
                            origIn: lb.animation.inFrame,
                            origOut: lb.animation.outFrame,
                          })
                        }
                        className="flex-1 h-full cursor-grab active:cursor-grabbing px-1.5 text-[10px] font-semibold text-white truncate flex items-center justify-between"
                      >
                        <span className="truncate flex items-center gap-1">
                          {isSelected && (
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-300 shrink-0" />
                          )}
                          T: {lb.text}
                        </span>
                        <span className="font-mono text-[9px] opacity-85 ml-2 shrink-0">
                          F{lb.animation.inFrame}–{lb.animation.outFrame}
                        </span>
                      </div>

                      {/* Right OUT Handle */}
                      <div
                        onPointerDown={(e) =>
                          beginDrag(e, {
                            kind: 'label',
                            id: lb.id,
                            itemKey,
                            rowIndex: idx,
                            edge: 'out',
                            axisLock: 'horizontal',
                            startX: e.clientX,
                            startY: e.clientY,
                            origIn: lb.animation.inFrame,
                            origOut: lb.animation.outFrame,
                          })
                        }
                        className={`w-2.5 h-full cursor-ew-resize bg-white/35 hover:bg-white/75 ${clippedRight ? '' : 'rounded-r'} shrink-0 flex items-center justify-center`}
                      >
                        <div className="w-0.5 h-3 bg-black/50 rounded" />
                      </div>
                    </div>
                  )}

                  {/* Per-Row Playhead Marker */}
                  <div
                    style={{ left: `${playheadPct}%` }}
                    className="absolute inset-y-0 w-0.5 bg-red-500/85 pointer-events-none z-20"
                  />
                </div>
              );
            }

            return null;
          })}
        </div>
      </div>
    </div>
  );
};
