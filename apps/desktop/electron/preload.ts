import { contextBridge, ipcRenderer, webUtils } from 'electron';

export interface DesktopBridge {
  platform: NodeJS.Platform;
  getEngineUrl: () => Promise<string>;
  getPathForFile: (file: File) => string;
  revealInFolder: (filePath: string) => Promise<boolean>;
  openFolder: (dirPath: string) => Promise<boolean>;
  setDirtyState: (dirty: boolean, projectLabel?: string) => void;
  onRequestSaveBeforeClose: (cb: () => void) => () => void;
  confirmCloseAfterSave: (saved: boolean) => void;
  openVideoDialog: () => Promise<string | null>;
  openVideosDialog: () => Promise<string[]>;
  openKmlDialog: () => Promise<string | null>;
  openDirectoryDialog: (title?: string) => Promise<string | null>;
  openProjectDialog: () => Promise<string | null>;
  openFontDialog: () => Promise<{ family: string; dataUrl: string; filePath: string } | null>;
  saveProjectDialog: (defaultName?: string) => Promise<string | null>;
  saveExportDialog: (codec: string, defaultName?: string) => Promise<string | null>;
  readJsonFile: (filePath: string) => Promise<unknown>;
  writeJsonFile: (filePath: string, data: unknown) => Promise<boolean>;
  writeTextFile: (filePath: string, content: string) => Promise<boolean>;
  fileExists: (filePath: string) => Promise<boolean>;
  listSystemFonts: () => Promise<Array<{ family: string; filePath: string; isCustom: boolean }>>;
  loadFontFile: (filePath: string) => Promise<{ family: string; dataUrl: string }>;
  toMediaUrl: (localPath: string) => string;
}

const api: DesktopBridge = {
  platform: process.platform,
  getEngineUrl: () => ipcRenderer.invoke('engine:getUrl'),
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  revealInFolder: (filePath: string) => ipcRenderer.invoke('shell:revealInFolder', filePath),
  openFolder: (dirPath: string) => ipcRenderer.invoke('shell:openFolder', dirPath),
  setDirtyState: (dirty: boolean, projectLabel?: string) =>
    ipcRenderer.send('app:setDirtyState', dirty, projectLabel),
  onRequestSaveBeforeClose: (cb: () => void) => {
    const handler = () => cb();
    ipcRenderer.on('app:requestSaveBeforeClose', handler);
    return () => ipcRenderer.removeListener('app:requestSaveBeforeClose', handler);
  },
  confirmCloseAfterSave: (saved: boolean) =>
    ipcRenderer.send('app:confirmCloseAfterSave', saved),
  openVideoDialog: () => ipcRenderer.invoke('dialog:openVideo'),
  openVideosDialog: () => ipcRenderer.invoke('dialog:openVideos'),
  openKmlDialog: () => ipcRenderer.invoke('dialog:openKml'),
  openDirectoryDialog: (title?: string) => ipcRenderer.invoke('dialog:openDirectory', title),
  openProjectDialog: () => ipcRenderer.invoke('dialog:openProject'),
  openFontDialog: () => ipcRenderer.invoke('dialog:openFont'),
  saveProjectDialog: (defaultName?: string) => ipcRenderer.invoke('dialog:saveProject', defaultName),
  saveExportDialog: (codec: string, defaultName?: string) =>
    ipcRenderer.invoke('dialog:saveExport', codec, defaultName),
  readJsonFile: (filePath: string) => ipcRenderer.invoke('fs:readJson', filePath),
  writeJsonFile: (filePath: string, data: unknown) =>
    ipcRenderer.invoke('fs:writeJson', filePath, data),
  writeTextFile: (filePath: string, content: string) =>
    ipcRenderer.invoke('fs:writeText', filePath, content),
  fileExists: (filePath: string) => ipcRenderer.invoke('fs:exists', filePath),
  listSystemFonts: () => ipcRenderer.invoke('fonts:list'),
  loadFontFile: (filePath: string) => ipcRenderer.invoke('fonts:loadFile', filePath),
  toMediaUrl: (localPath: string) => `lot-media://file/${encodeURIComponent(localPath)}`,
};

contextBridge.exposeInMainWorld('lotDesktop', api);
