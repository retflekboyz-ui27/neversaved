// Bridge fitur native Android (pemutar media, thumbnail, dan privasi).
// Semua fungsi aman dipanggil di web biasa: bila bridge tidak tersedia,
// fungsi mengembalikan nilai "tidak tersedia" dan pemanggil memakai fallback web.

import { base64ToBytes, bytesToBase64 } from "./base64";

type AnyBridge = Record<string, any>;

function bridge(): AnyBridge | null {
  try {
    const n = (globalThis as any).NeversavedNative;
    if (n && typeof n === "object") return n as AnyBridge;
  } catch {}
  return null;
}

/* ---------- pemutar media native ---------- */

type NativePlayerBridge = {
  playMedia: (token: string, size: number, mime: string, name: string, startAtSec: number) => boolean;
  closeMedia: () => void;
};

function playerBridge(): NativePlayerBridge | null {
  const n = bridge();
  if (n && typeof n.playMedia === "function" && typeof n.closeMedia === "function") {
    return n as unknown as NativePlayerBridge;
  }
  return null;
}

export type NativePlayerEvent = {
  type: "closed" | "ended" | "error";
  position: number;
  duration: number;
  message: string;
};

type PlayerListener = (ev: NativePlayerEvent) => void;
const playerListeners = new Set<PlayerListener>();
let playerHookInstalled = false;

function installPlayerHook(): void {
  if (playerHookInstalled) return;
  playerHookInstalled = true;
  (globalThis as any).__nsNativePlayerEvent = (
    type: unknown,
    position: unknown,
    duration: unknown,
    message: unknown
  ) => {
    const t = type === "ended" || type === "error" ? type : "closed";
    const ev: NativePlayerEvent = {
      type: t,
      position: Number(position) || 0,
      duration: Number(duration) || 0,
      message: typeof message === "string" ? message : "",
    };
    for (const cb of Array.from(playerListeners)) {
      try {
        cb(ev);
      } catch {}
    }
  };
}

export function hasNativePlayer(): boolean {
  return !!playerBridge();
}

export function onNativePlayerEvent(cb: PlayerListener): () => void {
  if (typeof window === "undefined") return () => {};
  installPlayerHook();
  playerListeners.add(cb);
  return () => {
    playerListeners.delete(cb);
  };
}

export function playNativeMedia(opts: {
  token: string;
  size: number;
  mime: string;
  name: string;
  startAtSec: number;
}): boolean {
  const p = playerBridge();
  if (!p) return false;
  try {
    return !!p.playMedia(
      String(opts.token || ""),
      Number(opts.size) || 0,
      String(opts.mime || "application/octet-stream"),
      String(opts.name || "Media"),
      Math.max(0, Number(opts.startAtSec) || 0)
    );
  } catch {
    return false;
  }
}

export function closeNativeMedia(): void {
  const p = playerBridge();
  if (!p) return;
  try {
    p.closeMedia();
  } catch {}
}

/* ---------- berbagi file native (Android share sheet) ---------- */

type NativeShareBridge = {
  shareBegin: (name: string, mime: string) => void;
  shareWrite: (base64: string) => void;
  shareEnd: () => void;
  shareCancel: () => void;
};

function shareBridge(): NativeShareBridge | null {
  const n = bridge();
  if (
    n &&
    typeof n.shareBegin === "function" &&
    typeof n.shareWrite === "function" &&
    typeof n.shareEnd === "function" &&
    typeof n.shareCancel === "function"
  ) {
    return n as unknown as NativeShareBridge;
  }
  return null;
}

/** true bila aplikasi Android bisa membuka menu berbagi tanpa unduh manual. */
export function hasNativeShare(): boolean {
  return !!shareBridge();
}

/**
 * Kirim isi file ke aplikasi Android lalu buka menu berbagi sistem.
 * Mengembalikan false bila bridge tidak tersedia atau gagal.
 */
