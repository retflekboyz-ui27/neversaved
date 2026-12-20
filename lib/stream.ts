// Jembatan streaming antara halaman (GramJS) dan Service Worker / native Android.
// Service Worker (web) atau WebViewClient native (APK) tidak bisa memakai koneksi
// Telegram milik halaman, jadi video/audio meminta potongan byte lewat halaman ini.

import { Drive, FileItem, streamFileRange } from "./drive";
import { errMsg, guessMime } from "./format";

type StreamEntry = { drive: Drive; item: FileItem };

const registry = new Map<string, StreamEntry>();
const activePorts = new Map<string, Set<MessagePort>>();
let bridgeInstalled = false;
let nativeHooksInstalled = false;
let swPromise: Promise<boolean> | null = null;

type NativeStreamBridge = {
  streamWrite: (id: number, base64: string) => boolean;
  streamEnd: (id: number) => void;
  streamFail: (id: number, message: string) => void;
};

function nativeStreamBridge(): NativeStreamBridge | null {
  try {
    const n = (globalThis as any).NeversavedNative;
    if (
      n &&
      typeof n.streamWrite === "function" &&
      typeof n.streamEnd === "function" &&
      typeof n.streamFail === "function"
    ) {
      return n as NativeStreamBridge;
    }
  } catch {}
  return null;
}

/** true bila aplikasi Android menyediakan bridge streaming native (tanpa Service Worker). */
export function hasNativeStreaming(): boolean {
  return !!nativeStreamBridge();
}

function unregisterServiceWorkers(): void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    const sw = navigator.serviceWorker as ServiceWorkerContainer & {
      getRegistrations?: () => Promise<ServiceWorkerRegistration[]>;
    };
    if (typeof sw.getRegistrations === "function") {
      sw.getRegistrations()
        .then((regs) => {
          for (const r of regs) {
            try {
              void r.unregister().catch(() => {});
            } catch {}
          }
        })
        .catch(() => {});
    }
  } catch {}
}

/* ---------- bridge Service Worker (web) ---------- */

function installBridge() {
  if (bridgeInstalled) return;
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  bridgeInstalled = true;

  navigator.serviceWorker.addEventListener("message", (ev: MessageEvent) => {
    const data: any = ev.data;
    if (!data || data.t !== "ns-stream-open") return;
    const port: MessagePort | undefined = ev.ports && ev.ports[0];
    if (!port) return;
    const token = String(data.token || "");
    const entry = registry.get(token);
    if (!entry) {
      try {
        port.postMessage({ t: "error", message: "File tidak tersedia untuk streaming." });
      } catch {}
      return;
    }

    let set = activePorts.get(token);
    if (!set) {
      set = new Set();
      activePorts.set(token, set);
    }
    set.add(port);
    const cleanupPort = () => {
      const s = activePorts.get(token);
      if (s) {
        s.delete(port);
        if (!s.size) activePorts.delete(token);
      }
      closed = true;
      try {
        port.close();
      } catch {}
    };

    let closed = false;
    const start = Math.max(0, Number(data.start) || 0);
    const end = Math.max(start, Number(data.end ?? entry.item.size - 1) || 0);
    const gen = streamFileRange(entry.drive, entry.item, start, end);
    let chain: Promise<void> = Promise.resolve();

    port.onmessage = (e: MessageEvent) => {
      const m: any = e.data;
      if (!m || closed) return;
      if (m.t === "cancel") {
        closed = true;
        try {
          gen.return(undefined as any).catch(() => {});
        } catch {}
        cleanupPort();
        return;
      }
      if (m.t !== "pull") return;
      chain = chain.then(async () => {
        if (closed) return;
        try {
          const r = await gen.next();
          if (closed) return;
          if (r.done) {
            port.postMessage({ t: "done" });
          } else {
            const src = r.value as Uint8Array;
            const copy = new Uint8Array(src.byteLength);
            copy.set(src);
            port.postMessage({ t: "chunk", data: copy.buffer }, [copy.buffer]);
          }
        } catch (err) {
          if (closed) return;
          try {
            port.postMessage({ t: "error", message: errMsg(err) });
          } catch {}
        }
      });
    };
    try {
      port.start?.();
      port.postMessage({ t: "ready" });
    } catch {
      cleanupPort();
    }
  });
}

/* ---------- bridge native Android (tanpa Service Worker) ---------- */

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const STEP = 0x8000;
  for (let i = 0; i < bytes.length; i += STEP) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + STEP));
    bin += String.fromCharCode.apply(null, Array.from(sub) as any);
  }
  return btoa(bin);
}

type NativeCtl = {
  token: string;
  gen: AsyncGenerator<Uint8Array, void, unknown>;
  chain: Promise<void>;
  done: boolean;
  cancelled: boolean;
};

const nativeStreams = new Map<number, NativeCtl>();

