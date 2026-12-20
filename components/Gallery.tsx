"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MouseEvent } from "react";
import {
  Drive,
  FileItem,
  fetchFileBlob,
} from "@/lib/drive";
import { cacheThumbBlob, cachedThumb } from "@/lib/thumbs";
import { errMsg, fileKind, fmtBytes, fmtDate, guessMime } from "@/lib/format";
import { createStream, ensureServiceWorker } from "@/lib/stream";
import {
  closeNativeMedia,
  hasNativePlayer,
  onNativePlayerEvent,
  playNativeMedia,
} from "@/lib/native";
import {
  IconBack,
  IconChevronLeft,
  IconChevronRight,
  IconDown,
  IconFile,
  IconMusic,
  IconShare,
  IconTrash,
  IconVideo,
} from "./icons";

export type GalleryEntry = {
  item: FileItem;
  drive?: Drive;
  driveId: string;
};

type Props = {
  entries: GalleryEntry[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  onShare: (entry: GalleryEntry) => void;
  onDownload: (entry: GalleryEntry) => void;
  onDelete?: (entry: GalleryEntry) => void;
  streaming: boolean;
  resumePlayback: boolean;
  autoplayNext: boolean;
};

function Slide({
  entry,
  active,
  streaming,
  resumePlayback,
  autoplayNext,
  onEnded,
}: {
  entry: GalleryEntry;
  active: boolean;
  streaming: boolean;
  resumePlayback: boolean;
  autoplayNext: boolean;
  onEnded?: () => void;
}) {
  const { item, drive } = entry;
  const key = `${entry.driveId}:${item.id}`;
  const posKey = `ns.pos:${entry.driveId}:${item.id}`;
  const kind = fileKind(item.name, item.mime);

  const [src, setSrc] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [streamed, setStreamed] = useState(false);
  const [forceBlob, setForceBlob] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const lastSaveRef = useRef(0);
  const nativeSupported = streaming && hasNativePlayer() && (kind === "video" || kind === "audio");
  const nativePlayable = active && nativeSupported;
  const [nativeRun, setNativeRun] = useState(0);
  const [nativePlaying, setNativePlaying] = useState(false);

  useEffect(() => {
    if (nativePlayable) return;
    let dead = false;
    let objUrl: string | null = null;
    let revokeStream: (() => void) | null = null;

    setSrc(null);
    setError("");
    setLoading(true);
    setProgress(0);
    setReady(false);
    setStreamed(false);

    (async () => {
      try {
        if (kind === "other") {
          if (!dead) setLoading(false);
          return;
        }

        if (!drive) throw new Error("File tidak tersedia.");

        if (kind === "image") {
          const cached = cachedThumb(key);
          if (cached) {
            if (dead) return;
            setSrc(cached);
            setLoading(false);
            return;
          }
          const blob = await fetchFileBlob(drive, item, {
            onProgress: (p) => {
              if (!dead) setProgress(p);
            },
          });
          if (dead) return;
          const url = cacheThumbBlob(key, blob);
          setSrc(url);
          setLoading(false);
          return;
        }

        if (streaming && !forceBlob) {
          const canStream = await ensureServiceWorker();
          if (dead) return;
          if (canStream) {
            const handle = createStream(drive, item);
            revokeStream = handle.revoke;
            setStreamed(true);
            setSrc(handle.url);
            setLoading(false);
            return;
          }
        }

        const blob = await fetchFileBlob(drive, item, {
          onProgress: (p) => {
            if (!dead) setProgress(p);
          },
        });
        if (dead) return;
        objUrl = URL.createObjectURL(blob);
        setStreamed(false);
        setSrc(objUrl);
        setLoading(false);
      } catch (e) {
        if (!dead) {
          setError(errMsg(e));
          setLoading(false);
        }
      }
    })();

    return () => {
      dead = true;
      if (objUrl) {
        try {
          URL.revokeObjectURL(objUrl);
        } catch {}
      }
      if (revokeStream) revokeStream();
    };
  }, [key, kind, drive, item, forceBlob, attempt, streaming, nativePlayable]);

  useEffect(() => {
    if (!nativePlayable || !drive) return;
    let dead = false;
    const handle = createStream(drive, item);
    setNativePlaying(true);
    setError("");
    const off = onNativePlayerEvent((ev) => {
      if (dead) return;
      setNativePlaying(false);
      if (resumePlayback) {
        try {
          if (ev.type === "ended" || !isFinite(ev.position) || ev.position <= 1) {
            localStorage.removeItem(posKey);
          } else if (!isFinite(ev.duration) || ev.position < ev.duration - 1) {
            localStorage.setItem(posKey, String(ev.position));
          }
        } catch {}
      }
      if (ev.type === "ended") {
        if (autoplayNext) onEnded?.();
        return;
      }
      if (ev.type === "error") {
        setError(ev.message || "Tidak dapat memutar file ini.");
      }
    });
    let startAt = 0;
    if (resumePlayback) {
      try {
        const saved = Number(localStorage.getItem(posKey));
        if (isFinite(saved) && saved > 1) startAt = saved;
      } catch {}
    }
    const ok = playNativeMedia({
      token: handle.token,
      size: item.size,
      mime: guessMime(item.name, item.mime),
      name: item.name,
      startAtSec: startAt,
    });
    if (!ok) {
      off();
      handle.revoke();
      setNativePlaying(false);
      setError("Pemutar Android tidak dapat dimulai.");
      return;
    }
    return () => {
      dead = true;
      off();
      try {
        closeNativeMedia();
      } catch {}
      handle.revoke();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, nativePlayable, nativeRun]);

  function applyResume(el: HTMLMediaElement) {
    if (!resumePlayback) return;
    try {
      const pos = Number(localStorage.getItem(posKey));
      if (!isFinite(pos) || pos <= 1) return;
      if (Number.isFinite(el.duration) && pos >= el.duration - 2) return;
      el.currentTime = pos;
    } catch {}
  }

  function savePos(el: HTMLMediaElement) {
    if (!resumePlayback) return;
    const now = Date.now();
    if (now - lastSaveRef.current < 4000) return;
    lastSaveRef.current = now;
    try {
      if (el.currentTime > 1) localStorage.setItem(posKey, String(el.currentTime));
    } catch {}
  }

  function handleEnded() {
    if (resumePlayback) {
      try {
        localStorage.removeItem(posKey);
      } catch {}
    }
    if (autoplayNext) onEnded?.();
  }

  function mediaError() {
    if (streamed && !forceBlob) {
      setError("");
      setReady(false);
      setForceBlob(true);
      return;
    }
    setReady(false);
    setError("Browser tidak dapat memutar file ini. Coba Unduh untuk membukanya di aplikasi lain.");
  }

  function retry() {
    setError("");
    if (nativeSupported) {
      setNativeRun((r) => r + 1);
      return;
    }
    setForceBlob(false);
    setAttempt((a) => a + 1);
  }

  if (kind === "other") {
    return (
      <div className="gal-fallback">
        <IconFile />
        <b>{item.name}</b>
        <p>Pratinjau tidak tersedia untuk jenis file ini ({fmtBytes(item.size)}). Gunakan tombol di bawah untuk membagikan atau mengunduhnya.</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="gal-fallback">
        <IconFile />
        <p className="state-err">{error}</p>
        <button type="button" className="btn ghost gal-retry" onClick={retry}>
          Coba lagi
        </button>
      </div>
    );
  }

  if (nativeSupported) {
    return (
      <div className="gal-fallback">
        <span className={`ficon ${kind}`}>{kind === "audio" ? <IconMusic /> : <IconVideo />}</span>
        <b>{item.name}</b>
        <p>
          {nativePlaying
            ? "Memutar di pemutar Android..."
            : `${fmtBytes(item.size)} · ${fmtDate(item.at)}`}
        </p>
        {!nativePlaying && (
          <button type="button" className="btn ghost gal-retry" onClick={() => setNativeRun((r) => r + 1)}>
            Putar di pemutar Android
          </button>
        )}
      </div>
    );
  }

  if (!src) {
    return (
      <div className="gal-loading">
        <span className="spinner" />
        <span>
          {kind === "image" ? "Memuat gambar" : kind === "video" ? "Menyiapkan video" : "Memuat audio"}
          {loading && progress > 0 ? `... ${Math.round(progress * 100)}%` : "..."}
        </span>
        {progress > 0 && (
          <div className="bar">
            <i style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        )}
      </div>
    );
  }

  if (kind === "image") {
    return (
      <>
        {!ready && (
          <div className="gal-spinner">
            <span className="spinner" />
          </div>
        )}
        <img
          className="gal-img"
          src={src}
          alt={item.name}
          draggable={false}
          onLoad={() => setReady(true)}
          onError={() => setError("Gambar tidak dapat ditampilkan.")}
        />
      </>
    );
  }

  if (kind === "video") {
    return (
      <>
        {!ready && (
          <div className="gal-spinner">
            <span className="spinner" />
          </div>
        )}
        <video
          className="gal-video"
          src={src}
          controls
          playsInline
          preload="metadata"
          onLoadedMetadata={(e) => {
            setReady(true);
            applyResume(e.currentTarget);
          }}
          onLoadedData={() => setReady(true)}
          onCanPlay={() => setReady(true)}
          onTimeUpdate={(e) => savePos(e.currentTarget)}
          onEnded={handleEnded}
          onError={mediaError}
        />
      </>
    );
  }

  return (
    <div className="gal-audio">
      <span className="ficon audio">
        <IconMusic />
      </span>
      <span className="gal-audio-name">{item.name}</span>
      {!ready && (
        <div className="gal-audio-load">
          <span className="spinner" />
          <span>Memuat audio...</span>
        </div>
      )}
      <audio
        src={src}
        controls
        preload="metadata"
        onLoadedMetadata={(e) => {
          setReady(true);
          applyResume(e.currentTarget);
        }}
        onCanPlay={() => setReady(true)}
        onTimeUpdate={(e) => savePos(e.currentTarget)}
        onEnded={handleEnded}
        onError={mediaError}
      />
      <span className="gal-audio-meta">
        {fmtBytes(item.size)} · {fmtDate(item.at)}
      </span>
    </div>
  );
}

export default function Gallery({
  entries,
  index,
  onIndex,
  onClose,
  onShare,
  onDownload,
  onDelete,
  streaming,
  resumePlayback,
  autoplayNext,
}: Props) {
  const trackRef = useRef<HTMLDivElement>(null);
  const indexRef = useRef(index);
  indexRef.current = index;
  const progRef = useRef(false);
  const progTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fromScrollRef = useRef(false);
  const scrollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastWidthRef = useRef(0);
  const [chrome, setChrome] = useState(true);

  const safeIndex = Math.max(0, Math.min(entries.length - 1, index));
  const entry = entries[safeIndex];

  function onStageTap(e: MouseEvent<HTMLDivElement>) {
    const t = e.target as HTMLElement | null;
    if (t && t.closest("button, a, input, audio")) return;
    setChrome((v) => !v);
  }

  useEffect(() => {
    return () => {
      if (progTimer.current) clearTimeout(progTimer.current);
      if (scrollTimer.current) clearTimeout(scrollTimer.current);
    };
  }, []);

  function markProgrammatic(ms = 500) {
    progRef.current = true;
    if (progTimer.current) clearTimeout(progTimer.current);
    progTimer.current = setTimeout(() => {
      progRef.current = false;
    }, ms);
  }

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  useLayoutEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const w = el.clientWidth || window.innerWidth || 1;
    lastWidthRef.current = w;
    el.scrollLeft = safeIndex * w;
    // hanya saat mount / saat entri berubah drastis
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries.length]);

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    if (fromScrollRef.current) {
      fromScrollRef.current = false;
      return;
    }
    const w = el.clientWidth || 1;
    const target = safeIndex * w;
    if (Math.abs(el.scrollLeft - target) > 4) {
      markProgrammatic();
      el.scrollTo({ left: target, behavior: "smooth" });
    }
  }, [safeIndex]);

  useEffect(() => {
    const el = trackRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      if (!w || w === lastWidthRef.current) return;
      lastWidthRef.current = w;
      el.scrollLeft = indexRef.current * w;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (indexRef.current < entries.length - 1) onIndex(indexRef.current + 1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (indexRef.current > 0) onIndex(indexRef.current - 1);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [entries.length, onClose, onIndex]);

  function handleScroll() {
    if (progRef.current) return;
    if (scrollTimer.current) clearTimeout(scrollTimer.current);
    scrollTimer.current = setTimeout(() => {
      const el = trackRef.current;
      if (!el || progRef.current) return;
      const w = el.clientWidth || 1;
      const i = Math.max(0, Math.min(entries.length - 1, Math.round(el.scrollLeft / w)));
      if (i !== indexRef.current) {
        fromScrollRef.current = true;
        onIndex(i);
      }
    }, 90);
  }

  function go(delta: number) {
    const next = Math.max(0, Math.min(entries.length - 1, safeIndex + delta));
    if (next !== safeIndex) onIndex(next);
  }

  if (!entry) return null;

  return (
    <div
      className={`gallery${chrome ? "" : " chrome-hidden"}`}
      role="dialog"
      aria-modal="true"
      aria-label={`Galeri ${entry.item.name}`}
    >
      <header className="gal-top">
        <button type="button" className="gal-ico" aria-label="Tutup galeri" onClick={onClose}>
          <IconBack />
        </button>
        <div className="gal-title">
          <b>{entry.item.name}</b>
          <small>
            {safeIndex + 1} / {entries.length} · {fmtBytes(entry.item.size)}
          </small>
        </div>
        <div className="gal-ico-spacer" aria-hidden="true" />
      </header>

      <div className="gal-stage" onClick={onStageTap}>
        <div className="gal-track" ref={trackRef} onScroll={handleScroll}>
          {entries.map((e, i) => (
            <div className="gal-slide" key={`${e.driveId}:${e.item.id}`}>
              {Math.abs(i - safeIndex) <= 1 && (
                <Slide
                  key={`${e.driveId}:${e.item.id}`}
                  entry={e}
                  active={i === safeIndex}
                  streaming={streaming}
                  resumePlayback={resumePlayback}
                  autoplayNext={autoplayNext}
                  onEnded={() => {
                    if (i < entries.length - 1) onIndex(i + 1);
                  }}
                />
              )}
            </div>
          ))}
        </div>
        {entries.length > 1 && (
          <>
            <button
              type="button"
              className="gal-nav prev"
              aria-label="Media sebelumnya"
              disabled={safeIndex <= 0}
              onClick={() => go(-1)}
            >
              <IconChevronLeft />
            </button>
            <button
              type="button"
              className="gal-nav next"
              aria-label="Media berikutnya"
              disabled={safeIndex >= entries.length - 1}
              onClick={() => go(1)}
            >
              <IconChevronRight />
            </button>
          </>
        )}
      </div>

      <footer className="gal-bottom">
        <button type="button" className="gal-act" onClick={() => onShare(entry)}>
          <IconShare />
          <span>Bagikan</span>
        </button>
        <button type="button" className="gal-act" onClick={() => onDownload(entry)}>
          <IconDown />
          <span>Unduh</span>
        </button>
        {onDelete && (
          <button type="button" className="gal-act danger" onClick={() => onDelete(entry)}>
            <IconTrash />
            <span>Hapus</span>
          </button>
        )}
      </footer>
    </div>
  );
}
