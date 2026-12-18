import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCode2,
  Film,
  FolderOpen,
  FolderOutput,
  Layers,
  Loader2,
  X,
} from 'lucide-react';
import type { ExportCodecPreset, KmlBin, ProjectClip } from '@shared/schema/project.schema';
import { useProjectStore } from '../store/projectStore';
import { runAlphaExport } from '../three/AlphaExporter';
import { fetchTopoContours } from '../services/sidecarClient';
import { buildMaterializedLotProject } from '../utils/projectBins';
import { generateFcp7ProjectXml, type NleXmlClipSpec } from '../utils/nleXmlExport';

interface ExportDialogProps {
  open: boolean;
  onClose: () => void;
}

type ExportScope = 'selected' | 'active_clip' | 'active_bin' | 'all_clips';

type QueueItemStatus = 'pending' | 'queued' | 'rendering' | 'done' | 'skipped' | 'error';

interface QueueItemProgress {
  status: QueueItemStatus;
  pct: number;
  detail?: string;
  outputPath?: string;
  error?: string;
}

interface ScopedClipEntry {
  bin: KmlBin;
  clip: ProjectClip;
  tracked: boolean;
  workStart: number;
  workEnd: number;
  maxFrame: number;
  fps: number;
}

const LAST_EXPORT_DIR_KEY = 'dlo_last_export_dir_v1';
const EXPORT_NLE_XML_KEY = 'dlo_export_nle_xml_v1';
const SKIP_OVERWRITE_WARN_KEY = 'dlo_skip_overwrite_warn_v1';

