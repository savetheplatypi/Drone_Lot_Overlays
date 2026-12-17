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
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [frameStatus, setFrameStatus] = useState('');
  const [donePath, setDonePath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  if (!open) return null;
  const video = project.sourceVideo;

  const handleStartExport = async () => {
    if (!video || !window.lotDesktop) return;
    const lotName = project.lots.find((l) => l.visible)?.name ?? 'Lot_Overlay';
    const cleanName = lotName.replace(/[^a-zA-Z0-9_-]+/g, '_');
    const ext = codec === 'preview_mp4' ? 'mp4' : codec === 'png_sequence' ? '' : 'mov';
    const outPath = await window.lotDesktop.saveExportDialog(
      codec,
      ext ? `${cleanName}_Overlay.${ext}` : `${cleanName}_PNG`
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
        startFrame: trimStartFrame,
        endFrame: trimEndFrame,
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
            <div className="p-2.5 rounded bg-surface border border-border flex justify-between text-[11px]">
              <span className="text-slate-400">Source Sync:</span>
              <span className="font-mono text-slate-200">
                {video.width}×{video.height} · {video.fps.toFixed(2)} fps ({video.fpsNum}/
                {video.fpsDen}) · {trimEndFrame - trimStartFrame + 1} frames
              </span>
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
