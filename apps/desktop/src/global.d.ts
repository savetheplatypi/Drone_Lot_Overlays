import type { DesktopBridge } from '../electron/preload';

declare global {
  interface Window {
    lotDesktop?: DesktopBridge;
  }
}

export {};
