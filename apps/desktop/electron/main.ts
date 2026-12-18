import { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } from 'electron';
import { ChildProcess, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { listSystemFonts, loadFontAsBase64 } from './fontService';

const ENGINE_PORT = 18420;
const ENGINE_URL = `http://127.0.0.1:${ENGINE_PORT}`;

let mainWindow: BrowserWindow | null = null;
let engineProc: ChildProcess | null = null;
let projectIsDirty = false;
let projectTitleLabel = 'Untitled Lot Project';
let allowCloseWithoutPrompt = false;
let closePromptOpen = false;

function resolveSidecarCommand(): { cmd: string; args: string[]; cwd: string } | null {
  // Packaged sidecar inside resources/engine/lot-engine(.exe on Windows, lot-engine on macOS)
  if (app.isPackaged) {
    const binName = process.platform === 'win32' ? 'lot-engine.exe' : 'lot-engine';
    const exePath = path.join(process.resourcesPath, 'engine', binName);
    if (fs.existsSync(exePath)) {
      return {
        cmd: exePath,
        args: ['--host', '127.0.0.1', '--port', String(ENGINE_PORT)],
        cwd: path.dirname(exePath),
      };
    }
    return null;
  }

  // Dev mode: launch engine/.venv/Scripts/python.exe -m uvicorn lot_engine.server:app
  const repoRoot = path.resolve(__dirname, '..', '..', '..');
  const engineDir = path.join(repoRoot, 'engine');
  const pyWin = path.join(engineDir, '.venv', 'Scripts', 'python.exe');
  const pyUnix = path.join(engineDir, '.venv', 'bin', 'python');
  const pythonBin = fs.existsSync(pyWin) ? pyWin : fs.existsSync(pyUnix) ? pyUnix : 'python';

  return {
    cmd: pythonBin,
    args: [
      '-m',
      'uvicorn',
      'lot_engine.server:app',
      '--host',
      '127.0.0.1',
      '--port',
      String(ENGINE_PORT),
      '--app-dir',
      path.join(engineDir, 'src'),
    ],
    cwd: engineDir,
  };
}

function startEngineSidecar(): void {
  const spec = resolveSidecarCommand();
  if (!spec) return;

  const env = { ...process.env };
  if (app.isPackaged) {
    const ffName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
    const bundledFf = path.join(process.resourcesPath, 'ffmpeg', ffName);
    if (fs.existsSync(bundledFf)) {
      env.LOT_FFMPEG_PATH = bundledFf;
    }
  }

  engineProc = spawn(spec.cmd, spec.args, {
    cwd: spec.cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  engineProc.stdout?.on('data', (d) => process.stdout.write(`[engine] ${d}`));
  engineProc.stderr?.on('data', (d) => process.stderr.write(`[engine] ${d}`));
  engineProc.on('exit', () => {
    engineProc = null;
  });
}

function stopEngineSidecar(): void {
  if (engineProc && !engineProc.killed) {
    engineProc.kill();
    engineProc = null;
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1520,
    height: 940,
    minWidth: 1180,
    minHeight: 720,
    backgroundColor: '#0e1015',
    title: 'Drone Lot Overlays',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });

  mainWindow.setMenuBarVisibility(false);

  const isDev = !app.isPackaged && process.env.NODE_ENV !== 'production';
  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else if (isDev) {
    mainWindow.loadURL('http://127.0.0.1:5173').catch(() => {
      mainWindow?.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
    });
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.on('close', (e) => {
    if (allowCloseWithoutPrompt || !projectIsDirty) {
      return;
    }
    e.preventDefault();
    if (closePromptOpen || !mainWindow) return;
    closePromptOpen = true;
    dialog
      .showMessageBox(mainWindow, {
        type: 'warning',
        title: 'Unsaved Changes',
        message: `Save changes to "${projectTitleLabel}" before closing?`,
        detail:
          'Your latest edits to lots, labels, alignment, timeline, or media bins will be lost if you close without saving.',
        buttons: ['Save', "Don't Save", 'Cancel'],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
      })
      .then(({ response }) => {
        closePromptOpen = false;
        if (!mainWindow) return;
        if (response === 0) {
          // Ask renderer to save, then close once renderer confirms
          mainWindow.webContents.send('app:requestSaveBeforeClose');
        } else if (response === 1) {
          allowCloseWithoutPrompt = true;
          mainWindow.close();
        }
      })
      .catch(() => {
        closePromptOpen = false;
      });
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    allowCloseWithoutPrompt = false;
    closePromptOpen = false;
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle('engine:getUrl', () => ENGINE_URL);

  ipcMain.handle('dialog:openVideo', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Select Drone Video Clip',
      filters: [
        { name: 'Video Files', extensions: ['mp4', 'mov', 'mkv', 'avi', 'm4v'] },
        { name: 'All Files', extensions: ['*'] },
      ],
      properties: ['openFile'],
    });
    return res.canceled ? null : res.filePaths[0];
  });

  ipcMain.handle('dialog:openVideos', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Select Drone Video Clip(s)',
      filters: [
        { name: 'Video Files', extensions: ['mp4', 'mov', 'mkv', 'avi', 'm4v'] },
        { name: 'All Files', extensions: ['*'] },
      ],
      properties: ['openFile', 'multiSelections'],
    });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle('dialog:openKml', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Select KML or KMZ Lot Boundary File',
      filters: [
        { name: 'KML / KMZ Files', extensions: ['kmz', 'kml'] },
        { name: 'All Files', extensions: ['*'] },
      ],
      properties: ['openFile'],
    });
    return res.canceled ? null : res.filePaths[0];
  });

  ipcMain.handle('dialog:openDirectory', async (_e, title?: string) => {
    const res = await dialog.showOpenDialog({
      title: title || 'Select Output Folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled ? null : res.filePaths[0];
  });

  ipcMain.handle('dialog:openProject', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Open Drone Lot Project',
      filters: [{ name: 'Drone Lot Project', extensions: ['lotproj', 'json'] }],
      properties: ['openFile'],
    });
    return res.canceled ? null : res.filePaths[0];
  });

  ipcMain.handle('dialog:openFont', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Import Custom Font (.ttf / .otf)',
      filters: [{ name: 'Font Files', extensions: ['ttf', 'otf', 'woff2', 'woff'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const loaded = loadFontAsBase64(res.filePaths[0]);
    return { ...loaded, filePath: res.filePaths[0] };
  });

  ipcMain.handle('dialog:saveProject', async (_e, defaultName?: string) => {
    const res = await dialog.showSaveDialog({
      title: 'Save Drone Lot Project',
      defaultPath: defaultName || 'lot-overlay.lotproj',
      filters: [{ name: 'Drone Lot Project', extensions: ['lotproj'] }],
    });
    return res.canceled ? null : res.filePath;
  });

  ipcMain.handle('dialog:saveExport', async (_e, codec: string, defaultName?: string) => {
    const ext =
      codec === 'preview_mp4' ? 'mp4' : codec === 'png_sequence' ? '' : 'mov';
    const filters =
      codec === 'preview_mp4'
        ? [{ name: 'MP4 Video', extensions: ['mp4'] }]
        : codec === 'png_sequence'
          ? [{ name: 'Output Folder / Prefix', extensions: ['png'] }]
          : [{ name: 'QuickTime Movie (.mov Alpha)', extensions: ['mov'] }];
    const res = await dialog.showSaveDialog({
      title: 'Export Overlay',
      defaultPath: defaultName || (ext ? `lot_overlay.${ext}` : 'lot_overlay_png'),
      filters,
    });
    return res.canceled ? null : res.filePath;
  });

  ipcMain.handle('fs:readJson', async (_e, filePath: string) => {
    const raw = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(raw);
  });

  ipcMain.handle('fs:writeJson', async (_e, filePath: string, data: unknown) => {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
    return true;
  });

  ipcMain.handle('fs:writeText', async (_e, filePath: string, content: string) => {
    fs.writeFileSync(path.normalize(filePath), content, 'utf-8');
    return true;
  });

  ipcMain.handle('fs:exists', (_e, filePath: string) => {
    if (!filePath) return false;
    return fs.existsSync(path.normalize(filePath));
  });

  ipcMain.handle('fonts:list', () => listSystemFonts());
  ipcMain.handle('fonts:loadFile', (_e, filePath: string) => loadFontAsBase64(filePath));

  ipcMain.handle('shell:revealInFolder', (_e, filePath: string) => {
    if (!filePath) return false;
    shell.showItemInFolder(path.normalize(filePath));
    return true;
  });

  ipcMain.handle('shell:openFolder', async (_e, dirPath: string) => {
    if (!dirPath) return false;
    const err = await shell.openPath(path.normalize(dirPath));
    return err === '';
  });

  ipcMain.on('app:setDirtyState', (_e, dirty: boolean, projectLabel?: string) => {
    projectIsDirty = Boolean(dirty);
    if (projectLabel) projectTitleLabel = projectLabel;
    if (mainWindow && !mainWindow.isDestroyed()) {
      const suffix = projectTitleLabel ? ` — ${projectTitleLabel}` : '';
      mainWindow.setTitle(`Drone Lot Overlays${suffix}${projectIsDirty ? ' •' : ''}`);
    }
  });

  ipcMain.on('app:confirmCloseAfterSave', (_e, saved: boolean) => {
    if (saved && mainWindow && !mainWindow.isDestroyed()) {
      projectIsDirty = false;
      allowCloseWithoutPrompt = true;
      mainWindow.close();
    }
  });
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'lot-media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

app.whenReady().then(() => {
  // Serve local proxy/source videos cleanly to renderer <video> tags with Range support
  protocol.handle('lot-media', (request) => {
    const rawPath = decodeURIComponent(request.url.replace(/^lot-media:\/\/file\//, ''));
    return net.fetch(pathToFileURL(rawPath).toString());
  });

  startEngineSidecar();
  registerIpcHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  stopEngineSidecar();
});

app.on('window-all-closed', () => {
  stopEngineSidecar();
  if (process.platform !== 'darwin') app.quit();
});
