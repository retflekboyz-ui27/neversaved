import { Drive, FileItem, fetchFileBlob } from "./drive";
import { createStream, ensureServiceWorker } from "./stream";
import {
  hasNativeVideoThumb,
  nativeThumbClear,
  nativeThumbLoad,
  nativeThumbRemove,
  nativeThumbSave,
  requestNativeVideoThumb,
} from "./native";

type Entry = { url: string; size: number };

const imageCache = new Map<string, Entry>();
const imagePending = new Map<string, Promise<string>>();
const videoCache = new Map<string, Entry>();
const videoPending = new Map<string, Promise<string | null>>();
const videoFailed = new Set<string>();
let limitBytes = 1024 * 1024 * 1024;

/** Batasi total byte thumbnail yang disimpan di memori (0 = tanpa batas). */
export function setThumbLimit(bytes: number): void {
  limitBytes = Math.max(0, Math.floor(bytes) || 0);
}

function remember(cache: Map<string, Entry>, key: string, blob: Blob, persist = false): string {
  const hit = cache.get(key);
  if (hit) return hit.url;
  const url = URL.createObjectURL(blob);
  let total = blob.size;
  cache.forEach((e) => {
    total += e.size;
  });
  if (limitBytes <= 0 || total <= limitBytes) cache.set(key, { url, size: blob.size });
  if (persist) void nativeThumbSave(key, blob);
  return url;
}

export function cachedThumb(key: string): string | undefined {
  return imageCache.get(key)?.url;
}

/** Simpan URL pratinjau ke cache thumbnail supaya tidak diunduh ulang. */
export function cacheThumbBlob(key: string, blob: Blob): string {
  return remember(imageCache, key, blob, true);
}

export async function loadThumb(drive: Drive, item: FileItem, key: string): Promise<string> {
  const hit = imageCache.get(key);
  if (hit) return hit.url;
  let pending = imagePending.get(key);
  if (!pending) {
    pending = (async () => {
      const saved = await nativeThumbLoad(key);
      if (saved) return remember(imageCache, key, saved, false);
      const blob = await fetchFileBlob(drive, item);
      return remember(imageCache, key, blob, true);
    })().finally(() => imagePending.delete(key));
    imagePending.set(key, pending);
  }
  return pending;
}

export function cachedVideoThumb(key: string): string | undefined {
  return videoCache.get(key)?.url;
}

/** Ambil satu frame video sebagai thumbnail tanpa mengunduh seluruh file. */
export async function loadVideoThumb(
  drive: Drive,
  item: FileItem,
  key: string
): Promise<string | null> {
  const hit = videoCache.get(key);
  if (hit) return hit.url;
  let pending = videoPending.get(key);
  if (!pending) {
    pending = (async () => {
      const saved = await nativeThumbLoad(key);
      if (saved) return remember(videoCache, key, saved, false);
      if (videoFailed.has(key)) return null;
      const blob = await captureVideoThumb(drive, item);
      if (!blob) {
        videoFailed.add(key);
        return null;
      }
      return remember(videoCache, key, blob, true);
    })()
      .catch(() => {
        videoFailed.add(key);
        return null;
      })
      .finally(() => videoPending.delete(key));
    videoPending.set(key, pending);
  }
  return pending;
}

export function dropThumb(key: string): void {
  const img = imageCache.get(key);
  if (img) {
    try {
      URL.revokeObjectURL(img.url);
    } catch {}
    imageCache.delete(key);
  }
  const vid = videoCache.get(key);
  if (vid) {
    try {
      URL.revokeObjectURL(vid.url);
    } catch {}
    videoCache.delete(key);
  }
  imagePending.delete(key);
  videoPending.delete(key);
  videoFailed.delete(key);
  nativeThumbRemove(key);
}

export function clearThumbs(): void {
  const revoke = (e: Entry) => {
    try {
      URL.revokeObjectURL(e.url);
    } catch {}
  };
  imageCache.forEach(revoke);
  videoCache.forEach(revoke);
  imageCache.clear();
  videoCache.clear();
  imagePending.clear();
  videoPending.clear();
  videoFailed.clear();
  nativeThumbClear();
}

export function thumbStats(): { count: number; bytes: number } {
  let count = 0;
  let bytes = 0;
  imageCache.forEach((e) => {
    count++;
    bytes += e.size;
  });
  videoCache.forEach((e) => {
    count++;
    bytes += e.size;
  });
  return { count, bytes };
}

/* ---------- pembuat thumbnail video ---------- */

let activeCaptures = 0;
const captureWaiters: (() => void)[] = [];
const MAX_CAPTURES = 2;

