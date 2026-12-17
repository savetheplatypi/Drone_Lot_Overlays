import React, { useRef, useState } from 'react';
import { CheckCircle2, Download, X } from 'lucide-react';
import type { ExportCodecPreset } from '@shared/schema/project.schema';
import { useProjectStore } from '../store/projectStore';
import { runAlphaExport } from '../three/AlphaExporter';

interface ExportDialogProps {
  open: boolean;
  onClose: () => void;
}

export const ExportDialog: React.FC<ExportDialogProps> = ({ open, onClose }) => {
  const { project, terrainGrid, trimStartFrame, trimEndFrame } = useProjectStore();
  const [codec, setCodec] = useState<ExportCodecPreset>('prores_4444');
  const [rangeMode, setRangeMode] = useState<'work_range' | 'full_clip'>('work_range');
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [frameStatus, setFrameStatus] = useState('');
  const [donePath, setDonePath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  if (!open) return null;
  const video = project.sourceVideo;
  const maxClipFrame = video ? Math.max(0, video.frameCount - 1) : trimEndFrame;
  const isTrimmed = trimStartFrame > 0 || trimEndFrame < maxClipFrame;
  const exportStart = rangeMode === 'full_clip' ? 0 : trimStartFrame;
  const exportEnd = rangeMode === 'full_clip' ? maxClipFrame : trimEndFrame;
  const exportFrameCount = Math.max(1, exportEnd - exportStart + 1);

  const handleStartExport = async () => {
    if (!video || !window.lotDesktop) return;
    // Derive exact source clip basename (e.g., "DJI_20261003083906_0197_D") so DaVinci Resolve
    // overlays immediately match their source drone clip!
    const rawFileName = video.path.split(/[\\/]/).pop() ?? 'Lot';
    const sourceStem = rawFileName.replace(/\.[^.]+$/, '') || 'Lot';
    const ext = codec === 'preview_mp4' ? 'mp4' : codec === 'png_sequence' ? '' : 'mov';
    const outPath = await window.lotDesktop.saveExportDialog(
      codec,
      ext ? `${sourceStem}_overlay.${ext}` : `${sourceStem}_overlay_PNG`
    );
    if (!outPath) return;

    setExporting(true);
    setProgress(0);
    setDonePath(null);
    setError(null);
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    try {
      const res = await runAlphaExport({
        project,
        terrainGrid,
        codec,
        outputPath: outPath,
        startFrame: exportStart,
        endFrame: exportEnd,
        signal: ctrl.signal,
        onProgress: (pct, curr, total) => {
          setProgress(pct);
          setFrameStatus(`Rendering frame ${curr} / ${total} (${video.width}×${video.height} RGBA)`);
        },
      });
      setDonePath(res.outputPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
      abortRef.current = null;
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-xl bg-[#161a22] border border-border shadow-2xl overflow-hidden text-xs">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-[#12151c]">
          <span className="text-sm font-semibold text-white flex items-center gap-2">
            <Download className="w-4 h-4 text-red-400" />
            Export Alpha Overlay
          </span>
          <button
            disabled={exporting}
            onClick={onClose}
            className="text-slate-400 hover:text-white disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          {video && (
            <div className="space-y-2">
              <div className="p-2.5 rounded bg-surface border border-border flex justify-between text-[11px]">
                <span className="text-slate-400">Source Sync:</span>
                <span className="font-mono text-slate-200">
                  {video.width}×{video.height} · {video.fps.toFixed(2)} fps ({video.fpsNum}/
                  {video.fpsDen}) · {exportFrameCount} frames ({(exportFrameCount / video.fps).toFixed(1)}s)
                </span>
              </div>

              {/* Export Range Choice for DaVinci Resolve Sync */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => setRangeMode('work_range')}
                  className={`p-2 rounded border text-left transition ${
                    rangeMode === 'work_range'
                      ? 'bg-amber-500/15 border-amber-400/60 text-amber-100'
                      : 'bg-surface border-border text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  <div className="font-semibold text-[11px]">
                    Work Range (F{trimStartFrame}–F{trimEndFrame})
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    {isTrimmed
                      ? 'Fastest render · embeds exact offset timecode for DaVinci Auto-Align.'
                      : 'Matches full clip length.'}
                  </div>
                </button>
                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => setRangeMode('full_clip')}
                  className={`p-2 rounded border text-left transition ${
                    rangeMode === 'full_clip'
                      ? 'bg-amber-500/15 border-amber-400/60 text-amber-100'
                      : 'bg-surface border-border text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  <div className="font-semibold text-[11px]">
                    Full Clip Length (F0–F{maxClipFrame})
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    Drop flush at Frame 0 in DaVinci Track 2 (empty frames encode fast).
                  </div>
                </button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
              Codec Preset
            </span>
            {[
              {
                id: 'prores_4444' as const,
                title: 'Apple ProRes 4444 (.mov Straight Alpha) — Recommended',
                desc: '10-bit/12-bit RGBA alpha, silky real-time 4K 60fps playback in DaVinci Resolve, Premiere & AE.',
              },
              {
                id: 'qtrle_animation' as const,
                title: 'QuickTime Animation (.mov qtrle Straight Alpha)',
                desc: 'Lossless RLE ARGB alpha codec for legacy workflows.',
              },
              {
                id: 'preview_mp4' as const,
                title: 'Baked Client Preview (.mp4 H.264)',
                desc: 'Composites the lot overlay directly onto the drone video for instant client review.',
              },
              {
                id: 'png_sequence' as const,
                title: 'Lossless PNG Sequence (.png RGBA)',
                desc: 'Individual transparent PNG frames.',
              },
            ].map((opt) => (
              <label
                key={opt.id}
                className={`block p-2.5 rounded border cursor-pointer transition ${
                  codec === opt.id
                    ? 'bg-red-500/15 border-red-500/60'
                    : 'bg-surface border-border hover:bg-slate-800'
                }`}
              >
                <div className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="codec"
                    checked={codec === opt.id}
                    disabled={exporting}
                    onChange={() => setCodec(opt.id)}
                  />
                  <span className="font-semibold text-slate-100">{opt.title}</span>
                </div>
                <p className="text-[11px] text-slate-400 ml-5 mt-0.5">{opt.desc}</p>
              </label>
            ))}
          </div>

          {exporting && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-[11px]">
                <span className="text-slate-300">{frameStatus}</span>
                <span className="font-mono text-red-400">{Math.round(progress * 100)}%</span>
              </div>
              <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  style={{ width: `${Math.round(progress * 100)}%` }}
                  className="h-full bg-red-500 transition-all duration-100"
                />
              </div>
            </div>
          )}

          {donePath && (
            <div className="p-2.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-200 flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="break-all">
                <div className="font-semibold">Export Complete!</div>
                <div className="text-[11px] opacity-85">{donePath}</div>
              </div>
            </div>
          )}

          {error && (
            <div className="p-2.5 rounded bg-red-500/15 border border-red-500/40 text-red-300">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            {exporting ? (
              <button
                onClick={() => abortRef.current?.abort()}
                className="px-4 py-2 rounded bg-slate-700 hover:bg-slate-600 text-white font-medium"
              >
                Cancel Export
              </button>
            ) : (
              <>
                <button
                  onClick={onClose}
                  className="px-4 py-2 rounded bg-surface border border-border hover:bg-slate-800 text-slate-200"
                >
                  Close
                </button>
                <button
                  disabled={!video || !project.cameraTrack}
                  onClick={handleStartExport}
                  className="px-4 py-2 rounded bg-red-600 hover:bg-red-500 disabled:bg-slate-700 text-white font-semibold"
                >
                  Choose Output & Export
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
