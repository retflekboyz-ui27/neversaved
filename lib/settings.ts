export type Settings = {
  keepFolderStructure: boolean;
  maxFileMB: number;
  cacheLimitMB: number;
  pureBlack: boolean;
  glass: boolean;
  reduceMotion: boolean;
  fileGrid: boolean;
  fileCols: number;
  galleryGrid: boolean;
  galleryCols: number;
  recentFiles: boolean;
  streaming: boolean;
  resumePlayback: boolean;
  autoplayNext: boolean;
  notifyBackup: boolean;
  notifyFailure: boolean;
  wifiOnly: boolean;
  parallel: number;
  retry: number;
  debug: boolean;
};

export const DEFAULT_SETTINGS: Settings = {
  keepFolderStructure: true,
  maxFileMB: 0,
  cacheLimitMB: 1024,
  pureBlack: false,
  glass: true,
  reduceMotion: false,
  fileGrid: true,
  fileCols: 2,
  galleryGrid: true,
  galleryCols: 3,
  recentFiles: true,
  streaming: true,
  resumePlayback: true,
  autoplayNext: false,
  notifyBackup: true,
  notifyFailure: true,
  wifiOnly: false,
  parallel: 2,
  retry: 3,
  debug: false,
};

const KEY = "ns.settings.v1";

function clamp(n: number, min: number, max: number, fallback: number): number {
  const v = Number(n);
  if (!isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

export function loadSettings(): Settings {
  if (typeof window === "undefined") return { ...DEFAULT_SETTINGS };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) {
      const base = { ...DEFAULT_SETTINGS };
      // Migrasi preferensi tampilan lama (ns.fileview) bila ada.
      try {
        const old = localStorage.getItem("ns.fileview");
        if (old === "grid") base.fileGrid = true;
        else if (old === "list") base.fileGrid = false;
      } catch {}
      return base;
    }
    const j = JSON.parse(raw) as Partial<Settings>;
    return {
      ...DEFAULT_SETTINGS,
      ...j,
      maxFileMB: Math.round(clamp(j.maxFileMB ?? DEFAULT_SETTINGS.maxFileMB, 0, 4096, DEFAULT_SETTINGS.maxFileMB)),
      cacheLimitMB: clamp(j.cacheLimitMB ?? DEFAULT_SETTINGS.cacheLimitMB, 64, 4096, DEFAULT_SETTINGS.cacheLimitMB),
      fileCols: clamp(j.fileCols ?? DEFAULT_SETTINGS.fileCols, 2, 5, DEFAULT_SETTINGS.fileCols),
      galleryCols: clamp(j.galleryCols ?? DEFAULT_SETTINGS.galleryCols, 2, 6, DEFAULT_SETTINGS.galleryCols),
      parallel: clamp(j.parallel ?? DEFAULT_SETTINGS.parallel, 1, 4, DEFAULT_SETTINGS.parallel),
      retry: clamp(j.retry ?? DEFAULT_SETTINGS.retry, 1, 6, DEFAULT_SETTINGS.retry),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s: Settings): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {}
}