async function acquireCapture(): Promise<void> {
  if (activeCaptures < MAX_CAPTURES) {
    activeCaptures++;
    return;
  }
  await new Promise<void>((resolve) => captureWaiters.push(resolve));
  activeCaptures++;
}

function releaseCapture(): void {
  activeCaptures = Math.max(0, activeCaptures - 1);
  const next = captureWaiters.shift();
  if (next) next();
}

function waitFor(video: HTMLVideoElement, event: string, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let done = false;
    const cleanup = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      video.removeEventListener(event, onOk);
      video.removeEventListener("error", onErr);
    };
    const onOk = () => {
      cleanup();
      resolve();
    };
    const onErr = () => {
      cleanup();
      reject(new Error("video-error"));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("timeout"));
    }, ms);
    video.addEventListener(event, onOk, { once: true });
    video.addEventListener("error", onErr, { once: true });
  });
}

async function drawFrame(video: HTMLVideoElement): Promise<Blob | null> {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return null;
  const scale = Math.min(1, 480 / vw);
  const w = Math.max(1, Math.round(vw * scale));
  const h = Math.max(1, Math.round(vh * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, w, h);
  return new Promise<Blob | null>((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), "image/jpeg", 0.72);
    } catch {
      resolve(null);
    }
  });
}

async function captureFromUrl(url: string): Promise<Blob | null> {
  const video = document.createElement("video");
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.style.cssText = "position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0;pointer-events:none";
  document.body.appendChild(video);
  try {
    const meta = waitFor(video, "loadedmetadata", 15000);
    video.src = url;
    video.load();
    let playing: Promise<unknown> = Promise.resolve();
    try {
      playing = Promise.resolve(video.play()).catch(() => {});
    } catch {}
    await meta;
    try {
      await Promise.race([playing, new Promise<void>((resolve) => setTimeout(resolve, 2500))]);
    } catch {}
    try {
      video.pause();
    } catch {}
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const target =
      duration > 0.2 ? Math.min(Math.max(0.1, duration * 0.1), Math.max(0.1, duration - 0.1)) : 0.1;
    const seeked = waitFor(video, "seeked", 8000).catch(() => {});
    try {
      video.currentTime = target;
    } catch {}
    await seeked;
    if (video.readyState < 2) {
      await waitFor(video, "loadeddata", 6000).catch(() => {});
    }
    if ("requestVideoFrameCallback" in video) {
      await Promise.race([
        new Promise<void>((resolve) => {
          try {
            (video as any).requestVideoFrameCallback(() => resolve());
          } catch {
            resolve();
          }
        }),
        new Promise<void>((resolve) => setTimeout(resolve, 1500)),
      ]);
    } else {
      await new Promise<void>((resolve) => setTimeout(resolve, 120));
    }
    return await drawFrame(video);
  } finally {
    try {
      video.pause();
      video.removeAttribute("src");
      video.load();
      video.remove();
    } catch {}
  }
}

async function captureVideoThumb(drive: Drive, item: FileItem): Promise<Blob | null> {
  if (typeof document === "undefined") return null;
  await acquireCapture();
  try {
    // Di APK: MediaMetadataRetriever native mengambil frame langsung dari
    // stream Telegram lewat BridgeMediaDataSource (tanpa <video> WebView).
    if (hasNativeVideoThumb() && item.size > 0) {
      const handle = createStream(drive, item);
      try {
        const nativeBlob = await requestNativeVideoThumb(handle.token, item.size, item.name);
        if (nativeBlob) return nativeBlob;
      } finally {
        handle.revoke();
      }
      // Retriever native gagal: untuk file kecil coba unduh lalu ambil frame;
      // file besar jangan memaksa unduh penuh.
      if (item.size > 12 * 1024 * 1024) return null;
    } else {
      const canStream = await ensureServiceWorker();
      if (canStream) {
        const handle = createStream(drive, item);
        try {
          const streamBlob = await captureFromUrl(handle.url);
          if (streamBlob) return streamBlob;
        } finally {
          handle.revoke();
        }
      }
    }
    // Tanpa streaming, hanya video kecil yang dibuatkan thumbnail.
    if (item.size > 0 && item.size <= 12 * 1024 * 1024) {
      const blob = await fetchFileBlob(drive, item);
      const url = URL.createObjectURL(blob);
      try {
        return await captureFromUrl(url);
      } finally {
        try {
          URL.revokeObjectURL(url);
        } catch {}
      }
    }
    return null;
  } finally {
    releaseCapture();
  }
}
