import { contextBridge, ipcRenderer } from 'electron';

export interface DesktopBridge {
  getEngineUrl: () => Promise<string>;
  openVideoDialog: () => Promise<string | null>;
  openKmlDialog: () => Promise<string | null>;
  openProjectDialog: () => Promise<string | null>;
  openFontDialog: () => Promise<{ family: string; dataUrl: string; filePath: string } | null>;
  saveProjectDialog: (defaultName?: string) => Promise<string | null>;
  saveExportDialog: (codec: string, defaultName?: string) => Promise<string | null>;
  readJsonFile: (filePath: string) => Promise<unknown>;
  writeJsonFile: (filePath: string, data: unknown) => Promise<boolean>;
  listSystemFonts: () => Promise<Array<{ family: string; filePath: string; isCustom: boolean }>>;
  loadFontFile: (filePath: string) => Promise<{ family: string; dataUrl: string }>;
  toMediaUrl: (localPath: string) => string;
}

const api: DesktopBridge = {
  getEngineUrl: () => ipcRenderer.invoke('engine:getUrl'),
  openVideoDialog: () => ipcRenderer.invoke('dialog:openVideo'),
  openKmlDialog: () => ipcRenderer.invoke('dialog:openKml'),
  openProjectDialog: () => ipcRenderer.invoke('dialog:openProject'),
  openFontDialog: () => ipcRenderer.invoke('dialog:openFont'),
  saveProjectDialog: (defaultName?: string) => ipcRenderer.invoke('dialog:saveProject', defaultName),
  saveExportDialog: (codec: string, defaultName?: string) =>
    ipcRenderer.invoke('dialog:saveExport', codec, defaultName),
  readJsonFile: (filePath: string) => ipcRenderer.invoke('fs:readJson', filePath),
  writeJsonFile: (filePath: string, data: unknown) =>
    ipcRenderer.invoke('fs:writeJson', filePath, data),
  listSystemFonts: () => ipcRenderer.invoke('fonts:list'),
  loadFontFile: (filePath: string) => ipcRenderer.invoke('fonts:loadFile', filePath),
  toMediaUrl: (localPath: string) => `lot-media://file/${encodeURIComponent(localPath)}`,
};

contextBridge.exposeInMainWorld('lotDesktop', api);
