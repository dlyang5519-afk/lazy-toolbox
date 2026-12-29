/// <reference types="vite/client" />

interface Window {
  lazyDesktop?: {
    isDesktop?: boolean;
    hasInteractivePopup?: boolean;
    getAutoLaunch?: () => Promise<boolean>;
    setAutoLaunch?: (enabled: boolean) => Promise<boolean>;
    getHotkeyStatus?: () => Promise<{
      launcherHotkey: string;
      launcherRegistered: boolean;
      clipboardHotkey: string;
      clipboardRegistered: boolean;
      pasteFileHotkey: string;
      pasteFileRegistered: boolean;
      pinImageHotkey: string;
      pinImageRegistered: boolean;
      topmostHotkey: string;
      topmostRegistered: boolean;
      desktopPeekHotkey: string;
      desktopPeekRegistered: boolean;
    }>;
    openLauncher?: (tab?: 'launch' | 'clipboard') => Promise<boolean>;
    onNavigateModule?: (cb: (moduleId: string) => void) => () => void;
    onReceiveFiles?: (cb: (payload: { target: 'compress' | 'media'; token: string }) => void) => () => void;
    consumeDroppedFiles?: (
      token: string
    ) => Promise<Array<{ name: string; mimeType: string; ticket: string }>>;
    pasteClipboardToFile?: () => Promise<{ ok: boolean; path?: string; fileName?: string; dirLabel?: string; empty?: boolean }>;
    pinClipboardImage?: (clipId?: string) => Promise<{ ok: boolean; error?: string }>;
    ignoreNextClipboardText?: (text: string) => void;
  };
}
