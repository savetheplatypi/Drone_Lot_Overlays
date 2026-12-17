import React from 'react';
import { ChevronLeft, ChevronRight, Pause, Play, Scissors } from 'lucide-react';
import { useProjectStore } from '../store/projectStore';

function formatTimecode(frame: number, fps: number): string {
  const safeFps = fps || 29.97;
  const totalSec = frame / safeFps;
  const mins = Math.floor(totalSec / 60);
  const secs = Math.floor(totalSec % 60);
  const remFrames = Math.floor(frame % Math.round(safeFps));
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}:${String(remFrames).padStart(2, '0')}`;
}

export const TimelineBar: React.FC = () => {
  const {
    project,
    currentFrame,
    isPlaying,
    trimStartFrame,
    trimEndFrame,
    setCurrentFrame,
    setIsPlaying,
    setTrimRange,
  } = useProjectStore();

  const video = project.sourceVideo;
  const maxFrame = video ? Math.max(1, video.frameCount - 1) : 300;
  const fps = video?.fps ?? 29.97;

  const pct = (f: number) => `${Math.max(0, Math.min(100, (f / maxFrame) * 100))}%`;

  return (
    <div className="h-36 bg-[#12151c] border-t border-border flex flex-col select-none">
      {/* Transport Controls */}
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-border/70 text-xs">
        <div className="flex items-center gap-2">
          <button
            disabled={!video}
            onClick={() => setCurrentFrame(Math.max(0, currentFrame - 1))}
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
            onClick={() => setCurrentFrame(Math.min(maxFrame, currentFrame + 1))}
            className="p-1 rounded bg-surface border border-border hover:bg-slate-700 disabled:opacity-40"
            title="Next frame"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
          <span className="font-mono text-slate-200 ml-2">
            {formatTimecode(currentFrame, fps)}{' '}
            <span className="text-slate-500">
              (F{currentFrame} / {maxFrame})
            </span>
          </span>
        </div>

        {/* Work Area Trim Controls (limits tracking & export to exact segment!) */}
        <div className="flex items-center gap-2 text-[11px]">
          <Scissors className="w-3.5 h-3.5 text-slate-400" />
          <span className="text-slate-400">Work Range:</span>
          <button
            disabled={!video}
            onClick={() => setTrimRange(Math.min(currentFrame, trimEndFrame - 1), trimEndFrame)}
            className="px-2 py-0.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-200 font-mono"
            title="Set Work In to Playhead"
          >
            In: F{trimStartFrame}
          </button>
          <button
            disabled={!video}
            onClick={() => setTrimRange(trimStartFrame, Math.max(currentFrame, trimStartFrame + 1))}
            className="px-2 py-0.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-200 font-mono"
            title="Set Work Out to Playhead"
          >
            Out: F{trimEndFrame}
          </button>
          <span className="text-slate-500 font-mono">
            ({((trimEndFrame - trimStartFrame + 1) / fps).toFixed(1)}s)
          </span>
        </div>
      </div>

      {/* Scrubbable Track Lanes */}
      <div className="flex-1 px-4 py-2 flex flex-col justify-between relative overflow-hidden">
        {/* Work Area Highlight + Scrubber */}
        <div className="relative h-6 flex items-center">
          <div className="absolute inset-x-0 h-2 bg-slate-800 rounded-full overflow-hidden">
            <div
              style={{
                left: pct(trimStartFrame),
                width: `${Math.max(1, ((trimEndFrame - trimStartFrame) / maxFrame) * 100)}%`,
              }}
              className="absolute top-0 bottom-0 bg-red-500/35 border-x border-red-400"
            />
          </div>
          <input
            type="range"
            min={0}
            max={maxFrame}
            value={currentFrame}
            disabled={!video}
            onChange={(e) => {
              setIsPlaying(false);
              setCurrentFrame(parseInt(e.target.value, 10));
            }}
            className="relative z-10 w-full cursor-pointer opacity-90"
          />
        </div>

        {/* Mini Layer Bars for Visible Lots & Labels */}
        <div className="space-y-1 overflow-y-auto max-h-14">
          {project.lots
            .filter((l) => l.visible)
            .slice(0, 2)
            .map((lot) => (
              <div key={lot.id} className="relative h-4 bg-slate-900/80 rounded overflow-hidden">
                <div
                  style={{
                    left: pct(lot.animation.inFrame),
                    width: `${Math.max(2, ((lot.animation.outFrame - lot.animation.inFrame) / maxFrame) * 100)}%`,
                    backgroundColor: lot.style.fillColor,
                  }}
                  className="absolute top-0 bottom-0 opacity-70 px-1.5 text-[10px] font-medium text-white truncate flex items-center"
                >
                  {lot.name}
                </div>
              </div>
            ))}

          {project.labels.slice(0, 2).map((lb) => (
            <div key={lb.id} className="relative h-4 bg-slate-900/80 rounded overflow-hidden">
              <div
                style={{
                  left: pct(lb.animation.inFrame),
                  width: `${Math.max(2, ((lb.animation.outFrame - lb.animation.inFrame) / maxFrame) * 100)}%`,
                }}
                className="absolute top-0 bottom-0 bg-indigo-500/70 px-1.5 text-[10px] font-medium text-white truncate flex items-center"
              >
                T: {lb.text}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