function cancelNativeStream(id: number, notifyNative: boolean): void {
  const bridge = nativeStreamBridge();
  const ctl = nativeStreams.get(id);
  if (!ctl) return;
  ctl.cancelled = true;
  ctl.done = true;
  nativeStreams.delete(id);
  try {
    ctl.gen.return(undefined as any).catch(() => {});
  } catch {}
  if (notifyNative && bridge) {
    try {
      bridge.streamFail(id, "Stream ditutup");
    } catch {}
  }
}

function installNativeHooks() {
  if (nativeHooksInstalled) return;
  nativeHooksInstalled = true;
  const g = globalThis as any;

  g.__nsNativeStreamStart = (id: number, token: string, start: number, end: number): boolean => {
    const bridge = nativeStreamBridge();
    if (!bridge) return false;
    const key = Number(id);
    if (!isFinite(key)) return false;
    const entry = registry.get(String(token || ""));
    if (!entry) return false;
    const old = nativeStreams.get(key);
    if (old) cancelNativeStream(key, false);
    const total = entry.item.size || 0;
    const from = Math.max(0, Number(start) || 0);
    const to = Math.max(from, Number(end ?? total - 1) || 0);
    nativeStreams.set(key, {
      token: String(token || ""),
      gen: streamFileRange(entry.drive, entry.item, from, to),
      chain: Promise.resolve(),
      done: false,
      cancelled: false,
    });
    return true;
  };

  g.__nsNativeStreamPull = (id: number): boolean => {
    const bridge = nativeStreamBridge();
    const key = Number(id);
    const ctl = nativeStreams.get(key);
    if (!bridge || !ctl || ctl.done || ctl.cancelled) return false;
    ctl.chain = ctl.chain.then(async () => {
      if (ctl.done || ctl.cancelled) return;
      try {
        const r = await ctl.gen.next();
        if (ctl.done || ctl.cancelled) return;
        if (r.done) {
          ctl.done = true;
          nativeStreams.delete(key);
          try {
            bridge.streamEnd(key);
          } catch {}
          return;
        }
        const bytes = r.value as Uint8Array;
        if (!bytes || bytes.byteLength === 0) return;
        const ok = bridge.streamWrite(key, bytesToBase64(bytes));
        if (!ok) {
          ctl.cancelled = true;
          nativeStreams.delete(key);
          try {
            await ctl.gen.return(undefined as any);
          } catch {}
        }
      } catch (err) {
        if (ctl.cancelled) return;
        ctl.done = true;
        nativeStreams.delete(key);
        try {
          bridge.streamFail(key, errMsg(err));
        } catch {}
      }
    });
    return true;
  };

  g.__nsNativeStreamCancel = (id: number): void => {
    cancelNativeStream(Number(id), false);
  };
}

export function installStreamBridge(): void {
  installNativeHooks();
  installBridge();
  if (nativeStreamBridge()) unregisterServiceWorkers();
}

/** Daftarkan Service Worker (web) atau pakai streaming native Android. */
export function ensureServiceWorker(): Promise<boolean> {
  installNativeHooks();
  if (nativeStreamBridge()) {
    installBridge();
    unregisterServiceWorkers();
    return Promise.resolve(true);
  }
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return Promise.resolve(false);
  installBridge();
  if (navigator.serviceWorker.controller) return Promise.resolve(true);
  if (swPromise) return swPromise;
  swPromise = (async () => {
    try {
      await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise<void>((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            navigator.serviceWorker.removeEventListener("controllerchange", finish);
            resolve();
          };
          navigator.serviceWorker.addEventListener("controllerchange", finish);
          setTimeout(finish, 3000);
        });
      }
      return !!navigator.serviceWorker.controller;
    } catch {
      swPromise = null;
      return false;
    }
  })();
  return swPromise;
}

export function streamingActive(): boolean {
  if (nativeStreamBridge()) return true;
  return (
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    !!navigator.serviceWorker.controller
  );
}

export type StreamHandle = { token: string; url: string; revoke: () => void };

/** Buat URL streaming untuk satu file. Panggil revoke() saat elemen media ditutup. */
export function createStream(drive: Drive, item: FileItem): StreamHandle {
  installNativeHooks();
  installBridge();
  const token = crypto.randomUUID();
  registry.set(token, { drive, item });
  const mime = guessMime(item.name, item.mime);
  const url = `/__ns_stream/${token}?size=${encodeURIComponent(String(item.size))}&mime=${encodeURIComponent(mime)}`;
  return {
    token,
    url,
    revoke: () => {
      registry.delete(token);
      const ports = activePorts.get(token);
      if (ports) {
        ports.forEach((p) => {
          try {
            p.postMessage({ t: "cancel" });
            p.close();
          } catch {}
        });
        activePorts.delete(token);
      }
      for (const [id, ctl] of Array.from(nativeStreams.entries())) {
        if (ctl.token === token) cancelNativeStream(id, true);
      }
    },
  };
}