export async function shareBlobNative(blob: Blob, name: string, mime: string): Promise<boolean> {
  const b = shareBridge();
  if (!b) return false;
  const safeName = String(name || "file");
  const safeMime = String(mime || blob.type || "application/octet-stream");
  try {
    b.shareBegin(safeName, safeMime);
  } catch {
    return false;
  }
  try {
    const CHUNK = 512 * 1024;
    const STEP = 0x8000;
    for (let off = 0; off < blob.size; off += CHUNK) {
      const bytes = new Uint8Array(await blob.slice(off, off + CHUNK).arrayBuffer());
      let bin = "";
      for (let i = 0; i < bytes.length; i += STEP) {
        bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + STEP)) as any);
      }
      b.shareWrite(btoa(bin));
      if (Math.floor(off / CHUNK) % 4 === 3) await new Promise((r) => setTimeout(r, 0));
    }
    b.shareEnd();
    return true;
  } catch {
    try {
      b.shareCancel();
    } catch {}
    return false;
  }
}

/* ---------- thumbnail video native (MediaMetadataRetriever) ---------- */

type NativeThumbBridge = {
  requestVideoThumb: (token: string, size: number, name: string) => boolean;
};

function thumbBridge(): NativeThumbBridge | null {
  const n = bridge();
  if (n && typeof n.requestVideoThumb === "function") return n as unknown as NativeThumbBridge;
  return null;
}

export function hasNativeVideoThumb(): boolean {
  return !!thumbBridge();
}

type ThumbWaiter = {
  resolve: (blob: Blob | null) => void;
  timer: ReturnType<typeof setTimeout>;
};

const thumbWaiters = new Map<string, ThumbWaiter>();
let thumbHookInstalled = false;

function installThumbHook(): void {
  if (thumbHookInstalled) return;
  thumbHookInstalled = true;
  (globalThis as any).__nsThumbEvent = (token: unknown, ok: unknown, data: unknown) => {
    const key = String(token || "");
    const w = thumbWaiters.get(key);
    if (!w) return;
    thumbWaiters.delete(key);
    clearTimeout(w.timer);
    if (!ok || typeof data !== "string" || !data) {
      w.resolve(null);
      return;
    }
    try {
      const bytes = base64ToBytes(data);
      w.resolve(new Blob([bytes as unknown as BlobPart], { type: "image/jpeg" }));
    } catch {
      w.resolve(null);
    }
  };
}

export function requestNativeVideoThumb(token: string, size: number, name: string): Promise<Blob | null> {
  const b = thumbBridge();
  if (!b || typeof window === "undefined") return Promise.resolve(null);
  installThumbHook();
  return new Promise<Blob | null>((resolve) => {
    const timer = setTimeout(() => {
      thumbWaiters.delete(token);
      resolve(null);
    }, 30000);
    thumbWaiters.set(token, { resolve, timer });
    try {
      const ok = b.requestVideoThumb(token, Number(size) || 0, String(name || "video"));
      if (!ok) {
        clearTimeout(timer);
        thumbWaiters.delete(token);
        resolve(null);
      }
    } catch {
      clearTimeout(timer);
      thumbWaiters.delete(token);
      resolve(null);
    }
  });
}

/* ---------- privasi native ---------- */

type NativePrivacyBridge = {
  isAppLockEnabled: () => boolean;
  isDeviceSecure: () => boolean;
  setAppLockEnabled: (enabled: boolean) => boolean;
  isScreenSecureEnabled: () => boolean;
  setScreenSecureEnabled: (enabled: boolean) => boolean;
  isThumbEncryptionEnabled: () => boolean;
  setThumbEncryptionEnabled: (enabled: boolean) => boolean;
};

export type NativePrivacyState = {
  available: boolean;
  appLock: boolean;
  deviceSecure: boolean;
  screenSecure: boolean;
  thumbEncryption: boolean;
};

function privacyBridge(): NativePrivacyBridge | null {
  const n = bridge();
  if (
    n &&
    typeof n.isAppLockEnabled === "function" &&
    typeof n.isDeviceSecure === "function" &&
    typeof n.setAppLockEnabled === "function" &&
    typeof n.isScreenSecureEnabled === "function" &&
    typeof n.setScreenSecureEnabled === "function" &&
    typeof n.isThumbEncryptionEnabled === "function" &&
    typeof n.setThumbEncryptionEnabled === "function"
  ) {
    return n as unknown as NativePrivacyBridge;
  }
  return null;
}

