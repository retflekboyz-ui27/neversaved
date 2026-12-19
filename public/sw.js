// Service Worker Neversaved:
// Streaming video/audio langsung dari Telegram lewat halaman (Range request).
// Tidak ada cache aplikasi atau file offline; semua file tetap di Telegram.

const STREAM_PREFIX = "/__ns_stream/";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      try {
        await self.clients.claim();
      } catch {}
      // Bersihkan cache app-shell dari versi sebelumnya yang masih punya fitur offline.
      try {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      } catch {}
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" && req.method !== "HEAD") return;
  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith(STREAM_PREFIX)) {
    event.respondWith(handleStream(event, url));
  }
});

async function handleStream(event, url) {
  const token = decodeURIComponent(url.pathname.slice(STREAM_PREFIX.length));
  const size = Number(url.searchParams.get("size")) || 0;
  const mime = url.searchParams.get("mime") || "application/octet-stream";
  if (!token || !(size > 0)) return new Response("Not found", { status: 404 });

  const rangeHeader = event.request.headers.get("range");
  let start = 0;
  let end = size - 1;
  let partial = false;
  if (rangeHeader) {
    const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (m && (m[1] !== "" || m[2] !== "")) {
      partial = true;
      if (m[1] === "" && m[2] !== "") {
        const n = Number(m[2]);
        start = Math.max(0, size - n);
        end = size - 1;
      } else {
        start = m[1] === "" ? 0 : Number(m[1]);
        end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
      }
    }
  }
  if (!(start >= 0 && end >= start && start < size)) {
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  }

  const headers = {
    "Content-Type": mime,
    "Accept-Ranges": "bytes",
    "Content-Length": String(end - start + 1),
    "Cache-Control": "no-store",
  };
  if (partial) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  const status = partial ? 206 : 200;
  if (event.request.method === "HEAD") return new Response(null, { status, headers });

  let client = null;
  try {
    if (event.clientId) client = await self.clients.get(event.clientId);
    if (!client) {
      const all = await self.clients.matchAll({ includeUncontrolled: true, type: "window" });
      client = all.find((c) => c.id === event.clientId) || all[0] || null;
    }
  } catch {}
  if (!client) return new Response("Stream tidak tersedia", { status: 503 });

  const channel = new MessageChannel();
  const port = channel.port1;
  let readyResolve;
  let readyReject;
  const ready = new Promise((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  let pending = null;

  port.onmessage = (ev) => {
    const msg = ev.data || {};
    if (msg.t === "ready") {
      readyResolve();
      return;
    }
    if (msg.t === "error" && !pending) {
      readyReject(new Error(msg.message || "Stream gagal"));
      return;
    }
    if (pending) {
      const p = pending;
      pending = null;
      if (msg.t === "chunk") p.resolve(msg);
      else if (msg.t === "done") p.resolve({ t: "done" });
      else p.reject(new Error(msg.message || "Stream gagal"));
    }
  };

  try {
    client.postMessage({ t: "ns-stream-open", token, start, end }, [channel.port2]);
  } catch {
    return new Response("Stream gagal", { status: 502 });
  }

  try {
    await Promise.race([
      ready,
      new Promise((_, reject) => setTimeout(() => reject(new Error("Halaman tidak merespons")), 8000)),
    ]);
  } catch {
    try {
      port.postMessage({ t: "cancel" });
      port.close();
    } catch {}
    return new Response("Stream gagal", { status: 502 });
  }

  let finished = false;
  const cleanup = () => {
    if (finished) return;
    finished = true;
    try {
      port.postMessage({ t: "cancel" });
    } catch {}
    try {
      port.close();
    } catch {}
  };

  const stream = new ReadableStream({
    async pull(controller) {
      if (finished) return;
      let msg;
      try {
        msg = await new Promise((resolve, reject) => {
          pending = { resolve, reject };
          try {
            port.postMessage({ t: "pull" });
          } catch (e) {
            pending = null;
            reject(e);
          }
        });
      } catch (e) {
        msg = { t: "error", message: e && e.message };
      }
      if (finished) return;
      if (msg.t === "chunk") {
        controller.enqueue(new Uint8Array(msg.data));
      } else if (msg.t === "done") {
        cleanup();
        controller.close();
      } else {
        cleanup();
        controller.error(new Error(msg.message || "Stream gagal"));
      }
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, { status, headers });
}
