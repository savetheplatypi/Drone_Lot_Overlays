import React, { useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  HelpCircle,
  Keyboard,
  MousePointerClick,
  Scale,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';

interface HelpModalProps {
  open: boolean;
  onClose: () => void;
}

type HelpTab = 'shortcuts' | 'workflow' | 'disclaimer' | 'licenses';

interface ShortcutRow {
  keys: string[];
  desc: string;
}

const TIMELINE_SHORTCUTS: ShortcutRow[] = [
  { keys: ['Space'], desc: 'Play / Pause from current playhead' },
  { keys: ['←', '→'], desc: 'Step 1 frame backward / forward' },
  { keys: ['Shift', '← / →'], desc: 'Jump 10 frames backward / forward' },
  { keys: ['I', 'O'], desc: 'Set Work Range In / Out to playhead' },
  { keys: ['[', ']'], desc: 'Trim selected Lot(s) / Label(s) In / Out to playhead' },
  { keys: ['Ctrl', 'A'], desc: 'Select all visible timeline tracks (for batch [ / ] trim)' },
  { keys: ['Shift / Ctrl', 'Click'], desc: 'Multi-select timeline tracks or Media Bin clips' },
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
  { keys: ['Drop Clips / KML'], desc: 'Drag videos or .kmz/.kml files from Explorer/Finder into Left Media Bins' },
  { keys: ['Drag Clip → Bin'], desc: 'Move a clip into another KML bin to reassign & re-align' },
  { keys: ['Click Bin Name'], desc: 'Rename a KML bin folder inline' },
  { keys: ['Right-Click Clip/Bin'], desc: 'Reveal in Explorer / Finder, Batch Export, Rename, or Remove' },
  { keys: ['Ctrl', 'N'], desc: 'New blank project (reset workspace)' },
  { keys: ['Ctrl', 'S'], desc: 'Save .lotproj (saves all KML bins, clips, playhead & Work Range)' },
  { keys: ['Ctrl', 'Z'], desc: 'Undo' },
  { keys: ['Ctrl', 'Y'], desc: 'Redo (or Ctrl + Shift + Z)' },
  { keys: ['?', 'F1'], desc: 'Toggle this Help & Shortcuts window' },
  { keys: ['Esc'], desc: 'Close modal dialog' },
];

const THIRD_PARTY_LICENSES: Array<{ name: string; license: string; notes: string }> = [
  {
    name: 'FFmpeg (LGPL shared build)',
    license: 'LGPL-2.1+',
    notes:
      'Used for probing, seek-friendly proxies, and alpha encoding (prores_ks, qtrle, png, libopenh264/h264_nvenc) without --enable-gpl.',
  },
  {
    name: 'Electron / React / Vite / Tailwind CSS / Zustand',
    license: 'MIT',
    notes: 'Desktop application shell, UI framework, and client state management.',
  },
  {
    name: 'Three.js',
    license: 'MIT',
    notes: '3D geospatial polygon draping, terrain holdout occlusion, and WebGL alpha renderer.',
  },
  {
    name: 'MapLibre GL JS',
    license: 'BSD-3-Clause',
    notes: 'Interactive 2D satellite reference map and landmark picker.',
  },
  {
    name: 'FastAPI / Uvicorn / Pydantic / httpx',
    license: 'MIT / BSD-3-Clause',
    notes: 'Local Python 3D sidecar RPC server.',
  },
  {
    name: 'NumPy / SciPy / pycolmap (COLMAP)',
    license: 'BSD-3-Clause',
    notes: '3D geometry, Sim(3) camera alignment, temporal smoothing, and visual SfM.',
  },
  {
    name: 'OpenCV / ONNX Runtime / XFeat',
    license: 'Apache-2.0 / MIT',
    notes: 'Multi-angle visual calibration, optical flow, and optional GPU inference.',
  },
  {
    name: 'USGS 3DEP / AWS Terrarium DEM',
    license: 'Public Domain / Open Data',
    notes: '3D terrain elevation tiles with local caching.',
  },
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
  const [activeTab, setActiveTab] = useState<HelpTab>('shortcuts');

  if (!open) return null;

  const tabs: Array<{ id: HelpTab; label: string; icon: React.ReactNode }> = [
    { id: 'shortcuts', label: 'Shortcuts', icon: <Keyboard className="w-3.5 h-3.5" /> },
    { id: 'workflow', label: 'Workflow & Help', icon: <BookOpen className="w-3.5 h-3.5" /> },
    { id: 'disclaimer', label: 'Disclaimer', icon: <ShieldAlert className="w-3.5 h-3.5 text-amber-400" /> },
    { id: 'licenses', label: 'Licenses', icon: <Scale className="w-3.5 h-3.5 text-sky-400" /> },
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[88vh] rounded-xl bg-[#161a22] border border-border shadow-2xl overflow-hidden flex flex-col text-xs"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-[#12151c] shrink-0">
          <span className="text-sm font-semibold text-white flex items-center gap-2">
            <HelpCircle className="w-4 h-4 text-sky-400" />
            Help, Disclaimers &amp; Licenses
          </span>
          <button onClick={onClose} className="text-slate-400 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sub-Tabs */}
        <div className="grid grid-cols-4 border-b border-border bg-[#131720] shrink-0 text-[11px] font-semibold">
          {tabs.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center justify-center gap-1.5 py-2.5 border-b-2 transition ${
                  isActive
                    ? 'border-sky-400 text-white bg-[#1a202d]'
                    : 'border-transparent text-slate-400 hover:text-slate-200 hover:bg-[#171c27]'
                }`}
              >
                {tab.icon}
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Tab Body */}
        <div className="p-4 space-y-4 overflow-y-auto flex-1">
          {activeTab === 'shortcuts' && (
            <>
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
                title="Project & Media Bins"
                icon={<Sparkles className="w-3.5 h-3.5 text-amber-400" />}
                rows={PROJECT_SHORTCUTS}
              />
            </>
          )}

          {activeTab === 'workflow' && (
            <div className="space-y-3">
              <div className="p-3.5 rounded-lg bg-surface/70 border border-border/80 space-y-2">
                <div className="font-semibold text-slate-100 text-xs">
                  Quick 4-Step Workflow
                </div>
                <ol className="list-decimal list-inside space-y-1.5 text-[11px] text-slate-300 leading-relaxed">
                  <li>
                    <b>Import Media &amp; KML/KMZ:</b> Drag drone clips and <code className="text-emerald-300">.kmz/.kml</code> lot files directly into the Left Media Bins (or use <b>1. Load Videos</b> &amp; <b>2. Add KML/KMZ</b>).
                  </li>
                  <li>
                    <b>Auto-Track &amp; Fine-Tune:</b> DJI telemetry clips lock and auto-calibrate automatically in the background queue. Fine-tune directly in the 3D viewport by dragging lots/labels, or use <b>3. Auto-Track &amp; Align</b> for non-DJI footage.
                  </li>
                  <li>
                    <b>Style &amp; Time:</b> Lot/label colors, fonts, and animations sync across all clips in the same KML bin, while each clip keeps its own camera track, label scale/orientation, visibility, and Work Range (<KeyBadge label="I" /> / <KeyBadge label="O" />, plus <b>Trim / Release</b>). Use <KeyBadge label="Ctrl" />+<KeyBadge label="A" /> and <KeyBadge label="[" /> / <KeyBadge label="]" /> to trim all visible tracks at once.
                  </li>
                  <li>
                    <b>Single or Batch Export:</b> Click <b>4. Export</b> (or <KeyBadge label="Shift" /> / <KeyBadge label="Ctrl" />-select multiple clips in the bin) to render straight-alpha ProRes 4444 <code className="text-slate-200">.mov</code>, baked <code className="text-slate-200">.mp4</code> previews, or PNG sequences.
                  </li>
                </ol>
              </div>

              <div className="p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-[11px] text-emerald-100/90 space-y-1.5">
                <div className="font-semibold text-emerald-300">
                  DaVinci Resolve Auto-Sync Workflow
                </div>
                <p className="text-slate-300 leading-relaxed">
                  Trim each clip&apos;s <b>Work Range</b> with <KeyBadge label="I" /> / <KeyBadge label="O" /> and
                  export <b>Apple ProRes 4444 (.mov)</b>. Each overlay exports as{' '}
                  <code className="text-emerald-200">&lt;clipname&gt;_overlay.mov</code> with exact
                  offset SMPTE timecode—in DaVinci Resolve, select both the raw clip and overlay on
                  Track 1 &amp; 2 → right-click → <b>Auto Align Clips → Based on Timecode</b>.
                </p>
              </div>

              <div className="p-3.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-100/90 space-y-1">
                <div className="font-semibold text-amber-300">
                  Workspace Tips
                </div>
                <p className="text-slate-300 leading-relaxed">
                  Hover over the left or right vertical divider bar to resize or collapse/expand the
                  Media Bins and Inspector panels. Open <b>Settings</b> (gear icon) anytime to view
                  or clear cached 60fps video proxies and elevation/satellite tiles.
                </p>
              </div>
            </div>
          )}

          {activeTab === 'disclaimer' && (
            <div className="space-y-3">
              <div className="p-4 rounded-lg bg-amber-500/15 border border-amber-400/50 space-y-2.5">
                <div className="flex items-center gap-2 text-amber-200 font-semibold text-xs">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                  Illustration Purposes Only — Not a Land Survey
                </div>
                <p className="text-[11.5px] text-slate-200 leading-relaxed">
                  All parcel boundaries, lot overlays, elevation profiles, and geographic labels
                  generated by <b>Drone Lot Overlays</b> are <b>approximate visual representations
                  for illustration and marketing purposes only</b>.
                </p>
                <p className="text-[11.5px] text-slate-200 leading-relaxed">
                  They are <b>not a legal land survey</b>, do not establish property lines, easements,
                  or setbacks, and are <b>not a replacement for a licensed land surveyor</b>. Actual
                  boundaries may differ due to consumer drone GPS drift, terrain elevation (DEM)
                  resolution, lens distortion, KML/GIS source inaccuracies, and manual visual
                  alignment.
                </p>
              </div>

              <div className="p-3.5 rounded-lg bg-sky-500/10 border border-sky-400/35 space-y-2">
                <div className="font-semibold text-sky-200 text-xs">
                  Reminder for Finished Client Videos
                </div>
                <p className="text-[11px] text-slate-300 leading-relaxed">
                  When delivering finished videos or stills containing lot overlays to clients,
                  brokerages, or listing platforms, <b>always remind the client to include an
                  on-screen or caption disclaimer</b> stating that boundary lines are approximate
                  and for illustration purposes only.
                </p>
                <div className="p-2.5 rounded bg-[#0e1117] border border-slate-700/80 font-mono text-[10.5px] text-slate-200 select-all">
                  &ldquo;Boundary lines shown are approximate and for illustration purposes only. Not a legal survey; verify all property lines with a licensed surveyor.&rdquo;
                </div>
              </div>
            </div>
          )}

          {activeTab === 'licenses' && (
            <div className="space-y-3">
              <div className="p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-400/35 space-y-1.5 text-[11px]">
                <div className="font-semibold text-emerald-200">
                  Drone Lot Overlays — GNU GPL v3.0
                </div>
                <p className="text-slate-300 leading-relaxed">
                  <b>Drone Lot Overlays</b> is free, open-source software licensed under the{' '}
                  <b>GNU General Public License v3.0 (GPL-3.0)</b>. See the{' '}
                  <code className="text-emerald-200">LICENSE</code> file in the repository for full
                  terms.
                </p>
              </div>

              <div className="p-3.5 rounded-lg bg-sky-500/10 border border-sky-400/35 space-y-1.5 text-[11px]">
                <div className="font-semibold text-sky-200">
                  FFmpeg LGPL v2.1+ License Notice
                </div>
                <p className="text-slate-300 leading-relaxed">
                  This software uses code and binaries of <b>FFmpeg</b> (
                  <span className="text-sky-300">https://ffmpeg.org</span>) licensed under the{' '}
                  <b>GNU Lesser General Public License (LGPL) version 2.1 or later</b>. FFmpeg is
                  built as an LGPL shared binary without <code className="text-slate-200">--enable-gpl</code>{' '}
                  or non-free codecs. FFmpeg is a trademark of Fabrice Bellard.
                </p>
              </div>

              <div className="rounded-lg bg-surface/70 border border-border/80 divide-y divide-border/50">
                {THIRD_PARTY_LICENSES.map((item) => (
                  <div key={item.name} className="px-3 py-2 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-100 text-[11px]">{item.name}</span>
                      <span className="px-1.5 py-0.5 rounded bg-[#0f131a] border border-slate-700 font-mono text-[10px] text-emerald-300 shrink-0">
                        {item.license}
                      </span>
                    </div>
                    <p className="text-[10.5px] text-slate-400 leading-snug">{item.notes}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer with Always-Visible FFmpeg LGPL Attribution */}
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-t border-border bg-[#12151c] shrink-0">
          <div className="text-[10px] text-slate-400 leading-snug">
            Uses <b>FFmpeg</b> licensed under{' '}
            <button
              type="button"
              onClick={() => setActiveTab('licenses')}
              className="text-sky-300 hover:underline"
            >
              LGPL v2.1+
            </button>{' '}
            · Lot overlays are for{' '}
            <button
              type="button"
              onClick={() => setActiveTab('disclaimer')}
              className="text-amber-300 hover:underline"
            >
              illustration only
            </button>
            .
          </div>
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-100 font-medium shrink-0"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
