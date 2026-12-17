import fs from 'fs';
import os from 'os';
import path from 'path';

export interface DiscoveredFont {
  family: string;
  filePath: string;
  isCustom: boolean;
}

const FONT_EXTS = new Set(['.ttf', '.otf', '.woff2', '.woff']);

function cleanFontNameFromFile(fileName: string): string {
  const base = path.basename(fileName, path.extname(fileName));
  return base
    .replace(/[-_]+/g, ' ')
    .replace(/\b(Regular|Bold|Italic|Medium|Light|SemiBold|ExtraBold|Thin|Black)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function listSystemFonts(): DiscoveredFont[] {
  const dirs: string[] = [];
  if (process.platform === 'win32') {
    dirs.push(path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts'));
    if (process.env.LOCALAPPDATA) {
      dirs.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Windows', 'Fonts'));
    }
  } else if (process.platform === 'darwin') {
    dirs.push('/System/Library/Fonts', '/Library/Fonts', path.join(os.homedir(), 'Library', 'Fonts'));
  } else {
    dirs.push('/usr/share/fonts', path.join(os.homedir(), '.local', 'share', 'fonts'));
  }

  const seen = new Map<string, DiscoveredFont>();
  // Curated guaranteed web-safe/editorial fallbacks always available
  for (const builtin of ['Georgia', 'Times New Roman', 'Garamond', 'Segoe UI', 'Arial', 'Helvetica Neue', 'Montserrat']) {
    seen.set(builtin.toLowerCase(), { family: builtin, filePath: '', isCustom: false });
  }

  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!FONT_EXTS.has(ext)) continue;
        const family = cleanFontNameFromFile(entry.name);
        if (!family || family.length < 2) continue;
        const key = family.toLowerCase();
        if (!seen.has(key)) {
          seen.set(key, {
            family,
            filePath: path.join(dir, entry.name),
            isCustom: false,
          });
        }
      }
    } catch {
      // Ignore unreadable system directories
    }
  }

  return Array.from(seen.values()).sort((a, b) => a.family.localeCompare(b.family));
}

export function loadFontAsBase64(filePath: string): { family: string; dataUrl: string } {
  const buf = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const mime =
    ext === '.otf'
      ? 'font/otf'
      : ext === '.woff2'
        ? 'font/woff2'
        : ext === '.woff'
          ? 'font/woff'
          : 'font/ttf';
  return {
    family: cleanFontNameFromFile(path.basename(filePath)) || 'CustomFont',
    dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
  };
}
