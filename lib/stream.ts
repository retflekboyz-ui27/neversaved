// Jembatan streaming antara halaman (GramJS) dan Service Worker.
// Service Worker tidak bisa memakai koneksi Telegram milik halaman, jadi video/audio
// meminta potongan byte lewat MessageChannel ke halaman ini.

import { Drive, FileItem, streamFileRange } from "./drive";
import { errMsg, guessMime } from "./format";

type StreamEntry = { drive: Drive; item: FileItem };

const registry = new Map<string, StreamEntry>();
const activePorts = new Map<string, Set<MessagePort>>();
let bridgeInstalled = false;
let swPromise: Promise<boolean> | null = null;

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

export function installStreamBridge(): void {
  installBridge();
}

/** Daftarkan Service Worker untuk streaming video/audio lewat range request. */
export function ensureServiceWorker(): Promise<boolean> {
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
  return (
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    !!navigator.serviceWorker.controller
  );
}

export type StreamHandle = { token: string; url: string; revoke: () => void };

/** Buat URL streaming untuk satu file. Panggil revoke() saat elemen media ditutup. */
export function createStream(drive: Drive, item: FileItem): StreamHandle {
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
    },
  };
}