function sanitizeFileStem(name: string): string {
  return (
    name
      .replace(/[<>:"/\\|?*]+/g, '_')
      .replace(/\s+/g, '_')
      .replace(/^_+|_+$/g, '') || 'Drone_Lot_Overlays'
  );
}

function joinOutputPath(dir: string, fileName: string): string {
  const sep = dir.includes('\\') ? '\\' : '/';
  return dir.endsWith('\\') || dir.endsWith('/') ? `${dir}${fileName}` : `${dir}${sep}${fileName}`;
}

function parentDirOf(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/'));
  return idx > 0 ? filePath.slice(0, idx) : '';
}

function getOutputExtension(codec: ExportCodecPreset): string {
  return codec === 'preview_mp4' ? 'mp4' : codec === 'png_sequence' ? '' : 'mov';
}

function buildOverlayFilename(videoPath: string, fallbackName: string, codec: ExportCodecPreset, suffix = ''): string {
  const rawName = videoPath.split(/[\\/]/).pop() ?? fallbackName;
  const stem = rawName.replace(/\.[^.]+$/, '') || 'Lot';
  const ext = getOutputExtension(codec);
  return ext ? `${stem}${suffix}_overlay.${ext}` : `${stem}${suffix}_overlay_PNG`;
}

export const ExportDialog: React.FC<ExportDialogProps> = ({ open, onClose }) => {
  const {
    project,
    terrainGrid,
    terrainGridByBin,
    clipRuntime,
    selectedClipIds,
    trimStartFrame,
    trimEndFrame,
    getSnapshotForSave,
    setTerrainGridForBin,
  } = useProjectStore();

  const [codec, setCodec] = useState<ExportCodecPreset>('prores_4444');
  const [rangeMode, setRangeMode] = useState<'work_range' | 'full_clip'>('work_range');
  const [scope, setScope] = useState<ExportScope>('active_clip');
  const [saveNextToSource, setSaveNextToSource] = useState(false);
  const [autoNumberExisting, setAutoNumberExisting] = useState(false);
  const [exportNleXml, setExportNleXml] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(EXPORT_NLE_XML_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [outputDir, setOutputDir] = useState<string>(() => {
    try {
      return window.localStorage.getItem(LAST_EXPORT_DIR_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [excludedClipIds, setExcludedClipIds] = useState<Record<string, boolean>>({});
  const [queueProgress, setQueueProgress] = useState<Record<string, QueueItemProgress>>({});
  const [exporting, setExporting] = useState(false);
  const [overallProgress, setOverallProgress] = useState(0);
  const [frameStatus, setFrameStatus] = useState('');
  const [donePaths, setDonePaths] = useState<string[]>([]);
  const [doneXmlPath, setDoneXmlPath] = useState<string | null>(null);
  const [lastOpenedDir, setLastOpenedDir] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [overwritePrompt, setOverwritePrompt] = useState<{
    existingFiles: string[];
    targetDir: string;
  } | null>(null);
  const [dontWarnOverwrite, setDontWarnOverwrite] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const handleToggleExportXml = (checked: boolean) => {
    setExportNleXml(checked);
    try {
      window.localStorage.setItem(EXPORT_NLE_XML_KEY, checked ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
  };

  const isMac =
    window.lotDesktop?.platform === 'darwin' ||
    (typeof navigator !== 'undefined' && /mac/i.test(navigator.platform));
  const openFolderLabel = isMac ? 'Open in Finder' : 'Open Output Folder';

  const bins = project.kmlBins ?? [];
  const activeBin = bins.find((b) => b.id === project.activeBinId) ?? null;
  const activeClipReady = Boolean(project.sourceVideo && project.cameraTrack?.frames?.length);

  const buildEntry = (bin: KmlBin, clip: ProjectClip): ScopedClipEntry => {
    const isActive = clip.id === project.activeClipId;
    const vMeta = isActive ? project.sourceVideo ?? clip.sourceVideo : clip.sourceVideo;
    const maxFrame = vMeta ? Math.max(1, vMeta.frameCount - 1) : Math.max(1, clip.trimEndFrame);
    const tracked = isActive
      ? activeClipReady
      : Boolean(clip.sourceVideo && clip.cameraTrack?.frames?.length);
    const workStart = isActive ? trimStartFrame : clip.trimStartFrame;
    const workEnd = Math.min(maxFrame, isActive ? trimEndFrame : clip.trimEndFrame);
    return {
      bin,
      clip,
      tracked,
      workStart: Math.max(0, Math.min(workStart, Math.max(0, workEnd - 1))),
      workEnd: Math.max(1, workEnd),
      maxFrame,
      fps: vMeta?.fps ?? 29.97,
    };
  };

  const allClipEntries: ScopedClipEntry[] = useMemo(() => {
    const out: ScopedClipEntry[] = [];
    for (const b of bins) {
      for (const c of b.clips) {
        out.push(buildEntry(b, c));
      }
    }
    return out;
  }, [bins, project.activeClipId, project.sourceVideo, project.cameraTrack, trimStartFrame, trimEndFrame]);

  const selectedSet = useMemo(() => new Set(selectedClipIds), [selectedClipIds]);
  const selectedEntries = useMemo(
    () => allClipEntries.filter((e) => selectedSet.has(e.clip.id)),
    [allClipEntries, selectedSet]
  );
  const activeBinEntries = useMemo(
    () => (activeBin ? allClipEntries.filter((e) => e.bin.id === activeBin.id) : []),
    [allClipEntries, activeBin]
  );

  // Initialize scope & reset transient progress whenever the dialog opens
  useEffect(() => {
    if (!open) return;
    setDonePaths([]);
    setDoneXmlPath(null);
    setOverwritePrompt(null);
    setDontWarnOverwrite(false);
    setError(null);
    setQueueProgress({});
    setExcludedClipIds({});
    setOverallProgress(0);
    setFrameStatus('');

    if (selectedEntries.length >= 2) {
      setScope('selected');
    } else if (activeClipReady) {
      setScope('active_clip');
    } else if (activeBinEntries.some((e) => e.tracked)) {
      setScope('active_bin');
    } else if (allClipEntries.some((e) => e.tracked)) {
      setScope('all_clips');
    } else {
      setScope('active_clip');
    }
  }, [open]);

  if (!open) return null;

  const video = project.sourceVideo;
  const maxClipFrame = video ? Math.max(0, video.frameCount - 1) : trimEndFrame;
  const isTrimmed = trimStartFrame > 0 || trimEndFrame < maxClipFrame;
  const exportStart = rangeMode === 'full_clip' ? 0 : trimStartFrame;
  const exportEnd = rangeMode === 'full_clip' ? maxClipFrame : trimEndFrame;
  const exportFrameCount = Math.max(1, exportEnd - exportStart + 1);

  const isBatchScope = scope !== 'active_clip';
  const batchEntries: ScopedClipEntry[] =
    scope === 'selected'
      ? selectedEntries
      : scope === 'active_bin'
        ? activeBinEntries
        : allClipEntries;

  const checkedReadyEntries = batchEntries.filter(
    (e) => e.tracked && !excludedClipIds[e.clip.id]
  );
  const untrackedCount = batchEntries.filter((e) => !e.tracked).length;
  const canStart = isBatchScope ? checkedReadyEntries.length > 0 : activeClipReady;
  const showScopeBar = allClipEntries.length > 1 || selectedEntries.length > 1;

  const handleChooseOutputDir = async (): Promise<string | null> => {
    if (!window.lotDesktop) return null;
    const picked = await window.lotDesktop.openDirectoryDialog(
      `Select Output Folder (${checkedReadyEntries.length} clip${checkedReadyEntries.length === 1 ? '' : 's'})`
    );
    if (picked) {
      setOutputDir(picked);
      try {
        window.localStorage.setItem(LAST_EXPORT_DIR_KEY, picked);
      } catch {
        // Ignore storage errors
      }
    }
    return picked;
  };

  const resolveUniqueOutputPath = async (
    dir: string,
    videoPath: string,
    fallbackName: string,
    usedInRun: Set<string>,
    useAutoNumber = autoNumberExisting
  ): Promise<string> => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const suffix = attempt === 0 ? '' : `_${attempt + 1}`;
      const fileName = buildOverlayFilename(videoPath, fallbackName, codec, suffix);
      const fullPath = joinOutputPath(dir, fileName);
      const normKey = fullPath.toLowerCase();
      if (usedInRun.has(normKey)) continue;
      if (useAutoNumber && window.lotDesktop?.fileExists) {
        const exists = await window.lotDesktop.fileExists(fullPath);
        if (exists) continue;
      }
      usedInRun.add(normKey);
      return fullPath;
    }
    const fallbackFile = buildOverlayFilename(
      videoPath,
      fallbackName,
      codec,
      `_${Date.now().toString(36)}`
    );
    return joinOutputPath(dir, fallbackFile);
  };

  const executeBatchExport = async (targetDir: string, useAutoNumber: boolean) => {
    if (!window.lotDesktop || checkedReadyEntries.length === 0) return;

    const snapshot = getSnapshotForSave();
    setExporting(true);
    setOverallProgress(0);
    setDonePaths([]);
    setDoneXmlPath(null);
    setError(null);

    // Seed initial queue statuses for all rows in this batch
    const initialProgress: Record<string, QueueItemProgress> = {};
    for (const entry of batchEntries) {
      const included = entry.tracked && !excludedClipIds[entry.clip.id];
      initialProgress[entry.clip.id] = {
        status: included ? 'queued' : 'skipped',
        pct: 0,
        detail: entry.tracked ? (included ? 'Queued' : 'Excluded') : 'Not tracked',
      };
    }
    setQueueProgress(initialProgress);

    const ctrl = new AbortController();
    abortRef.current = ctrl;

    const exported: string[] = [];
    const xmlSpecs: NleXmlClipSpec[] = [];
    const usedPaths = new Set<string>();
    const totalClips = checkedReadyEntries.length;

    const writeBatchXmlIfNeeded = async () => {
      if (!exportNleXml || codec === 'png_sequence' || xmlSpecs.length === 0 || !window.lotDesktop) {
        return;
      }
      const xmlDir = saveNextToSource
        ? parentDirOf(exported[0]) || targetDir
        : targetDir;
      if (!xmlDir) return;
      const baseTitle =
        scope === 'active_bin' && activeBin?.name
          ? activeBin.name
          : snapshot.name || 'Drone Lot Overlays';
      const stem = sanitizeFileStem(baseTitle);
      let xmlPath = joinOutputPath(xmlDir, `${stem}_NLE_Sync.xml`);
      if (useAutoNumber && window.lotDesktop.fileExists) {
        for (let attempt = 0; attempt < 200; attempt++) {
          const suffix = attempt === 0 ? '' : `_${attempt + 1}`;
          const cand = joinOutputPath(xmlDir, `${stem}_NLE_Sync${suffix}.xml`);
          if (!(await window.lotDesktop.fileExists(cand))) {
            xmlPath = cand;
            break;
          }
        }
      }
      const xmlContent = generateFcp7ProjectXml(baseTitle, xmlSpecs);
      await window.lotDesktop.writeTextFile(xmlPath, xmlContent);
      setDoneXmlPath(xmlPath);
    };

    try {
      for (let idx = 0; idx < totalClips; idx++) {
        if (ctrl.signal.aborted) {
          throw new Error('Batch export cancelled by user.');
        }

        const entry = checkedReadyEntries[idx];
        const { bin, clip } = entry;
        const built = buildMaterializedLotProject(snapshot, bin.id, clip.id);
        if (!built || !built.materialized.sourceVideo || !built.materialized.cameraTrack) {
          setQueueProgress((prev) => ({
            ...prev,
            [clip.id]: { status: 'skipped', pct: 0, detail: 'Not tracked' },
          }));
          continue;
        }

        const clipVideo = built.materialized.sourceVideo;
        const clipMaxF = Math.max(0, clipVideo.frameCount - 1);
        const cStart = rangeMode === 'full_clip' ? 0 : built.trimStartFrame;
        const cEnd = rangeMode === 'full_clip' ? clipMaxF : built.trimEndFrame;

        setQueueProgress((prev) => ({
          ...prev,
          [clip.id]: { status: 'rendering', pct: 0, detail: 'Preparing 3D terrain...' },
        }));

        // Reuse or fetch DEM terrain grid for this KML bin
        let binTerrain = terrainGridByBin[bin.id] ?? null;
        if (!binTerrain && bin.originWgs84) {
          setFrameStatus(
            `Clip ${idx + 1}/${totalClips} (${clip.name}): Loading 3D DEM terrain for ${bin.name}...`
          );
          try {
            const topo = await fetchTopoContours({
              originWgs84: bin.originWgs84,
              radiusMeters: 420,
              intervalMeters: 10,
              demProvider: snapshot.mapSettings.demProvider,
              mapboxToken: snapshot.mapSettings.mapboxToken,
            });
            if (topo.terrainGrid) {
              binTerrain = topo.terrainGrid;
              setTerrainGridForBin(bin.id, topo.terrainGrid);
            }
          } catch {
            // Proceed cleanly if DEM fetch fails offline
          }
        }

        const destDir = saveNextToSource
          ? parentDirOf(clipVideo.path) || targetDir
          : targetDir;
        const outPath = await resolveUniqueOutputPath(
          destDir,
          clipVideo.path,
          clip.name,
          usedPaths,
          useAutoNumber
        );

        try {
          const res = await runAlphaExport({
            project: built.materialized,
            terrainGrid: binTerrain,
            codec,
            outputPath: outPath,
            startFrame: cStart,
            endFrame: cEnd,
            signal: ctrl.signal,
            onProgress: (pct, curr, total) => {
              const overall = (idx + pct) / totalClips;
              setOverallProgress(overall);
              setFrameStatus(
                `Clip ${idx + 1}/${totalClips} (${clip.name}): Frame ${curr}/${total} (${clipVideo.width}×${clipVideo.height} RGBA)`
              );
              setQueueProgress((prev) => ({
                ...prev,
                [clip.id]: {
                  status: 'rendering',
                  pct,
                  detail: `Frame ${curr}/${total}`,
                },
              }));
            },
          });

          exported.push(res.outputPath);
          const rawClipFile = clipVideo.path.split(/[\\/]/).pop() ?? clip.name;
          const seqStem = rawClipFile.replace(/\.[^.]+$/, '') || clip.name;
          xmlSpecs.push({
            sequenceName: seqStem,
            sourceVideo: clipVideo,
            overlayPath: res.outputPath,
            codec,
            startFrame: cStart,
            endFrame: cEnd,
          });
          setQueueProgress((prev) => ({
            ...prev,
            [clip.id]: {
              status: 'done',
              pct: 1,
              detail: 'Exported',
              outputPath: res.outputPath,
            },
          }));
        } catch (clipErr) {
          if (ctrl.signal.aborted) {
            throw clipErr;
          }
          const msg = clipErr instanceof Error ? clipErr.message : String(clipErr);
          setQueueProgress((prev) => ({
            ...prev,
            [clip.id]: {
              status: 'error',
              pct: 0,
              detail: 'Failed',
              error: msg,
            },
          }));
        }
      }

      await writeBatchXmlIfNeeded();
      setOverallProgress(1);
      setDonePaths(exported);
      setLastOpenedDir(
        saveNextToSource
          ? exported[0]
            ? parentDirOf(exported[0])
            : null
          : targetDir || null
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      if (exported.length > 0) {
        await writeBatchXmlIfNeeded().catch(() => {});
        setDonePaths(exported);
        setLastOpenedDir(
          saveNextToSource ? parentDirOf(exported[0]) : targetDir || null
        );
      }
    } finally {
      setExporting(false);
      abortRef.current = null;
    }
  };

  const handleStartExport = async () => {
    if (!window.lotDesktop) return;

    // 1. Single Active Clip Export
    if (!isBatchScope) {
      if (!video) return;
      const defaultName = buildOverlayFilename(video.path, 'Lot', codec);
      const outPath = await window.lotDesktop.saveExportDialog(codec, defaultName);
      if (!outPath) return;

      setExporting(true);
      setOverallProgress(0);
      setDonePaths([]);
      setDoneXmlPath(null);
      setLastOpenedDir(parentDirOf(outPath));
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
            setOverallProgress(pct);
            setFrameStatus(
              `Rendering frame ${curr} / ${total} (${video.width}×${video.height} RGBA)`
            );
          },
        });
        setDonePaths([res.outputPath]);

        if (exportNleXml && codec !== 'png_sequence') {
          const rawName = video.path.split(/[\\/]/).pop() ?? 'Clip';
          const seqStem = rawName.replace(/\.[^.]+$/, '') || 'Clip';
          const xmlPath = res.outputPath.replace(/\.[^.]+$/, '') + '.xml';
          const xmlContent = generateFcp7ProjectXml(project.name || seqStem, [
            {
              sequenceName: seqStem,
              sourceVideo: video,
              overlayPath: res.outputPath,
              codec,
              startFrame: exportStart,
              endFrame: exportEnd,
            },
          ]);
          await window.lotDesktop.writeTextFile(xmlPath, xmlContent);
          setDoneXmlPath(xmlPath);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setExporting(false);
        abortRef.current = null;
      }
      return;
    }

    // 2. Batch Export Queue
    if (checkedReadyEntries.length === 0) return;

    let targetDir = outputDir;
    if (!saveNextToSource && !targetDir) {
      const picked = await handleChooseOutputDir();
      if (!picked) return;
      targetDir = picked;
    }

    // Check for existing files that would be overwritten (unless Auto-Number or user opted out of warnings)
    const skipWarn = (() => {
      try {
        return window.localStorage.getItem(SKIP_OVERWRITE_WARN_KEY) === '1';
      } catch {
        return false;
      }
    })();

    if (!autoNumberExisting && !skipWarn && window.lotDesktop.fileExists) {
      const existing: string[] = [];
      const checkedSet = new Set<string>();
      for (const entry of checkedReadyEntries) {
        const clipPath = entry.clip.sourceVideo?.path ?? entry.clip.videoPath;
        const destDir = saveNextToSource ? parentDirOf(clipPath) || targetDir : targetDir;
        if (!destDir) continue;
        const fname = buildOverlayFilename(clipPath, entry.clip.name, codec);
        const full = joinOutputPath(destDir, fname);
        const key = full.toLowerCase();
        if (checkedSet.has(key)) continue;
        checkedSet.add(key);
        if (await window.lotDesktop.fileExists(full)) {
          existing.push(fname);
        }
      }
      if (exportNleXml && codec !== 'png_sequence') {
        const firstPath =
          checkedReadyEntries[0]?.clip.sourceVideo?.path ??
          checkedReadyEntries[0]?.clip.videoPath ??
          '';
        const xmlDir = saveNextToSource ? parentDirOf(firstPath) || targetDir : targetDir;
        if (xmlDir) {
          const baseTitle =
            scope === 'active_bin' && activeBin?.name
              ? activeBin.name
              : project.name || 'Drone Lot Overlays';
          const xmlName = `${sanitizeFileStem(baseTitle)}_NLE_Sync.xml`;
          const xmlFull = joinOutputPath(xmlDir, xmlName);
          if (await window.lotDesktop.fileExists(xmlFull)) {
            existing.push(xmlName);
          }
        }
      }
      if (existing.length > 0) {
        setDontWarnOverwrite(false);
        setOverwritePrompt({ existingFiles: existing, targetDir });
        return;
      }
    }

    await executeBatchExport(targetDir, autoNumberExisting);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4 backdrop-blur-[1px]">
      <div className="w-full max-w-2xl max-h-[90vh] rounded-xl bg-[#161a22] border border-border shadow-2xl overflow-hidden flex flex-col text-xs">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-[#12151c] shrink-0">
          <span className="text-sm font-semibold text-white flex items-center gap-2">
            <Download className="w-4 h-4 text-red-400" />
            {isBatchScope ? 'Batch Export Queue' : 'Export Alpha Overlay'}
          </span>
          <button
            disabled={exporting}
            onClick={onClose}
            className="text-slate-400 hover:text-white disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-4 space-y-4 overflow-y-auto">
          {/* Export Scope Selector */}
          {showScopeBar && (
            <div className="space-y-1.5">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-emerald-400" />
                Export Scope
              </span>
              <div
                className={`grid gap-1.5 ${
                  selectedEntries.length >= 2 ? 'grid-cols-4' : 'grid-cols-3'
                }`}
              >
                {selectedEntries.length >= 2 && (
                  <button
                    type="button"
                    disabled={exporting}
                    onClick={() => setScope('selected')}
                    className={`p-2 rounded border text-left transition disabled:opacity-35 ${
                      scope === 'selected'
                        ? 'bg-sky-500/20 border-sky-400/70 text-sky-100'
                        : 'bg-surface border-border text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <div className="font-semibold text-[11px]">
                      Selected ({selectedEntries.length})
                    </div>
                    <div className="text-[10px] text-slate-400 truncate mt-0.5">
                      {selectedEntries.filter((e) => e.tracked).length} tracked
                    </div>
                  </button>
                )}
                <button
                  type="button"
                  disabled={exporting || !activeClipReady}
                  onClick={() => setScope('active_clip')}
                  className={`p-2 rounded border text-left transition disabled:opacity-35 ${
                    scope === 'active_clip'
                      ? 'bg-emerald-500/15 border-emerald-400/60 text-emerald-100'
                      : 'bg-surface border-border text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  <div className="font-semibold text-[11px]">Active Clip</div>
                  <div className="text-[10px] text-slate-400 truncate mt-0.5">
                    {video ? video.path.split(/[\\/]/).pop() : 'None'}
                  </div>
                </button>
                <button
                  type="button"
                  disabled={exporting || activeBinEntries.length === 0}
                  onClick={() => setScope('active_bin')}
                  className={`p-2 rounded border text-left transition disabled:opacity-35 ${
                    scope === 'active_bin'
                      ? 'bg-emerald-500/15 border-emerald-400/60 text-emerald-100'
                      : 'bg-surface border-border text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  <div className="font-semibold text-[11px]">
                    Active Bin ({activeBinEntries.length})
                  </div>
                  <div className="text-[10px] text-slate-400 truncate mt-0.5">
                    {activeBin?.name ?? 'Current bin'}
                  </div>
                </button>
                <button
                  type="button"
                  disabled={exporting || allClipEntries.length === 0}
                  onClick={() => setScope('all_clips')}
                  className={`p-2 rounded border text-left transition disabled:opacity-35 ${
                    scope === 'all_clips'
                      ? 'bg-emerald-500/15 border-emerald-400/60 text-emerald-100'
                      : 'bg-surface border-border text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  <div className="font-semibold text-[11px]">
                    All Clips ({allClipEntries.length})
                  </div>
                  <div className="text-[10px] text-slate-400 truncate mt-0.5">
                    {allClipEntries.filter((e) => e.tracked).length} tracked
                  </div>
                </button>
              </div>
            </div>
          )}

          {/* Interactive Batch Queue Table */}
          {isBatchScope && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                  Queued Clips ({checkedReadyEntries.length} ready
                  {untrackedCount > 0 ? ` · ${untrackedCount} untracked skipped` : ''})
                </span>
                {!exporting && batchEntries.some((e) => e.tracked) && (
                  <button
                    type="button"
                    onClick={() => {
                      const allChecked = batchEntries
                        .filter((e) => e.tracked)
                        .every((e) => !excludedClipIds[e.clip.id]);
                      if (allChecked) {
                        const next: Record<string, boolean> = {};
                        for (const e of batchEntries) next[e.clip.id] = true;
                        setExcludedClipIds(next);
                      } else {
                        setExcludedClipIds({});
                      }
                    }}
                    className="text-[10.5px] text-sky-300 hover:text-sky-200"
                  >
                    {batchEntries
                      .filter((e) => e.tracked)
                      .every((e) => !excludedClipIds[e.clip.id])
                      ? 'Uncheck All'
                      : 'Check All Ready'}
                  </button>
                )}
              </div>

              <div className="max-h-48 overflow-y-auto rounded-lg border border-slate-800 bg-[#101319] divide-y divide-slate-800/80">
                {batchEntries.map((entry) => {
                  const { bin, clip, tracked, workStart, workEnd, maxFrame, fps } = entry;
                  const rt = clipRuntime[clip.id];
                  const qp = queueProgress[clip.id];
                  const isBusyTracking =
                    !tracked &&
                    rt &&
                    (rt.phase === 'probing' || rt.phase === 'proxying' || rt.phase === 'tracking');
                  const isChecked = tracked && !excludedClipIds[clip.id];
                  const rStart = rangeMode === 'full_clip' ? 0 : workStart;
                  const rEnd = rangeMode === 'full_clip' ? maxFrame : workEnd;
                  const durSec = ((Math.max(1, rEnd - rStart + 1)) / fps).toFixed(1);
                  const outPreview = buildOverlayFilename(
                    clip.sourceVideo?.path ?? clip.videoPath,
                    clip.name,
                    codec
                  );

                  return (
                    <div
                      key={clip.id}
                      className={`px-2.5 py-2 flex items-center gap-2.5 transition ${
                        !tracked ? 'opacity-65 bg-[#12141a]' : isChecked ? '' : 'opacity-50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={!tracked || exporting}
                        checked={isChecked}
                        onChange={(e) =>
                          setExcludedClipIds((prev) => ({
                            ...prev,
                            [clip.id]: !e.target.checked,
                          }))
                        }
                        className="accent-emerald-500 shrink-0"
                      />

                      {/* Mini Thumbnail */}
                      <div className="w-11 h-6 rounded overflow-hidden bg-black border border-slate-700/80 shrink-0 flex items-center justify-center">
                        {rt?.thumbnailUrl ? (
                          <img
                            src={rt.thumbnailUrl}
                            alt={clip.name}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <Film className="w-3 h-3 text-slate-600" />
                        )}
                      </div>

                      {/* Clip Name, Output Filename & Range */}
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-semibold text-slate-100 truncate">
                            {outPreview}
                          </span>
                          <span className="px-1.5 py-0 rounded bg-slate-800 text-[9.5px] text-slate-400 truncate max-w-[110px] shrink-0">
                            {bin.name}
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-400 font-mono flex items-center gap-2">
                          <span>
                            {rangeMode === 'full_clip' ? 'Full' : 'Work'}: F{rStart}–F{rEnd} (
                            {durSec}s)
                          </span>
                          {qp?.status === 'rendering' && (
                            <span className="text-red-300">{qp.detail}</span>
                          )}
                          {qp?.status === 'error' && (
                            <span className="text-red-400 truncate" title={qp.error}>
                              {qp.error || 'Export failed'}
                            </span>
                          )}
                        </div>
                        {qp?.status === 'rendering' && (
                          <div className="w-full h-1 rounded-full bg-slate-800 overflow-hidden">
                            <div
                              style={{ width: `${Math.round(qp.pct * 100)}%` }}
                              className="h-full bg-red-500 transition-all duration-100"
                            />
                          </div>
                        )}
                      </div>

                      {/* Live Per-Clip Status Pill */}
                      <div className="shrink-0 text-[10px] font-medium">
                        {qp?.status === 'done' ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/35">
                            <CheckCircle2 className="w-3 h-3" />
                            Done
                          </span>
                        ) : qp?.status === 'rendering' ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-500/20 text-red-200 border border-red-500/35 font-mono">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            {Math.round(qp.pct * 100)}%
                          </span>
                        ) : qp?.status === 'error' ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-500/20 text-red-300 border border-red-500/40">
                            <AlertTriangle className="w-3 h-3" />
                            Error
                          </span>
                        ) : qp?.status === 'queued' ? (
                          <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                            Queued
                          </span>
                        ) : isBusyTracking ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-200 border border-sky-500/35 font-mono">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            {rt.phase === 'tracking'
                              ? `Align ${Math.round(rt.progress * 100)}%`
                              : 'Preparing'}
                          </span>
                        ) : tracked ? (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                            Ready
                          </span>
                        ) : (
                          <span
                            title="Track this clip first; untracked clips are skipped automatically"
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/35"
                          >
                            <AlertTriangle className="w-3 h-3" />
                            Not Tracked
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Output Destination & Overwrite Controls (Batch Mode) */}
          {isBatchScope && (
            <div className="p-3 rounded-lg bg-[#11141b] border border-slate-800 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
                  <FolderOutput className="w-3.5 h-3.5 text-emerald-400" />
                  Output Destination
                </span>
                {!saveNextToSource && (
                  <button
                    type="button"
                    disabled={exporting}
                    onClick={() => void handleChooseOutputDir()}
                    className="px-2 py-0.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-200 text-[10.5px] font-medium disabled:opacity-40"
                  >
                    {outputDir ? 'Change Folder…' : 'Choose Folder…'}
                  </button>
                )}
              </div>

              {!saveNextToSource && (
                <div className="font-mono text-[10.5px] text-slate-300 bg-[#0b0e13] px-2 py-1 rounded border border-slate-800 truncate">
                  {outputDir || 'Will prompt for output folder when you click Export'}
                </div>
              )}

              <div className="flex flex-wrap gap-x-4 gap-y-1.5 pt-0.5 text-[11px] text-slate-300">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={exporting}
                    checked={saveNextToSource}
                    onChange={(e) => setSaveNextToSource(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  <span>Save each overlay next to its original source clip</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={exporting}
                    checked={autoNumberExisting}
                    onChange={(e) => setAutoNumberExisting(e.target.checked)}
                    className="accent-sky-500"
                  />
                  <span>Auto-number if file already exists (_2, _3)</span>
                </label>
              </div>
            </div>
          )}

          {/* Source Sync Info & Range Mode */}
          {(video || isBatchScope) && (
            <div className="space-y-2">
              {!isBatchScope && video && (
                <div className="p-2.5 rounded bg-surface border border-border flex justify-between text-[11px]">
                  <span className="text-slate-400">Source Sync:</span>
                  <span className="font-mono text-slate-200">
                    {video.width}×{video.height} · {video.fps.toFixed(2)} fps ({video.fpsNum}/
                    {video.fpsDen}) · {exportFrameCount} frames (
                    {(exportFrameCount / video.fps).toFixed(1)}s)
                  </span>
                </div>
              )}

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
                    {isBatchScope
                      ? 'Each Clip’s Work Range'
                      : `Work Range (F${trimStartFrame}–F${trimEndFrame})`}
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    {isBatchScope || isTrimmed
                      ? 'Honors each clip’s In/Out trim · embeds exact offset timecode for DaVinci Auto-Align.'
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
                    {isBatchScope
                      ? 'Each Clip’s Full Length'
                      : `Full Clip Length (F0–F${maxClipFrame})`}
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    Drop flush at Frame 0 in DaVinci Track 2 (empty frames encode fast).
                  </div>
                </button>
              </div>
            </div>
          )}

          {/* Shared Codec Preset */}
          <div className="space-y-1.5">
            <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
              Codec Preset {isBatchScope ? '(Applied to All Queued Clips)' : ''}
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              {[
                {
                  id: 'prores_4444' as const,
                  title: 'Apple ProRes 4444 (.mov Alpha)',
                  desc: 'Recommended · 10/12-bit RGBA straight alpha for DaVinci, Premiere & AE.',
                },
                {
                  id: 'qtrle_animation' as const,
                  title: 'QuickTime Animation (.mov qtrle)',
                  desc: 'Lossless RLE ARGB alpha codec for legacy workflows.',
                },
                {
                  id: 'preview_mp4' as const,
                  title: 'Baked Client Preview (.mp4)',
                  desc: 'Composites lot overlay directly onto drone video for client review.',
                },
                {
                  id: 'png_sequence' as const,
                  title: 'Lossless PNG Sequence (.png)',
                  desc: 'Individual transparent RGBA PNG frames.',
                },
              ].map((opt) => (
                <label
                  key={opt.id}
                  className={`block p-2 rounded border cursor-pointer transition ${
                    codec === opt.id
                      ? 'bg-red-500/15 border-red-500/60'
                      : 'bg-surface border-border hover:bg-slate-800'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <input
                      type="radio"
                      name="codec"
                      checked={codec === opt.id}
                      disabled={exporting}
                      onChange={() => setCodec(opt.id)}
                    />
                    <span className="font-semibold text-slate-100 text-[11px]">{opt.title}</span>
                  </div>
                  <p className="text-[10px] text-slate-400 ml-5 mt-0.5 leading-snug">{opt.desc}</p>
                </label>
              ))}
            </div>
          </div>

          {/* NLE Sync .xml Option (DaVinci Resolve / Adobe Premiere Pro) */}
          <label
            className={`flex items-start gap-2.5 p-2.5 rounded-lg border transition ${
              codec === 'png_sequence'
                ? 'bg-surface/40 border-border/60 opacity-55 cursor-not-allowed'
                : exportNleXml
                  ? 'bg-sky-500/15 border-sky-400/55 cursor-pointer'
                  : 'bg-[#11141b] border-slate-800 hover:border-slate-700 cursor-pointer'
            }`}
          >
            <input
              type="checkbox"
              disabled={exporting || codec === 'png_sequence'}
              checked={exportNleXml && codec !== 'png_sequence'}
              onChange={(e) => handleToggleExportXml(e.target.checked)}
              className="mt-0.5 accent-sky-500 shrink-0"
            />
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-slate-100 text-[11px] flex items-center gap-1.5">
                <FileCode2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                Export DaVinci Resolve / Premiere Pro Timeline (.xml)
              </div>
              <p className="text-[10px] text-slate-400 mt-0.5 leading-snug">
                {codec === 'png_sequence'
                  ? 'Available for .mov and .mp4 movie exports (not PNG image sequences).'
                  : isBatchScope
                    ? 'Generates one drag-and-drop FCP7 .xml with a separate named sequence per clip — Track 1 linked to the original drone video and Track 2 frame-synced to its overlay.'
                    : 'Generates a drag-and-drop FCP7 .xml alongside the export — Track 1 linked to the original drone video and Track 2 frame-synced to the overlay.'}
              </p>
            </div>
          </label>

          {/* Overall Progress Bar */}
          {exporting && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-[11px] gap-2">
                <span className="text-slate-300 truncate">{frameStatus}</span>
                <span className="font-mono text-red-400 shrink-0">
                  {Math.round(overallProgress * 100)}%
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  style={{ width: `${Math.round(overallProgress * 100)}%` }}
                  className="h-full bg-red-500 transition-all duration-100"
                />
              </div>
            </div>
          )}

          {/* Completion Banner */}
          {donePaths.length > 0 && !exporting && (
            <div className="p-2.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-200 flex items-start justify-between gap-3">
              <div className="flex items-start gap-2 min-w-0">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="break-all space-y-0.5 min-w-0">
                  <div className="font-semibold">
                    {donePaths.length === 1
                      ? 'Export Complete!'
                      : `Batch Export Complete (${donePaths.length} files)!`}
                  </div>
                  {donePaths.slice(0, 4).map((p) => (
                    <div key={p} className="text-[10.5px] opacity-85 truncate" title={p}>
                      {p}
                    </div>
                  ))}
                  {donePaths.length > 4 && (
                    <div className="text-[10px] opacity-75">
                      +{donePaths.length - 4} more files
                    </div>
                  )}
                  {doneXmlPath && (
                    <div
                      className="text-[10.5px] text-sky-200 flex items-center gap-1 pt-0.5 truncate"
                      title={doneXmlPath}
                    >
                      <FileCode2 className="w-3 h-3 text-sky-300 shrink-0" />
                      <span className="truncate">NLE Timeline XML: {doneXmlPath}</span>
                    </div>
                  )}
                </div>
              </div>
              <div className="flex flex-col gap-1 shrink-0">
                {doneXmlPath && (
                  <button
                    type="button"
                    onClick={() => void window.lotDesktop?.revealInFolder(doneXmlPath)}
                    className="flex items-center justify-center gap-1 px-2.5 py-1 rounded bg-sky-500/25 border border-sky-400/50 hover:bg-sky-500/40 text-sky-100 font-medium"
                  >
                    <FileCode2 className="w-3.5 h-3.5" />
                    Reveal .xml
                  </button>
                )}
                {lastOpenedDir && (
                  <button
                    type="button"
                    onClick={() => void window.lotDesktop?.openFolder(lastOpenedDir)}
                    className="flex items-center justify-center gap-1 px-2.5 py-1 rounded bg-emerald-600/30 border border-emerald-400/50 hover:bg-emerald-600/45 text-emerald-100 font-medium"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    {openFolderLabel}
                  </button>
                )}
              </div>
            </div>
          )}

          {error && (
            <div className="p-2.5 rounded bg-red-500/15 border border-red-500/40 text-red-300">
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-border bg-[#12151c] shrink-0">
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
                disabled={!canStart}
                onClick={handleStartExport}
                className="px-4 py-2 rounded bg-red-600 hover:bg-red-500 disabled:bg-slate-700 disabled:text-slate-400 text-white font-semibold"
              >
                {isBatchScope
                  ? saveNextToSource
                    ? `Export ${checkedReadyEntries.length} Clip${checkedReadyEntries.length === 1 ? '' : 's'} Next to Source`
                    : outputDir
                      ? `Start Batch Export (${checkedReadyEntries.length} Clip${checkedReadyEntries.length === 1 ? '' : 's'})`
                      : `Choose Folder & Export ${checkedReadyEntries.length} Clip${checkedReadyEntries.length === 1 ? '' : 's'}`
                  : 'Choose Output & Export'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Overwrite Confirmation Warning Popup */}
      {overwritePrompt && (
        <div
          className="fixed inset-0 z-[60] bg-black/75 flex items-center justify-center p-4"
          onClick={() => setOverwritePrompt(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-xl bg-[#181c26] border border-amber-400/50 shadow-2xl overflow-hidden text-xs"
          >
            <div className="flex items-center gap-2 px-4 py-3 border-b border-border bg-[#12151c]">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              <span className="text-sm font-semibold text-white">
                Overwrite Existing File{overwritePrompt.existingFiles.length === 1 ? '' : 's'}?
              </span>
            </div>

            <div className="p-4 space-y-3">
              <p className="text-slate-300 leading-relaxed">
                By default, batch export overwrites existing files with the same name. The
                following {overwritePrompt.existingFiles.length === 1 ? 'file' : `${overwritePrompt.existingFiles.length} files`}{' '}
                already exist and will be replaced:
              </p>

              <div className="max-h-32 overflow-y-auto rounded bg-[#0e1117] border border-slate-800 p-2 space-y-1 font-mono text-[10.5px] text-amber-200">
                {overwritePrompt.existingFiles.map((fn) => (
                  <div key={fn} className="truncate" title={fn}>
                    • {fn}
                  </div>
                ))}
              </div>

              <label className="flex items-center gap-2 pt-1 text-[11px] text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={dontWarnOverwrite}
                  onChange={(e) => setDontWarnOverwrite(e.target.checked)}
                  className="accent-amber-500"
                />
                <span>Don&apos;t warn me again (always overwrite existing files by default)</span>
              </label>
            </div>

            <div className="flex items-center justify-between gap-2 px-4 py-3 border-t border-border bg-[#12151c]">
              <button
                type="button"
                onClick={() => setOverwritePrompt(null)}
                className="px-3 py-1.5 rounded bg-surface border border-border hover:bg-slate-700 text-slate-300"
              >
                Cancel
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const dir = overwritePrompt.targetDir;
                    setAutoNumberExisting(true);
                    setOverwritePrompt(null);
                    void executeBatchExport(dir, true);
                  }}
                  className="px-3 py-1.5 rounded bg-surface border border-sky-500/50 hover:bg-sky-500/20 text-sky-200 font-medium"
                >
                  Auto-Number (_2)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (dontWarnOverwrite) {
                      try {
                        window.localStorage.setItem(SKIP_OVERWRITE_WARN_KEY, '1');
                      } catch {
                        // Ignore storage errors
                      }
                    }
                    const dir = overwritePrompt.targetDir;
                    setOverwritePrompt(null);
                    void executeBatchExport(dir, false);
                  }}
                  className="px-3.5 py-1.5 rounded bg-amber-600 hover:bg-amber-500 text-white font-semibold"
                >
                  Overwrite &amp; Export
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
