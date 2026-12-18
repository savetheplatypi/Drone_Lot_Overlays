import type { ExportCodecPreset, SourceVideoMeta } from '@shared/schema/project.schema';

export interface NleXmlClipSpec {
  /** Sequence name (defaults to original source clip stem, e.g. DJI_20261003081756_0188_D) */
  sequenceName: string;
  sourceVideo: SourceVideoMeta;
  overlayPath: string;
  codec: ExportCodecPreset;
  /** Inclusive 0-based start frame of the exported overlay relative to the source clip */
  startFrame: number;
  /** Inclusive 0-based end frame of the exported overlay relative to the source clip */
  endFrame: number;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function fileNameOnly(filePath: string): string {
  return filePath.split(/[\\/]/).pop() ?? filePath;
}

/**
 * Convert a Windows or macOS/POSIX absolute path into an FCP7 `file://localhost/...` pathurl
 * understood natively by both DaVinci Resolve and Adobe Premiere Pro.
 */
export function localPathToFcpPathUrl(localPath: string): string {
  const normalized = localPath.replace(/\\/g, '/');
  // Windows drive letter path (e.g. C:/Users/ryan/clip.mp4)
  const winDrive = normalized.match(/^([A-Za-z]):\/(.*)$/);
  if (winDrive) {
    const drive = winDrive[1].toUpperCase();
    const rest = winDrive[2]
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `file://localhost/${drive}:/${rest}`;
  }
  // UNC network share (//server/share/...)
  if (normalized.startsWith('//')) {
    const parts = normalized
      .slice(2)
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `file://localhost/${parts}`;
  }
  // macOS / POSIX absolute path (/Users/...)
  const trimmed = normalized.replace(/^\/+/, '');
  const encoded = trimmed
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `file://localhost/${encoded}`;
}

function computeRate(video: SourceVideoMeta): { timebase: number; ntsc: boolean } {
  const fps = video.fps > 0 ? video.fps : video.fpsNum / Math.max(1, video.fpsDen);
  const timebase = Math.max(1, Math.round(fps));
  const ntsc =
    video.fpsDen === 1001 || Math.abs(fps - timebase * (1000 / 1001)) < 0.025;
  return { timebase, ntsc };
}

function parseSmpteTimecode(
  tc: string | null | undefined,
  timebase: number
): { frames: number; dropFrame: boolean } {
  if (!tc) return { frames: 0, dropFrame: false };
  const dropFrame = tc.includes(';');
  const parts = tc.replace(/;/g, ':').trim().split(':');
  if (parts.length !== 4 || !parts.every((p) => /^\d+$/.test(p))) {
    return { frames: 0, dropFrame: false };
  }
  const [hh, mm, ss, ff] = parts.map((p) => parseInt(p, 10));
  const frames = ((hh * 3600 + mm * 60 + ss) * timebase) + ff;
  return { frames: Math.max(0, frames), dropFrame };
}

function formatSmpteTimecode(totalFrames: number, timebase: number, dropFrame: boolean): string {
  const safe = Math.max(0, Math.round(totalFrames));
  const ff = safe % timebase;
  const totalSec = Math.floor(safe / timebase);
  const ss = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const mm = totalMin % 60;
  const hh = Math.floor(totalMin / 60) % 24;
  const sep = dropFrame ? ';' : ':';
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}${sep}${String(ff).padStart(2, '0')}`;
}

function buildRateXml(timebase: number, ntsc: boolean, indent: string): string {
  return [
    `${indent}<rate>`,
    `${indent}  <timebase>${timebase}</timebase>`,
    `${indent}  <ntsc>${ntsc ? 'TRUE' : 'FALSE'}</ntsc>`,
    `${indent}</rate>`,
  ].join('\n');
}

function buildTimecodeXml(
  frames: number,
  timebase: number,
  ntsc: boolean,
  dropFrame: boolean,
  indent: string
): string {
  const tcStr = formatSmpteTimecode(frames, timebase, dropFrame);
  return [
    `${indent}<timecode>`,
    buildRateXml(timebase, ntsc, `${indent}  `),
    `${indent}  <string>${tcStr}</string>`,
    `${indent}  <frame>${Math.max(0, Math.round(frames))}</frame>`,
    `${indent}  <displayformat>${dropFrame ? 'DF' : 'NDF'}</displayformat>`,
    `${indent}</timecode>`,
  ].join('\n');
}

function buildSampleCharacteristicsXml(
  width: number,
  height: number,
  timebase: number,
  ntsc: boolean,
  indent: string
): string {
  return [
    `${indent}<samplecharacteristics>`,
    buildRateXml(timebase, ntsc, `${indent}  `),
    `${indent}  <width>${width}</width>`,
    `${indent}  <height>${height}</height>`,
    `${indent}  <anamorphic>FALSE</anamorphic>`,
    `${indent}  <pixelaspectratio>square</pixelaspectratio>`,
    `${indent}  <fielddominance>none</fielddominance>`,
    `${indent}</samplecharacteristics>`,
  ].join('\n');
}

function buildSequenceXml(spec: NleXmlClipSpec, seqIdx: number): string {
  const { sourceVideo, overlayPath, codec } = spec;
  const { timebase, ntsc } = computeRate(sourceVideo);
  const sourceDur = Math.max(1, Math.round(sourceVideo.frameCount));
  const startF = Math.max(0, Math.min(sourceDur - 1, Math.round(spec.startFrame)));
  const endF = Math.max(startF, Math.min(sourceDur - 1, Math.round(spec.endFrame)));
  const overlayDur = Math.max(1, endF - startF + 1);
  const overlayTimelineEnd = startF + overlayDur;

  const srcTc = parseSmpteTimecode(sourceVideo.timecodeStart, timebase);
  const ovTcFrames = srcTc.frames + startF;

  const seqId = `sequence-${seqIdx + 1}`;
  const srcFileId = `file-src-${seqIdx + 1}`;
  const ovFileId = `file-ov-${seqIdx + 1}`;
  const srcClipId = `clipitem-src-${seqIdx + 1}`;
  const ovClipId = `clipitem-ov-${seqIdx + 1}`;

  const seqName = escapeXml(spec.sequenceName);
  const srcName = escapeXml(fileNameOnly(sourceVideo.path));
  const ovName = escapeXml(fileNameOnly(overlayPath));
  const srcUrl = escapeXml(localPathToFcpPathUrl(sourceVideo.path));
  const ovUrl = escapeXml(localPathToFcpPathUrl(overlayPath));
  const hasAlpha = codec === 'prores_4444' || codec === 'qtrle_animation';

  return [
    `      <sequence id="${seqId}">`,
    `        <name>${seqName}</name>`,
    `        <duration>${sourceDur}</duration>`,
    buildRateXml(timebase, ntsc, '        '),
    buildTimecodeXml(srcTc.frames, timebase, ntsc, srcTc.dropFrame, '        '),
    `        <media>`,
    `          <video>`,
    `            <format>`,
    buildSampleCharacteristicsXml(sourceVideo.width, sourceVideo.height, timebase, ntsc, '              '),
    `            </format>`,
    // Track 1: Original Drone Video Clip (full clip length for handles & context)
    `            <track>`,
    `              <enabled>TRUE</enabled>`,
    `              <locked>FALSE</locked>`,
    `              <clipitem id="${srcClipId}">`,
    `                <name>${srcName}</name>`,
    `                <enabled>TRUE</enabled>`,
    `                <duration>${sourceDur}</duration>`,
    buildRateXml(timebase, ntsc, '                '),
    `                <start>0</start>`,
    `                <end>${sourceDur}</end>`,
    `                <in>0</in>`,
    `                <out>${sourceDur}</out>`,
    `                <alphatype>none</alphatype>`,
    `                <file id="${srcFileId}">`,
    `                  <name>${srcName}</name>`,
    `                  <pathurl>${srcUrl}</pathurl>`,
    buildRateXml(timebase, ntsc, '                  '),
    `                  <duration>${sourceDur}</duration>`,
    buildTimecodeXml(srcTc.frames, timebase, ntsc, srcTc.dropFrame, '                  '),
    `                  <media>`,
    `                    <video>`,
    buildSampleCharacteristicsXml(sourceVideo.width, sourceVideo.height, timebase, ntsc, '                      '),
    `                    </video>`,
    `                  </media>`,
    `                </file>`,
    `              </clipitem>`,
    `            </track>`,
    // Track 2: Synced Alpha Overlay placed at exact Work Range [startF .. startF + overlayDur]
    `            <track>`,
    `              <enabled>TRUE</enabled>`,
    `              <locked>FALSE</locked>`,
    `              <clipitem id="${ovClipId}">`,
    `                <name>${ovName}</name>`,
    `                <enabled>TRUE</enabled>`,
    `                <duration>${overlayDur}</duration>`,
    buildRateXml(timebase, ntsc, '                '),
    `                <start>${startF}</start>`,
    `                <end>${overlayTimelineEnd}</end>`,
    `                <in>0</in>`,
    `                <out>${overlayDur}</out>`,
    `                <alphatype>${hasAlpha ? 'straight' : 'none'}</alphatype>`,
    `                <file id="${ovFileId}">`,
    `                  <name>${ovName}</name>`,
    `                  <pathurl>${ovUrl}</pathurl>`,
    buildRateXml(timebase, ntsc, '                  '),
    `                  <duration>${overlayDur}</duration>`,
    buildTimecodeXml(ovTcFrames, timebase, ntsc, srcTc.dropFrame, '                  '),
    `                  <media>`,
    `                    <video>`,
    buildSampleCharacteristicsXml(sourceVideo.width, sourceVideo.height, timebase, ntsc, '                      '),
    `                    </video>`,
    `                  </media>`,
    `                </file>`,
    `              </clipitem>`,
    `            </track>`,
    `          </video>`,
    `        </media>`,
    `      </sequence>`,
  ].join('\n');
}

/**
 * Generates an FCP7 XML (`xmeml version="5"`) compatible with both DaVinci Resolve and Adobe
 * Premiere Pro. Supports single-clip or multi-clip batch export, creating one named `<sequence>`
 * per clip with Track 1 = original source video and Track 2 = frame-synced overlay.
 */
export function generateFcp7ProjectXml(projectName: string, clips: NleXmlClipSpec[]): string {
  const usedNames = new Map<string, number>();
  const sequences = clips.map((spec, idx) => {
    const key = spec.sequenceName.toLowerCase();
    const seen = usedNames.get(key) ?? 0;
    usedNames.set(key, seen + 1);
    const uniqueName = seen === 0 ? spec.sequenceName : `${spec.sequenceName}_${seen + 1}`;
    return buildSequenceXml({ ...spec, sequenceName: uniqueName }, idx);
  });

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!DOCTYPE xmeml>`,
    `<xmeml version="5">`,
    `  <project>`,
    `    <name>${escapeXml(projectName || 'Drone Lot Overlays')}</name>`,
    `    <children>`,
    ...sequences,
    `    </children>`,
    `  </project>`,
    `</xmeml>`,
    '',
  ].join('\n');
}