export function hasNativePrivacy(): boolean {
  return !!privacyBridge();
}

export function getNativePrivacyState(): NativePrivacyState {
  const b = privacyBridge();
  if (!b) {
    return {
      available: false,
      appLock: false,
      deviceSecure: false,
      screenSecure: false,
      thumbEncryption: false,
    };
  }
  let appLock = false;
  let deviceSecure = false;
  let screenSecure = false;
  let thumbEncryption = false;
  try {
    appLock = !!b.isAppLockEnabled();
    deviceSecure = !!b.isDeviceSecure();
    screenSecure = !!b.isScreenSecureEnabled();
    thumbEncryption = !!b.isThumbEncryptionEnabled();
  } catch {}
  return {
    available: true,
    appLock,
    deviceSecure,
    screenSecure,
    thumbEncryption,
  };
}

export function setNativeAppLock(enabled: boolean): NativePrivacyState {
  const b = privacyBridge();
  if (b) {
    try {
      b.setAppLockEnabled(!!enabled);
    } catch {}
  }
  return getNativePrivacyState();
}

export function setNativeScreenSecure(enabled: boolean): NativePrivacyState {
  const b = privacyBridge();
  if (b) {
    try {
      b.setScreenSecureEnabled(!!enabled);
    } catch {}
  }
  return getNativePrivacyState();
}

export function setNativeThumbEncryption(enabled: boolean): NativePrivacyState {
  const b = privacyBridge();
  if (b) {
    try {
      b.setThumbEncryptionEnabled(!!enabled);
    } catch {}
  }
  return getNativePrivacyState();
}

/* ---------- cache thumbnail terenkripsi native ---------- */

type NativeThumbCacheBridge = {
  isThumbEncryptionEnabled: () => boolean;
  thumbCacheSet: (key: string, value: string) => boolean;
  thumbCacheGet: (key: string) => string | null;
  thumbCacheRemove: (key: string) => void;
  thumbCacheClear: () => void;
};

function thumbCacheBridge(): NativeThumbCacheBridge | null {
  const n = bridge();
  if (
    n &&
    typeof n.isThumbEncryptionEnabled === "function" &&
    typeof n.thumbCacheSet === "function" &&
    typeof n.thumbCacheGet === "function" &&
    typeof n.thumbCacheRemove === "function" &&
    typeof n.thumbCacheClear === "function"
  ) {
    return n as unknown as NativeThumbCacheBridge;
  }
  return null;
}

export async function nativeThumbSave(key: string, blob: Blob): Promise<void> {
  const b = thumbCacheBridge();
  if (!b) return;
  try {
    if (!b.isThumbEncryptionEnabled()) return;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (!bytes.length) return;
    const mime = blob.type || "image/jpeg";
    b.thumbCacheSet(key, `${mime}\n${bytesToBase64(bytes)}`);
  } catch {}
}

export async function nativeThumbLoad(key: string): Promise<Blob | null> {
  const b = thumbCacheBridge();
  if (!b) return null;
  try {
    if (!b.isThumbEncryptionEnabled()) return null;
    const stored = b.thumbCacheGet(key);
    if (!stored || typeof stored !== "string") return null;
    const nl = stored.indexOf("\n");
    const mime = nl > 0 ? stored.slice(0, nl) : "image/jpeg";
    const b64 = nl > 0 ? stored.slice(nl + 1) : stored;
    const bytes = base64ToBytes(b64);
    if (!bytes.length) return null;
    return new Blob([bytes as unknown as BlobPart], { type: mime || "image/jpeg" });
  } catch {
    return null;
  }
}

export function nativeThumbRemove(key: string): void {
  const b = thumbCacheBridge();
  if (!b) return;
  try {
    b.thumbCacheRemove(key);
  } catch {}
}

export function nativeThumbClear(): void {
  const b = thumbCacheBridge();
  if (!b) return;
  try {
    b.thumbCacheClear();
  } catch {}
}
