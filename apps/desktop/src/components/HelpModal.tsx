import React from 'react';
import { HelpCircle, Keyboard, MousePointerClick, Sparkles, X } from 'lucide-react';

interface HelpModalProps {
  open: boolean;
  onClose: () => void;
}

interface ShortcutRow {
  keys: string[];
  desc: string;
}

const TIMELINE_SHORTCUTS: ShortcutRow[] = [
  { keys: ['Space'], desc: 'Play / Pause from current playhead' },
  { keys: ['←', '→'], desc: 'Step 1 frame backward / forward' },
  { keys: ['Shift', '← / →'], desc: 'Jump 10 frames backward / forward' },
  { keys: ['I', 'O'], desc: 'Set Work Range In / Out to playhead' },
  { keys: ['[', ']'], desc: 'Trim selected Lot or Label In / Out to playhead' },
  { keys: ['Delete'], desc: 'Delete selected Lot(s) or Label(s) (Ctrl+Z to undo)' },
  { keys: ['Drag Gold Bar ← / →'], desc: 'Slide Work Range along top ruler edge' },
  { keys: ['Drag Clip ← / →'], desc: 'Slide overlay timing along timeline' },
  { keys: ['Pull Clip ↑ / ↓'], desc: 'Reorder overlay stacking layer (mixes Lots & Labels)' },
  { keys: ['Drag Top Border'], desc: 'Resize timeline panel height' },
];

const VIEWPORT_SHORTCUTS: ShortcutRow[] = [
  { keys: ['Drag (Move Lot)'], desc: 'Glide 3D lot overlay directly on screen' },
  { keys: ['Drag (Move Label)'], desc: 'Glide 3D label clamped to the 3D hillside ground' },
  { keys: ['Ctrl', 'Drag (Label)'], desc: 'Raise / lower label hover height above ground' },
  { keys: ['Shift', 'Drag'], desc: 'Scale active Lot or Label smoothly' },
  { keys: ['Alt', 'Drag'], desc: 'Rotate Lot Yaw or Label Cardinal Facing' },
];

const PROJECT_SHORTCUTS: ShortcutRow[] = [
  { keys: ['Ctrl', 'N'], desc: 'New blank project (reset workspace)' },
  { keys: ['Ctrl', 'S'], desc: 'Save .lotproj (keeps playhead & Work Range)' },
  { keys: ['Ctrl', 'Z'], desc: 'Undo' },
  { keys: ['Ctrl', 'Y'], desc: 'Redo (or Ctrl + Shift + Z)' },
  { keys: ['?', 'F1'], desc: 'Toggle this Help & Shortcuts window' },
  { keys: ['Esc'], desc: 'Close modal dialog' },
];

const KeyBadge: React.FC<{ label: string }> = ({ label }) => (
  <kbd className="px-1.5 py-0.5 rounded bg-[#0f131a] border border-slate-600/80 text-[10px] font-mono font-semibold text-slate-100 shadow-sm">
    {label}
  </kbd>
);

const ShortcutSection: React.FC<{
  title: string;
  icon: React.ReactNode;
  rows: ShortcutRow[];
}> = ({ title, icon, rows }) => (
  <div className="space-y-1.5">
    <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
      {icon}
      {title}
    </div>
    <div className="rounded-lg bg-surface/70 border border-border/80 divide-y divide-border/50">
      {rows.map((row, idx) => (
        <div
          key={idx}
          className="flex items-center justify-between gap-3 px-3 py-1.5 text-[11px]"
        >
          <span className="text-slate-300">{row.desc}</span>
          <div className="flex items-center gap-1 shrink-0">
            {row.keys.map((k, ki) => (
              <React.Fragment key={k}>
                {ki > 0 && <span className="text-slate-500 text-[10px]">+</span>}
                <KeyBadge label={k} />
              </React.Fragment>
            ))}
          </div>
        </div>
      ))}
    </div>
  </div>
);

export const HelpModal: React.FC<HelpModalProps> = ({ open, onClose }) => {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[88vh] rounded-xl bg-[#161a22] border border-border shadow-2xl overflow-hidden flex flex-col text-xs"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-[#12151c] shrink-0">
          <span className="text-sm font-semibold text-white flex items-center gap-2">
            <HelpCircle className="w-4 h-4 text-sky-400" />
            Help & Keyboard Shortcuts
          </span>
          <button onClick={onClose} className="text-slate-400 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 overflow-y-auto">
          <ShortcutSection
            title="Playback & Timeline"
            icon={<Keyboard className="w-3.5 h-3.5 text-red-400" />}
            rows={TIMELINE_SHORTCUTS}
          />

          <ShortcutSection
            title="3D Viewport Mouse Controls"
            icon={<MousePointerClick className="w-3.5 h-3.5 text-indigo-400" />}
            rows={VIEWPORT_SHORTCUTS}
          />

          <ShortcutSection
            title="Project & General"
            icon={<Sparkles className="w-3.5 h-3.5 text-amber-400" />}
            rows={PROJECT_SHORTCUTS}
          />

          {/* DaVinci Resolve Sync Tip */}
          <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-[11px] text-emerald-100/90 space-y-1">
            <div className="font-semibold text-emerald-300">
              DaVinci Resolve Auto-Sync Workflow
            </div>
            <p className="text-slate-300 leading-relaxed">
              Trim your <b>Work Range</b> with <KeyBadge label="I" /> / <KeyBadge label="O" /> and
              export <b>Apple ProRes 4444 (.mov)</b>. The overlay exports as{' '}
              <code className="text-emerald-200">&lt;clipname&gt;_overlay.mov</code> with exact
              offset SMPTE timecode—in DaVinci Resolve, select both the raw clip and overlay on
              Track 1 &amp; 2 → right-click → <b>Auto Align Clips → Based on Timecode</b>.
            </p>
          </div>
        </div>

        <div className="flex justify-end px-4 py-2.5 border-t border-border bg-[#12151c] shrink-0">
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-100 font-medium"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
