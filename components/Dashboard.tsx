"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, FormEvent } from "react";
import {
  Drive,
  FileItem,
  FileVersion,
  createDrive,
  deleteFile,
  fetchFileBlob,
  listDrives,
  listFiles,
  regenerateRecovery,
  saveBlob,
  saveManifest,
  setFileState,
  unlockDrive,
  uploadFile,
} from "@/lib/drive";
import { clearCachedDriveKey } from "@/lib/crypto";
import {
  cachedThumb,
  cachedVideoThumb,
  clearThumbs,
  dropThumb,
  loadThumb,
  loadVideoThumb,
  setThumbLimit,
  thumbStats,
} from "@/lib/thumbs";
import { FileKind, errMsg, fileKind, fmtBytes, fmtDate, guessMime } from "@/lib/format";
import { DEFAULT_SETTINGS, loadSettings, saveSettings, type Settings } from "@/lib/settings";
import { ensureServiceWorker, installStreamBridge } from "@/lib/stream";
import { hasNativeShare, shareBlobNative } from "@/lib/native";
import { reconnectClient } from "@/lib/tg";
import Gallery, { type GalleryEntry } from "./Gallery";
import SettingsView from "./Settings";
import {
  IconCheck,
  IconDown,
  IconFile,
  IconFolder,
  IconFolderPlus,
  IconGallery,
  IconGrid,
  IconHome,
  IconImage,
  IconInfo,
  IconList,
  IconMusic,
  IconPause,
  IconPlay,
  IconPlus,
  IconSettings,
  IconTrash,
  IconVideo,
} from "./icons";

type View = "home" | "files" | "gallery" | "settings";
type TransferKind = "up" | "down" | "share";
type TransferState = "run" | "paused" | "done" | "error" | "dup";
type Transfer = {
  id: string;
  name: string;
  kind: TransferKind;
  size: number;
  progress: number;
  state: TransferState;
  error?: string;
  started: number;
  speed: number;
};
type CtlEntry = {
  paused: boolean;
  waiters: (() => void)[];
  started: number;
  pausedAt: number;
  pausedTotal: number;
  size: number;
};
type GalleryState = {
  entries: GalleryEntry[];
  index: number;
};
type NavSnapshot = {
  view: View;
  folder: string | null;
  filter: FileFilter;
  detailId: string | null;
  gallery: GalleryState | null;
};
type FileFilter = "all" | "archive" | "trash";
type DriveDialog = {
  kind: "drive" | "folder";
  value: string;
  pass?: string;
  pass2?: string;
};

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("Waktu koneksi habis. Periksa jaringan lalu coba lagi.")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

function activeLabel(kind: TransferKind): string {
  if (kind === "up") return "Mengunggah";
  if (kind === "share") return "Menyiapkan berbagi";
  return "Mengunduh";
}

function KindIcon({ kind }: { kind: FileKind }) {
  if (kind === "image") return <IconImage />;
  if (kind === "video") return <IconVideo />;
  if (kind === "audio") return <IconMusic />;
  return <IconFile />;
}

function Thumb({
  drive,
  item,
  thumbKey,
  big,
}: {
  drive: Drive;
  item: FileItem;
  thumbKey: string;
  big?: boolean;
}) {
  const kind = fileKind(item.name, item.mime);
  const canImage = kind === "image" && item.size <= 20 * 1024 * 1024 && !(item.parts && item.parts.length > 1);
  const canVideo = kind === "video";
  const canLoad = canImage || canVideo;
  const [url, setUrl] = useState<string | null>(() => {
    if (kind === "image") return cachedThumb(thumbKey) ?? null;
    if (kind === "video") return cachedVideoThumb(thumbKey) ?? null;
    return null;
  });
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!canLoad || url || failed) return;
    const el = ref.current;
    if (!el) return;
    let dead = false;
    const load = () => {
      const request =
        kind === "image"
          ? loadThumb(drive, item, thumbKey)
          : loadVideoThumb(drive, item, thumbKey);
      request
        .then((u) => {
          if (dead) return;
          if (u) setUrl(u);
          else setFailed(true);
        })
        .catch(() => {
          if (!dead) setFailed(true);
        });
    };
    if (typeof IntersectionObserver === "undefined") {
      load();
      return () => {
        dead = true;
      };
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          load();
        }
      },
      { rootMargin: "240px" }
    );
    io.observe(el);
    return () => {
      dead = true;
      io.disconnect();
    };
  }, [canLoad, url, failed, drive, item, thumbKey, kind]);

  return (
    <div ref={ref} className={`thumb${big ? " big" : ""}`}>
      {url ? (
        <>
          <img src={url} alt="" loading="lazy" />
          {kind === "video" && (
            <span className="thumb-play" aria-hidden="true">
              <IconPlay />
            </span>
          )}
        </>
      ) : (
        <span className={`ficon ${kind}`}>
          <KindIcon kind={kind} />
        </span>
      )}
    </div>
  );
}

export default function Dashboard({ meName, onLogout }: { meName: string; onLogout: () => void }) {
  const [drives, setDrives] = useState<Drive[]>([]);
  const [idx, setIdx] = useState(0);
  const [files, setFiles] = useState<FileItem[]>([]);
  const [folder, setFolder] = useState<string | null>(null);
  const [view, setView] = useState<View>("home");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [dlg, setDlg] = useState<DriveDialog | null>(null);
  const [dlgBusy, setDlgBusy] = useState(false);
  const [dlgErr, setDlgErr] = useState("");
  const [recovery, setRecovery] = useState<{ name: string; code: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [unlockPass, setUnlockPass] = useState("");
  const [unlockErr, setUnlockErr] = useState("");
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [unlockTick, setUnlockTick] = useState(0);
  const [filter, setFilter] = useState<FileFilter>("all");
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [detail, setDetail] = useState<FileItem | null>(null);
  const [gallery, setGallery] = useState<GalleryState | null>(null);
  const [online, setOnline] = useState(true);
  const [netTick, setNetTick] = useState(0);

  const [settings, setSettings] = useState<Settings>(() => ({ ...DEFAULT_SETTINGS }));
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [thumbInfo, setThumbInfo] = useState({ count: 0, bytes: 0 });
  const [thumbEpoch, setThumbEpoch] = useState(0);
  const [storageInfo, setStorageInfo] = useState<{ usage: number; quota: number } | null>(null);
  const [notifyPermission, setNotifyPermission] = useState<NotificationPermission | "unsupported">("default");

  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const versionTarget = useRef<FileItem | null>(null);
  const controls = useRef<Map<string, CtlEntry>>(new Map());
  const sharePreparedRef = useRef<{ key: string; blob: Blob } | null>(null);
  const navStack = useRef<NavSnapshot[]>([]);
  const settingsBackRef = useRef<(() => boolean) | null>(null);
  const backRef = useRef<() => boolean>(() => false);

  const drive: Drive | undefined = drives[idx];
  const driveId = drive?.manifest.driveId;

  useEffect(() => {
    setSelected(new Set());
  }, [folder, filter, driveId]);

  useEffect(() => {
    if (view !== "files") {
      setSelectMode(false);
      setSelected(new Set());
    }
  }, [view]);

  useEffect(() => {
    setSettings(loadSettings());
  }, []);

  useEffect(() => {
    setDlgErr("");
  }, [dlg?.kind, !!dlg]);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("pure-black", settings.pureBlack);
    root.classList.toggle("no-glass", !settings.glass);
    root.classList.toggle("reduce-motion", settings.reduceMotion);
    setThumbLimit(settings.cacheLimitMB * 1024 * 1024);
  }, [settings]);

  useEffect(() => {
    if (typeof Notification === "undefined") setNotifyPermission("unsupported");
    else setNotifyPermission(Notification.permission);
  }, []);

  useEffect(() => {
    if (view !== "settings") return;
    const refresh = () => setThumbInfo(thumbStats());
    refresh();
    const t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  }, [view, thumbEpoch]);

  useEffect(() => {
    if (view !== "settings") return;
    let dead = false;
    try {
      const s: any = navigator.storage;
      if (s && typeof s.estimate === "function") {
        s.estimate()
          .then((e: any) => {
            if (!dead) setStorageInfo({ usage: Number(e.usage) || 0, quota: Number(e.quota) || 0 });
          })
          .catch(() => {});
      }
    } catch {}
    return () => {
      dead = true;
    };
  }, [view]);

  useEffect(() => {
    installStreamBridge();
    ensureServiceWorker();
    if (typeof navigator !== "undefined") setOnline(navigator.onLine !== false);
    const onOnline = () => {
      setOnline(true);
      reconnectClient().then(() => setNetTick((x) => x + 1));
    };
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      const cs = controls.current;
      cs.forEach((e) => {
        e.paused = false;
        e.waiters.splice(0).forEach((r) => r());
      });
      cs.clear();
      sharePreparedRef.current = null;
    };
  }, []);

  function navSnapshot(): NavSnapshot {
    return { view, folder, filter, detailId: detail?.id ?? null, gallery };
  }

  function pushNav() {
    navStack.current.push(navSnapshot());
    if (navStack.current.length > 60) navStack.current.shift();
  }

  function restoreNav(s: NavSnapshot) {
    sharePreparedRef.current = null;
    setError("");
    setView(s.view);
    setFolder(s.folder);
    setFilter(s.filter);
    setDetail(s.detailId ? files.find((f) => f.id === s.detailId) ?? null : null);
    setGallery(s.gallery);
  }

  function go(v: View) {
    const nextFolder = v === "home" ? null : folder;
    const nextFilter = v === "files" ? "all" : filter;
    if (v !== view || nextFolder !== folder || nextFilter !== filter || detail) pushNav();
    setError("");
    if (v === "home") setFolder(null);
    if (v === "files") setFilter("all");
    setDetail(null);
    setView(v);
  }

  function openFolder(id: string | null) {
    if (id === folder) return;
    pushNav();
    setError("");
    setDetail(null);
    setFolder(id);
  }

  async function submitUnlock(e: FormEvent) {
    e.preventDefault();
    if (!drive) return;
    setUnlockErr("");
    setUnlockBusy(true);
    try {
      const d = await unlockDrive(drive, unlockPass);
      setDrives((x) => x.map((it, i) => (i === idx ? d : it)));
      setUnlockPass("");
      setUnlockTick((x) => x + 1);
    } catch (x) {
      setUnlockErr(errMsg(x));
    } finally {
      setUnlockBusy(false);
    }
  }

  function lockDrive() {
    if (!drive || !drive.manifest.encrypted) return;
    clearCachedDriveKey(drive.manifest.driveId);
    setDrives((x) =>
      x.map((d, i) =>
        i === idx
          ? { ...d, manifest: { ...d.manifest, name: "Drive terenkripsi", folders: [], locked: true } }
          : d
      )
    );
    setFiles([]);
    setDetail(null);
    gallery && setGallery(null);
    navStack.current = [];
    setUnlockPass("");
    setUnlockErr("");
    setError("");
  }

  async function makeNewRecovery() {
    if (!drive) return;
    if (!confirm("Buat kode pemulihan baru? Kode pemulihan lama tidak berlaku lagi.")) return;
    try {
      const res = await regenerateRecovery(drive);
      setDrives((x) => x.map((d, i) => (i === idx ? res.drive : d)));
      setCopied(false);
      setRecovery({ name: res.drive.manifest.name, code: res.recoveryCode });
    } catch (e) {
      setError(errMsg(e));
    }
  }

  async function copyRecovery() {
    if (!recovery) return;
    try {
      await navigator.clipboard.writeText(recovery.code);
      setCopied(true);
    } catch {
      setError("Tidak bisa menyalin otomatis. Salin kode secara manual.");
    }
  }

  function changeSettings(patch: Partial<Settings>) {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveSettings(next);
      settingsRef.current = next;
      return next;
    });
  }

  useEffect(() => {
    let dead = false;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setBusy(false);
      return;
    }
    setBusy(true);
    withTimeout(listDrives(), 15000)
      .then((d) => {
        if (dead) return;
        setDrives(d);
        setIdx((i) => (i < d.length ? i : 0));
      })
      .catch((e) => {
        if (!dead) setError(errMsg(e));
      })
      .finally(() => {
        if (!dead) setBusy(false);
      });
    return () => {
      dead = true;
    };
  }, [netTick]);

  useEffect(() => {
    setFilter("all");
    setDetail(null);
    if (!drive) {
      setFiles([]);
      return;
    }
    if (drive.manifest.locked) {
      setFiles([]);
      setBusy(false);
      return;
    }
    let dead = false;
    setFolder(null);
    setBusy(true);
    listFiles(drive)
      .then((f) => !dead && setFiles(f))
      .catch((e) => !dead && setError(errMsg(e)))
      .finally(() => !dead && setBusy(false));
    return () => {
      dead = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driveId, unlockTick]);

  const locked = !!drive && !!drive.manifest.locked;
  const folders = drive?.manifest.folders ?? [];
  const subfolders = folders.filter((f) => f.parent === folder);
  const here = files.filter((f) => {
    if (f.folder !== folder) return false;
    if (filter === "trash") return !!f.trashed;
    if (filter === "archive") return !f.trashed && !!f.archived;
    return !f.trashed && !f.archived;
  });
  const hereSize = here.reduce((a, f) => a + f.size, 0);
  const selectedItems = here.filter((f) => selected.has(f.id));
  const allSelected = here.length > 0 && selectedItems.length === here.length;
  const liveFiles = useMemo(() => files.filter((f) => !f.trashed), [files]);
  const totalSize = useMemo(() => liveFiles.reduce((a, f) => a + f.size, 0), [liveFiles]);
  const recentFiles = useMemo(
    () => [...files].filter((f) => !f.trashed && !f.archived).sort((a, b) => b.at - a.at),
    [files]
  );
  const mediaFiles = useMemo(
    () =>
      [...files]
        .filter((f) => !f.trashed && !f.archived && fileKind(f.name, f.mime) !== "other")
        .sort((a, b) => b.at - a.at),
    [files]
  );

  const crumbs = useMemo(() => {
    const out: { id: string | null; name: string }[] = [{ id: null, name: "Beranda" }];
    const chain: { id: string; name: string }[] = [];
    let cur = folder;
    while (cur) {
      const f = folders.find((x) => x.id === cur);
      if (!f) break;
      chain.unshift({ id: f.id, name: f.name });
      cur = f.parent;
    }
    return out.concat(chain);
  }, [folder, folders]);

  function addT(t: Transfer) {
    setTransfers((x) => [t, ...x]);
  }
  function patchT(id: string, p: Partial<Transfer>) {
    setTransfers((x) => x.map((t) => (t.id === id ? { ...t, ...p } : t)));
  }
  function newCtl(id: string, size: number) {
    controls.current.set(id, {
      paused: false,
      waiters: [],
      started: Date.now(),
      pausedAt: 0,
      pausedTotal: 0,
      size,
    });
  }
  function waitFor(id: string) {
    return async () => {
      const e = controls.current.get(id);
      if (!e || !e.paused) return;
      await new Promise<void>((resolve) => e.waiters.push(resolve));
    };
  }
  function progressFor(id: string, size: number) {
    return (p: number) => {
      const e = controls.current.get(id);
      if (!e) {
        patchT(id, { progress: p });
        return;
      }
      const now = Date.now();
      const activeMs = Math.max(50, now - e.started - e.pausedTotal - (e.paused ? now - e.pausedAt : 0));
      patchT(id, { progress: p, speed: (size * p) / (activeMs / 1000) });
    };
  }
  function pauseTransfer(id: string) {
    const e = controls.current.get(id);
    if (!e || e.paused) return;
    e.paused = true;
    e.pausedAt = Date.now();
    patchT(id, { state: "paused" });
  }
  function resumeTransfer(id: string) {
    const e = controls.current.get(id);
    if (!e || !e.paused) return;
    e.pausedTotal += Date.now() - e.pausedAt;
    e.paused = false;
    const waiters = e.waiters.splice(0);
    patchT(id, { state: "run" });
    waiters.forEach((r) => r());
  }

  function notify(kind: "backup" | "failure", title: string, body: string) {
    const s = settingsRef.current;
    if (kind === "backup" && !s.notifyBackup) return;
    if (kind === "failure" && !s.notifyFailure) return;
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    try {
      new Notification(title, { body });
    } catch {}
  }

  function wifiBlocked(): boolean {
    if (!settingsRef.current.wifiOnly) return false;
    const c: any = typeof navigator !== "undefined" ? (navigator as any).connection : null;
    return !!c && c.type === "cellular";
  }

  async function ensureFolders(d: Drive, paths: string[]): Promise<Map<string, string>> {
    let manifest = d.manifest;
    const map = new Map<string, string>();
    const sorted = [...new Set(paths.filter(Boolean))].sort(
      (a, b) => a.split("/").length - b.split("/").length
    );
    let changed = false;
    for (const p of sorted) {
      const parts = p.split("/").filter(Boolean);
      let parent: string | null = null;
      let acc = "";
      for (const seg of parts) {
        acc = acc ? `${acc}/${seg}` : seg;
        let id = map.get(acc);
        if (!id) {
          const existing = manifest.folders.find((f) => f.parent === parent && f.name === seg);
          if (existing) {
            id = existing.id;
          } else {
            id = crypto.randomUUID();
            manifest = {
              ...manifest,
              folders: [...manifest.folders, { id, name: seg.slice(0, 60), parent }],
            };
            changed = true;
          }
          map.set(acc, id);
        }
        parent = id;
      }
    }
    if (changed) {
      await saveManifest(d, manifest);
      setDrives((x) =>
        x.map((item) => (item.manifest.driveId === manifest.driveId ? { ...item, manifest } : item))
      );
    }
    return map;
  }

  async function uploadOne(d: Drive, f: File, id: string, targetFolder: string | null) {
    const started = Date.now();
    addT({ id, name: f.name, kind: "up", size: f.size, progress: 0, state: "run", started, speed: 0 });
    newCtl(id, f.size);
    try {
      const item = await uploadFile(d, f, targetFolder, {
        waitIfPaused: waitFor(id),
        onProgress: progressFor(id, f.size),
        retry: settingsRef.current.retry,
      });
      setFiles((x) => [item, ...x]);
      patchT(id, { state: "done", progress: 1 });
      notify("backup", "Unggahan selesai", `${f.name} sudah tersimpan di Telegram.`);
    } catch (e) {
      const msg = errMsg(e);
      patchT(id, { state: "error", error: msg });
      notify("failure", "Unggahan gagal", `${f.name}: ${msg}`);
    } finally {
      controls.current.delete(id);
    }
  }

  async function onPick(list: FileList | null, opts: { preserve?: boolean; versionOf?: FileItem } = {}) {
    if (!list || !list.length) return;
    const arr = Array.from(list);
    if (fileInput.current) fileInput.current.value = "";
    if (folderInput.current) folderInput.current.value = "";
    if (!drive) {
      setError("Belum ada drive. Buat drive dulu sebelum mengunggah.");
      return;
    }
    if (wifiBlocked()) {
      setError("Transfer hanya lewat Wi-Fi diaktifkan di Pengaturan.");
      return;
    }
    const d = drive;
    if (opts.versionOf) {
      const prev = opts.versionOf;
      const f = arr[0];
      if (!f) return;
      const id = crypto.randomUUID();
      addT({ id, name: f.name, kind: "up", size: f.size, progress: 0, state: "run", started: Date.now(), speed: 0 });
      newCtl(id, f.size);
      try {
        const item = await uploadFile(
          d,
          f,
          prev.folder,
          {
            waitIfPaused: waitFor(id),
            onProgress: progressFor(id, f.size),
            retry: settingsRef.current.retry,
          },
          { versionOf: prev }
        );
        setFiles((x) => x.map((it) => (it.id === item.id ? item : it)));
        patchT(id, { state: "done", progress: 1 });
        notify("backup", "Versi baru tersimpan", `${item.name} versi ${item.version} sudah tersimpan di Telegram.`);
      } catch (e) {
        const msg = errMsg(e);
        patchT(id, { state: "error", error: msg });
        notify("failure", "Unggahan gagal", `${f.name}: ${msg}`);
      } finally {
        controls.current.delete(id);
      }
      return;
    }
    const s = settingsRef.current;
    let folderFor: (f: File) => string | null = () => folder;
    if (opts.preserve && s.keepFolderStructure) {
      const dirs = arr.map((f) => {
        const parts = ((f as any).webkitRelativePath || f.name).split("/");
        parts.pop();
        return parts.slice(1).join("/");
      });
      let map: Map<string, string>;
      try {
        map = await ensureFolders(d, dirs);
      } catch (e) {
        setError(errMsg(e));
        return;
      }
      folderFor = (f) => {
        const parts = ((f as any).webkitRelativePath || f.name).split("/");
        parts.pop();
        const p = parts.slice(1).join("/");
        return p ? map.get(p) ?? folder : folder;
      };
    }

    const seen = new Set(files.map((f) => `${f.name.toLowerCase()}\u0000${f.size}`));
    const tasks: { id: string; f: File; targetFolder: string | null }[] = [];
    for (const f of arr) {
      const id = crypto.randomUUID();
      const key = `${f.name.toLowerCase()}\u0000${f.size}`;
      if (seen.has(key)) {
        addT({
          id,
          name: f.name,
          kind: "up",
          size: f.size,
          progress: 1,
          state: "dup",
          error: "Duplikat — file dengan nama dan ukuran sama sudah ada.",
          started: Date.now(),
          speed: 0,
        });
        continue;
      }
      seen.add(key);
      if (s.maxFileMB > 0 && f.size > s.maxFileMB * 1024 * 1024) {
        addT({
          id,
          name: f.name,
          kind: "up",
          size: f.size,
          progress: 0,
          state: "error",
          error: `Dilewati — lebih besar dari batas ${s.maxFileMB} MB.`,
          started: Date.now(),
          speed: 0,
        });
        continue;
      }
      tasks.push({ id, f, targetFolder: folderFor(f) });
    }

    let cursor = 0;
    const parallel = Math.max(1, Math.min(4, s.parallel || 1));
    const worker = async () => {
      while (cursor < tasks.length) {
        const task = tasks[cursor++];
        await uploadOne(d, task.f, task.id, task.targetFolder);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(parallel, tasks.length) }, () => worker())
    );
  }

  function entryOf(f: FileItem): GalleryEntry | null {
    if (!drive) return null;
    return { item: f, drive, driveId: drive.manifest.driveId };
  }

  function openGallery(f: FileItem, pool?: FileItem[]) {
    if (!drive) return;
    const kind = fileKind(f.name, f.mime);
    const base = pool ?? here;
    let list: FileItem[];
    if (kind === "other") {
      list = [f];
    } else {
      list = base.filter((x) => fileKind(x.name, x.mime) !== "other");
      if (!list.some((x) => x.id === f.id)) list = [f, ...list];
    }
    const index = Math.max(
      0,
      list.findIndex((x) => x.id === f.id)
    );
    sharePreparedRef.current = null;
    pushNav();
    setError("");
    setGallery({
      entries: list.map((x) => ({ item: x, drive, driveId: drive.manifest.driveId })),
      index,
    });
  }

  function closeGallery() {
    sharePreparedRef.current = null;
    if (navStack.current.length) {
      restoreNav(navStack.current.pop()!);
    } else {
      setGallery(null);
    }
  }

  function onGalleryIndex(i: number) {
    sharePreparedRef.current = null;
    setGallery((g) => (g ? { ...g, index: i } : g));
  }

  function removeGalleryEntry(driveIdToRemove: string, id: string) {
    sharePreparedRef.current = null;
    setGallery((prev) => {
      if (!prev) return prev;
      const entries = prev.entries.filter((e) => !(e.item.id === id && e.driveId === driveIdToRemove));
      if (!entries.length) return null;
      return { ...prev, entries, index: Math.min(prev.index, entries.length - 1) };
    });
  }

  async function runFetchKind(kind: TransferKind, entry: GalleryEntry): Promise<Blob> {
    const { item, drive: d } = entry;
    if (!d) throw new Error("File tidak tersedia.");
    const id = crypto.randomUUID();
    const started = Date.now();
    addT({ id, name: item.name, kind, size: item.size, progress: 0, state: "run", started, speed: 0 });
    newCtl(id, item.size);
    let blob: Blob;
    try {
      blob = await fetchFileBlob(d, item, {
        waitIfPaused: waitFor(id),
        onProgress: progressFor(id, item.size),
        retry: settingsRef.current.retry,
      });
      patchT(id, { state: "done", progress: 1 });
    } catch (e) {
      const msg = errMsg(e);
      patchT(id, { state: "error", error: msg });
      if (kind !== "share") notify("failure", kind === "down" ? "Unduhan gagal" : "Transfer gagal", `${item.name}: ${msg}`);
      throw e;
    } finally {
      controls.current.delete(id);
    }
    return blob;
  }

  async function downloadEntry(entry: GalleryEntry) {
    const { item } = entry;
    try {
      if (wifiBlocked()) throw new Error("Transfer hanya lewat Wi-Fi diaktifkan di Pengaturan.");
      const blob = await runFetchKind("down", entry);
      saveBlob(blob, item.name);
    } catch (e) {
      setError(errMsg(e));
    }
  }

  function downloadItem(f: FileItem) {
    const e = entryOf(f);
    if (e) void downloadEntry(e);
  }

  async function shareEntry(entry: GalleryEntry) {
    const { item } = entry;
    const key = `${entry.driveId}:${item.id}`;
    const nav: any = typeof navigator !== "undefined" ? navigator : null;
    setError("");
    if (wifiBlocked()) {
      setError("Transfer hanya lewat Wi-Fi diaktifkan di Pengaturan.");
      return;
    }
    const mime = guessMime(item.name, item.mime);

    if (hasNativeShare()) {
      try {
        if (!online) throw new Error("Tidak ada koneksi internet.");
        const blob = await runFetchKind("share", entry);
        const ok = await shareBlobNative(blob, item.name, mime);
        if (!ok) throw new Error("Menu berbagi Android tidak dapat dibuka.");
      } catch (e: any) {
        if (e?.name === "AbortError") return;
        setError(errMsg(e));
      }
      return;
    }

    if (!nav || typeof nav.share !== "function") {
      setError("Browser ini belum mendukung berbagi file langsung. File akan diunduh supaya bisa dibagikan manual.");
      await downloadEntry(entry);
      return;
    }

    async function doShare(blob: Blob) {
      const file = new File([blob], item.name, { type: mime });
      if (typeof nav.canShare === "function") {
        let ok = false;
        try {
          ok = nav.canShare({ files: [file] });
        } catch {
          ok = false;
        }
        if (!ok) {
          saveBlob(blob, item.name);
          setError("Browser ini tidak mendukung berbagi file, jadi file diunduh untuk dibagikan manual.");
          return;
        }
      }
      try {
        await nav.share({ files: [file], title: item.name });
        sharePreparedRef.current = null;
      } catch (e: any) {
        if (e?.name === "AbortError") return;
        if (e?.name === "NotAllowedError") {
          sharePreparedRef.current = { key, blob };
          setError("File siap dibagikan. Tekan tombol Bagikan sekali lagi untuk membuka menu berbagi.");
          return;
        }
        throw e;
      }
    }

    const prepared = sharePreparedRef.current;
    if (prepared && prepared.key === key) {
      try {
        await doShare(prepared.blob);
      } catch (e) {
        setError(errMsg(e));
      }
      return;
    }

    try {
      if (!online) throw new Error("Tidak ada koneksi internet.");
      const blob = await runFetchKind("share", entry);
      const act = nav.userActivation;
      if (act && typeof act.isActive === "boolean" && !act.isActive) {
        sharePreparedRef.current = { key, blob };
        setError("File siap dibagikan. Tekan tombol Bagikan sekali lagi untuk membuka menu berbagi.");
        return;
      }
      await doShare(blob);
    } catch (e: any) {
      if (e?.name === "AbortError") return;
      setError(errMsg(e));
    }
  }

  async function deleteEntry(entry: GalleryEntry) {
    const { item, driveId: dId, drive: d } = entry;
    if (!d) return;
    if (!confirm(`Hapus permanen "${item.name}"? Semua versi file di Telegram akan ikut terhapus.`)) return;
    try {
      await deleteFile(d, item);
      dropThumb(`${dId}:${item.id}`);
      setFiles((x) => x.filter((f) => f.id !== item.id));
      setDetail((cur) => (cur && cur.id === item.id ? null : cur));
      removeGalleryEntry(dId, item.id);
    } catch (e) {
      setError(errMsg(e));
    }
  }

  function deleteItem(f: FileItem) {
    const e = entryOf(f);
    if (e) void deleteEntry(e);
  }

  async function applyState(f: FileItem, patch: { trashed?: number | null; archived?: boolean }) {
    if (!drive) return;
    setError("");
    try {
      const updated = await setFileState(drive, f, patch);
      setFiles((x) =>
        x.map((it) =>
          it.id === updated.id
            ? {
                ...it,
                ...updated,
                versions: updated.versions ?? it.versions,
              }
            : it
        )
      );
      setDetail((cur) => (cur && cur.id === updated.id ? { ...cur, ...updated } : cur));
    } catch (e) {
      setError(errMsg(e));
    }
  }

  function trashItem(f: FileItem) {
    void applyState(f, { trashed: Date.now() });
  }

  async function restoreItem(f: FileItem) {
    await applyState(f, { trashed: null });
  }

  async function toggleArchive(f: FileItem) {
    await applyState(f, { archived: !f.archived });
  }

  async function deletePermanently(f: FileItem) {
    const e = entryOf(f);
    if (e) await deleteEntry(e);
  }

  function enterSelect() {
    setSelected(new Set());
    setSelectMode(true);
  }

  function leaveSelect() {
    setSelectMode(false);
    setSelected(new Set());
  }

  function toggleSelect(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAll() {
    setSelected(allSelected ? new Set() : new Set(here.map((f) => f.id)));
  }

  async function bulkDownloadSelected() {
    if (!drive) return;
    const items = selectedItems;
    if (!items.length) return;
    if (wifiBlocked()) {
      setError("Transfer hanya lewat Wi-Fi diaktifkan di Pengaturan.");
      return;
    }
    setError("");
    const dId = drive.manifest.driveId;
    for (const f of items) {
      await downloadEntry({ item: f, drive, driveId: dId });
    }
    leaveSelect();
  }

  async function bulkPatchSelected(patch: { trashed?: number | null; archived?: boolean }) {
    if (!drive) return;
    const items = selectedItems;
    if (!items.length) return;
    setError("");
    for (const f of items) {
      try {
        const updated = await setFileState(drive, f, patch);
        setFiles((x) =>
          x.map((it) =>
            it.id === updated.id
              ? { ...it, ...updated, versions: updated.versions ?? it.versions }
              : it
          )
        );
      } catch (e) {
        setError(errMsg(e));
        break;
      }
    }
    setSelected(new Set());
  }

  async function bulkDeleteSelected() {
    if (!drive) return;
    const items = selectedItems;
    if (!items.length) return;
    if (
      !confirm(
        `Hapus permanen ${items.length} file terpilih? Semua versi file di Telegram akan ikut terhapus.`
      )
    ) {
      return;
    }
    setError("");
    const dId = drive.manifest.driveId;
    for (const f of items) {
      try {
        await deleteFile(drive, f);
        dropThumb(`${dId}:${f.id}`);
        removeGalleryEntry(dId, f.id);
        setFiles((x) => x.filter((it) => it.id !== f.id));
        setDetail((cur) => (cur && cur.id === f.id ? null : cur));
      } catch (e) {
        setError(errMsg(e));
        break;
      }
    }
    setSelected(new Set());
  }

  function openVersionPicker(f: FileItem) {
    if (!drive || locked) return;
    setDetail(null);
    versionTarget.current = f;
    fileInput.current?.click();
  }

  async function downloadVersion(f: FileItem, ver: FileVersion) {
    if (!drive) return;
    const item: FileItem = {
      ...f,
      size: ver.size,
      at: ver.at,
      parts: ver.parts,
      version: ver.v,
    };
    await downloadEntry({ item, drive, driveId: drive.manifest.driveId });
  }

  async function submitDialog(e: FormEvent) {
    e.preventDefault();
    if (!dlg) return;
    const name = dlg.value.trim();
    if (!name) return;
    setDlgBusy(true);
    setDlgErr("");
    setError("");
    try {
      if (dlg.kind === "drive") {
        const pass = dlg.pass ?? "";
        if (pass.length < 8) throw new Error("Kata sandi enkripsi minimal 8 karakter.");
        if (pass !== (dlg.pass2 ?? "")) throw new Error("Ulangi kata sandi enkripsi tidak sama.");
        const res = await createDrive(name, pass);
        setDrives((x) => [...x, res.drive]);
        setIdx(drives.length);
        setFilter("all");
        setFolder(null);
        setCopied(false);
        setRecovery({ name: res.drive.manifest.name, code: res.recoveryCode });
      } else if (drive) {
        const m = {
          ...drive.manifest,
          folders: [...drive.manifest.folders, { id: crypto.randomUUID(), name: name.slice(0, 60), parent: folder }],
        };
        await saveManifest(drive, m);
        setDrives((x) => x.map((d, i) => (i === idx ? { ...d, manifest: m } : d)));
      }
      setDlg(null);
    } catch (x) {
      setDlgErr(errMsg(x));
    } finally {
      setDlgBusy(false);
    }
  }

  async function removeCurrentFolder() {
    if (!drive || !folder) return;
    const hasChildren = files.some((f) => f.folder === folder) || folders.some((f) => f.parent === folder);
    if (hasChildren) {
      setError("Folder harus kosong sebelum dihapus.");
      return;
    }
    const cur = folders.find((f) => f.id === folder);
    try {
      const m = { ...drive.manifest, folders: folders.filter((f) => f.id !== folder) };
      await saveManifest(drive, m);
      setDrives((x) => x.map((d, i) => (i === idx ? { ...d, manifest: m } : d)));
      setFolder(cur?.parent ?? null);
    } catch (e) {
      setError(errMsg(e));
    }
  }

  async function rebuildIndex() {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setError("Tidak ada koneksi internet.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const d = await withTimeout(listDrives(), 15000);
      setDrives(d);
      let nextIdx = d.findIndex((x) => x.manifest.driveId === driveId);
      if (nextIdx < 0) nextIdx = 0;
      setIdx(nextIdx);
      const cur = d[nextIdx];
      if (cur) {
        setFiles(await listFiles(cur));
        setFolder(null);
      } else {
        setFiles([]);
      }
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  function clearThumbCache() {
    clearThumbs();
    setThumbInfo(thumbStats());
    setThumbEpoch((x) => x + 1);
  }

  function clearCacheAll() {
    clearThumbs();
    try {
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith("ns.pos:")) keys.push(k);
      }
      keys.forEach((k) => localStorage.removeItem(k));
    } catch {}
    setThumbInfo(thumbStats());
    setThumbEpoch((x) => x + 1);
  }

  async function requestNotifications() {
    if (typeof Notification === "undefined") return;
    try {
      const p = await Notification.requestPermission();
      setNotifyPermission(p);
    } catch {}
  }

  function logoutAndClear() {
    clearThumbs();
    onLogout();
  }

  function handleBack(): boolean {
    if (dlg) {
      if (!dlgBusy) setDlg(null);
      return true;
    }
    if (recovery) {
      setRecovery(null);
      return true;
    }
    if (view === "settings" && settingsBackRef.current?.()) return true;
    if (gallery) {
      closeGallery();
      return true;
    }
    if (detail) {
      setDetail(null);
      return true;
    }
    if (view === "files" && selectMode) {
      leaveSelect();
      return true;
    }
    if (navStack.current.length) {
      restoreNav(navStack.current.pop()!);
      return true;
    }
    return false;
  }

  backRef.current = handleBack;

  useEffect(() => {
    const w = window as any;
    w.__nsHandleBack = () => {
      try {
        return !!backRef.current();
      } catch {
        return false;
      }
    };
    return () => {
      if (w.__nsHandleBack) {
        try {
          delete w.__nsHandleBack;
        } catch {
          w.__nsHandleBack = undefined;
        }
      }
    };
  }, []);

  const active = transfers.find((t) => t.state === "run" || t.state === "paused");
  const thumbKeyOf = (f: FileItem) => `${drive?.manifest.driveId ?? ""}:${f.id}`;
  const fileColsStyle = { "--fcols": settings.fileCols } as CSSProperties;
  const galleryColsStyle = { "--gcols": settings.galleryCols } as CSSProperties;

  return (
    <div className="app">
      <nav className="nav glass" aria-label="Navigasi utama">
        <div className="brand">
          Neversaved<small>by Nevercry</small>
        </div>
        <button aria-current={view === "home" ? "page" : undefined} onClick={() => go("home")}>
          <IconHome />
          <span>Beranda</span>
        </button>
        <button aria-current={view === "files" ? "page" : undefined} onClick={() => go("files")}>
          <IconFolder />
          <span>File</span>
        </button>
        <button aria-current={view === "gallery" ? "page" : undefined} onClick={() => go("gallery")}>
          <IconGallery />
          <span>Galeri</span>
        </button>
        <button aria-current={view === "settings" ? "page" : undefined} onClick={() => go("settings")}>
          <IconSettings />
          <span>Pengaturan</span>
        </button>
      </nav>

      <main>
        {view !== "settings" && (
          <header className="top">
            <div>
              <h1>{view === "home" ? "Neversaved" : view === "files" ? "File" : "Galeri"}</h1>
              {drives.length > 0 && (
                <select
                  className="driveSel glass"
                  aria-label="Pilih drive"
                  value={idx}
                  onChange={(e) => {
                    if (e.target.value === "new") setDlg({ kind: "drive", value: "" });
                    else setIdx(Number(e.target.value));
                  }}
                >
                  {drives.map((d, i) => (
                    <option key={d.manifest.driveId} value={i}>
                      {d.manifest.name}
                    </option>
                  ))}
                  <option value="new">+ Drive baru</option>
                </select>
              )}
            </div>
            {(view === "home" || view === "files") && drive && !locked && (
              <div className="actions">
                <button
                  className="round glass"
                  aria-label="Folder baru"
                  onClick={() => setDlg({ kind: "folder", value: "" })}
                >
                  <IconFolderPlus />
                </button>
                <button
                  className="round glass"
                  aria-label="Unggah file"
                  onClick={() => fileInput.current?.click()}
                >
                  <IconPlus />
                </button>
              </div>
            )}
          </header>
        )}

        {!online && (
          <div className="banner info">Kamu sedang offline. Sambungkan internet untuk mengakses file di Telegram.</div>
        )}
        {error && (
          <div className="banner" role="alert" onClick={() => setError("")}>
            {error}
          </div>
        )}

        {view !== "settings" && locked && drive && (
          <form className="card glass unlock-card" onSubmit={submitUnlock}>
            <h2>Drive terkunci</h2>
            <p className="hint">
              Drive ini terenkripsi. Masukkan kata sandi enkripsi atau kode pemulihan (NS-...) untuk membuka
              metadata dan file di dalamnya.
            </p>
            <div className="field">
              <label htmlFor="unlockDrive">Kata sandi enkripsi / kode pemulihan</label>
              <input
                id="unlockDrive"
                type="password"
                autoComplete="off"
                value={unlockPass}
                onChange={(e) => setUnlockPass(e.target.value)}
                autoFocus
              />
            </div>
            {unlockErr && <p className="err">{unlockErr}</p>}
            <button className="btn" type="submit" disabled={unlockBusy || !unlockPass.trim()}>
              {unlockBusy ? "Membuka..." : "Buka kunci"}
            </button>
            <p className="hint">
              Di aplikasi Android, sesi login dan kunci drive disimpan terenkripsi di perangkat (Android
              Keystore), jadi membuka ulang APK tidak perlu memasukkan sandi lagi. Drive ini dikunci karena
              kamu menekan Kunci, keluar akun, atau kunci perangkat tidak tersedia.
            </p>
          </form>
        )}

        {view === "home" && !locked && (
          <>
            {!drive && !busy && (
              <div className="empty glass">
                {!online ? (
                  <>
                    <b>Sedang offline</b>
                    Daftar drive membutuhkan koneksi internet.
                  </>
                ) : (
                  <>
                    <b>Belum ada drive</b>
                    Drive dibuat sebagai channel Telegram privat di akunmu.
                    <button className="btn" onClick={() => setDlg({ kind: "drive", value: "Personal Drive" })}>
                      Buat drive pertama
                    </button>
                  </>
                )}
              </div>
            )}
            {busy && !drive && <p className="summary">Memuat...</p>}

            {drive && (
              <>
                <section className="home-hero glass">
                  <small>Drive aktif</small>
                  <h2>{drive.manifest.name}</h2>
                  <p>
                    {liveFiles.length} file · {fmtBytes(totalSize)} · {folders.length} folder
                  </p>
                </section>

                <section className="quick-grid" aria-label="Pintasan">
                  <button className="quick glass" onClick={() => go("files")}>
                    <span className="set-ico">
                      <IconFolder />
                    </span>
                    <b>Semua file</b>
                    <small>{liveFiles.length} file di drive</small>
                  </button>
                  <button className="quick glass" onClick={() => go("gallery")}>
                    <span className="set-ico">
                      <IconGallery />
                    </span>
                    <b>Galeri media</b>
                    <small>{mediaFiles.length} foto, video, audio</small>
                  </button>
                </section>

                {settings.recentFiles && (
                  <section className="home-section" aria-label="File terbaru">
                    <div className="section-head">
                      <h2>File terbaru</h2>
                      {recentFiles.length > 0 && (
                        <button type="button" onClick={() => go("files")}>
                          Lihat semua
                        </button>
                      )}
                    </div>
                    {busy && <p className="summary">Memuat...</p>}
                    {!busy && recentFiles.length === 0 && (
                      <div className="empty glass">
                        <b>Belum ada file</b>
                        Tekan tombol plus di atas untuk mengunggah file pertama.
                      </div>
                    )}
                    {recentFiles.length > 0 && (
                      <div className="fgrid" style={fileColsStyle}>
                        {recentFiles.slice(0, 6).map((f) => (
                          <article key={f.id || f.msgId} className="fcard glass">
                            <button
                              type="button"
                              className="fcard-open"
                              onClick={() => openGallery(f, recentFiles)}
                              aria-label={`Buka ${f.name}`}
                            >
                              <Thumb key={`${thumbEpoch}:${thumbKeyOf(f)}`} drive={drive} item={f} thumbKey={thumbKeyOf(f)} big />
                              <div className="fcard-info">
                                <h3>{f.name}</h3>
                                <p>
                                  {fmtBytes(f.size)} · {fmtDate(f.at)}
                                </p>
                              </div>
                            </button>
                          </article>
                        ))}
                      </div>
                    )}
                  </section>
                )}
              </>
            )}
          </>
        )}

        {view === "files" && !locked && (
          <>
            {!drive && !busy && (
              <div className="empty glass">
                {!online ? (
                  <>
                    <b>Sedang offline</b>
                    Daftar file membutuhkan koneksi internet.
                  </>
                ) : (
                  <>
                    <b>Belum ada drive</b>
                    Buat drive dulu untuk mulai menyimpan file.
                    <button className="btn" onClick={() => setDlg({ kind: "drive", value: "Personal Drive" })}>
                      Buat drive pertama
                    </button>
                  </>
                )}
              </div>
            )}
            {busy && !drive && <p className="summary">Memuat...</p>}

            {drive && (
              <>
                <nav className="crumbs" aria-label="Lokasi folder">
                  {crumbs.map((c, i) => (
                    <span key={c.id ?? "root"}>
                      {i > 0 && " / "}
                      <button onClick={() => openFolder(c.id)}>{c.name}</button>
                    </span>
                  ))}
                  {folder && (
                    <button
                      className="mini"
                      style={{ marginLeft: 8, width: 34, height: 34 }}
                      aria-label="Hapus folder ini"
                      onClick={removeCurrentFolder}
                    >
                      <IconTrash />
                    </button>
                  )}
                </nav>

                <div className="file-filter glass" role="group" aria-label="Filter file">
                  <button type="button" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
                    Semua
                  </button>
                  <button type="button" aria-pressed={filter === "archive"} onClick={() => setFilter("archive")}>
                    Arsip
                  </button>
                  <button type="button" aria-pressed={filter === "trash"} onClick={() => setFilter("trash")}>
                    Sampah
                  </button>
                </div>

                <div className="listhead">
                  <p className="summary">
                    {here.length} file
                    {filter === "trash" ? " di sampah" : filter === "archive" ? " di arsip" : " di folder ini"} ·{" "}
                    {fmtBytes(hereSize)}
                  </p>
                  <div className="listhead-right">
                    {here.length > 0 && (
                      <button
                        type="button"
                        className={`sel-toggle glass${selectMode ? " on" : ""}`}
                        aria-pressed={selectMode}
                        onClick={() => (selectMode ? leaveSelect() : enterSelect())}
                      >
                        {selectMode ? "Selesai" : "Pilih"}
                      </button>
                    )}
                    <div className="viewtoggle glass" role="group" aria-label="Tampilan file">
                      <button
                        type="button"
                        aria-pressed={settings.fileGrid}
                        aria-label="Tampilan grid"
                        title="Grid"
                        onClick={() => changeSettings({ fileGrid: true })}
                      >
                        <IconGrid />
                      </button>
                      <button
                        type="button"
                        aria-pressed={!settings.fileGrid}
                        aria-label="Tampilan daftar"
                        title="Daftar"
                        onClick={() => changeSettings({ fileGrid: false })}
                      >
                        <IconList />
                      </button>
                    </div>
                  </div>
                </div>

                {selectMode && (
                  <div className="selpanel glass" aria-label="Aksi file terpilih">
                    <div className="selpanel-head">
                      <button type="button" className="sel-pill" onClick={toggleSelectAll}>
                        {allSelected ? "Batal pilih semua" : "Pilih semua"}
                      </button>
                      <span>{selectedItems.length} dipilih</span>
                    </div>
                    <div className="selpanel-actions">
                      <button
                        type="button"
                        className="sel-pill"
                        disabled={!selectedItems.length}
                        onClick={() => void bulkDownloadSelected()}
                      >
                        Unduh
                      </button>
                      {filter === "trash" ? (
                        <>
                          <button
                            type="button"
                            className="sel-pill"
                            disabled={!selectedItems.length}
                            onClick={() => void bulkPatchSelected({ trashed: null })}
                          >
                            Pulihkan
                          </button>
                          <button
                            type="button"
                            className="sel-pill danger"
                            disabled={!selectedItems.length}
                            onClick={() => void bulkDeleteSelected()}
                          >
                            Hapus permanen
                          </button>
                        </>
                      ) : (
                        <>
                          {filter === "archive" ? (
                            <button
                              type="button"
                              className="sel-pill"
                              disabled={!selectedItems.length}
                              onClick={() => void bulkPatchSelected({ archived: false })}
                            >
                              Keluarkan dari arsip
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="sel-pill"
                              disabled={!selectedItems.length}
                              onClick={() => void bulkPatchSelected({ archived: true })}
                            >
                              Arsipkan
                            </button>
                          )}
                          <button
                            type="button"
                            className="sel-pill danger"
                            disabled={!selectedItems.length}
                            onClick={() => void bulkPatchSelected({ trashed: Date.now() })}
                          >
                            Pindah ke sampah
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}

                {filter === "all" && subfolders.length > 0 && (
                  <section className="grid" aria-label="Folder">
                    {subfolders.map((f, i) => {
                      const inFiles = files.filter((x) => x.folder === f.id);
                      const size = inFiles.reduce((a, x) => a + x.size, 0);
                      const subs = folders.filter((x) => x.parent === f.id).length;
                      return (
                        <button key={f.id} className={`folder v${i % 4}`} onClick={() => openFolder(f.id)}>
                          <div className="head">
                            <i />
                            <i />
                            <i />
                            <div className="stamp">{drive.manifest.name}</div>
                          </div>
                          <div className="body">
                            <div className="tab" />
                            <div className="txt">
                              <h3>{f.name}</h3>
                              <p>{subs > 0 ? `${subs} subfolder` : "Folder"}</p>
                            </div>
                            <div className="meta">
                              <b>
                                {inFiles.length}
                                <small>file</small>
                              </b>
                              <span>{fmtBytes(size)}</span>
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </section>
                )}

                {here.length > 0 && settings.fileGrid && (
                  <section
                    className="fgrid"
                    style={{ marginTop: subfolders.length ? 14 : 0, ...fileColsStyle }}
                    aria-label="File"
                  >
                    {here.map((f) => {
                      const isSel = selected.has(f.id);
                      return (
                        <article
                          key={f.id || f.msgId}
                          className={`fcard glass${selectMode ? " selecting" : ""}${isSel ? " selected" : ""}`}
                        >
                          {selectMode && (
                            <span className={`fcheck${isSel ? " on" : ""}`} aria-hidden="true">
                              {isSel && <IconCheck />}
                            </span>
                          )}
                          <button
                            type="button"
                            className="fcard-open"
                            onClick={() => (selectMode ? toggleSelect(f.id) : openGallery(f))}
                            aria-label={selectMode ? `${isSel ? "Batalkan pilih" : "Pilih"} ${f.name}` : `Buka ${f.name}`}
                            aria-pressed={selectMode ? isSel : undefined}
                          >
                            <Thumb key={`${thumbEpoch}:${thumbKeyOf(f)}`} drive={drive} item={f} thumbKey={thumbKeyOf(f)} big />
                            <div className="fcard-info">
                              <h3>{f.name}</h3>
                              <p>
                                {fmtBytes(f.size)} · {fmtDate(f.at)}
                                {f.parts && f.parts.length > 1 ? ` · ${f.parts.length} bagian` : ""}
                                {f.version && f.version > 1 ? ` · v${f.version}` : ""}
                              </p>
                            </div>
                          </button>
                          {!selectMode && (
                            <div className="fcard-actions">
                              <button
                                type="button"
                                className="mini"
                                aria-label={`Unduh ${f.name}`}
                                onClick={() => downloadItem(f)}
                              >
                                <IconDown />
                              </button>
                              <button
                                type="button"
                                className="mini"
                                aria-label={`Detail ${f.name}`}
                                onClick={() => setDetail(f)}
                              >
                                <IconInfo />
                              </button>
                              <button
                                type="button"
                                className="mini"
                                aria-label={`Pindah ${f.name} ke sampah`}
                                onClick={() => trashItem(f)}
                              >
                                <IconTrash />
                              </button>
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </section>
                )}

                {here.length > 0 && !settings.fileGrid && (
                  <section className="stack" style={{ marginTop: subfolders.length ? 14 : 0 }} aria-label="File">
                    {here.map((f) => {
                      const isSel = selected.has(f.id);
                      return (
                        <div
                          key={f.id || f.msgId}
                          className={`row glass file-row${selectMode ? " selecting" : ""}${isSel ? " selected" : ""}`}
                        >
                          {selectMode && (
                            <span className={`fcheck${isSel ? " on" : ""}`} aria-hidden="true">
                              {isSel && <IconCheck />}
                            </span>
                          )}
                          <button
                            type="button"
                            className="file-main"
                            onClick={() => (selectMode ? toggleSelect(f.id) : openGallery(f))}
                            aria-label={selectMode ? `${isSel ? "Batalkan pilih" : "Pilih"} ${f.name}` : `Buka ${f.name}`}
                            aria-pressed={selectMode ? isSel : undefined}
                          >
                            <Thumb key={`${thumbEpoch}:${thumbKeyOf(f)}`} drive={drive} item={f} thumbKey={thumbKeyOf(f)} />
                            <div className="info">
                              <h3>{f.name}</h3>
                              <p>
                                {fmtBytes(f.size)} · {fmtDate(f.at)}
                                {f.parts && f.parts.length > 1 ? ` · ${f.parts.length} bagian` : ""}
                                {f.version && f.version > 1 ? ` · v${f.version}` : ""}
                              </p>
                            </div>
                          </button>
                          {!selectMode && (
                            <div className="end">
                              <button
                                type="button"
                                className="mini"
                                aria-label={`Unduh ${f.name}`}
                                onClick={() => downloadItem(f)}
                              >
                                <IconDown />
                              </button>
                              <button
                                type="button"
                                className="mini"
                                aria-label={`Detail ${f.name}`}
                                onClick={() => setDetail(f)}
                              >
                                <IconInfo />
                              </button>
                              <button
                                type="button"
                                className="mini"
                                aria-label={`Pindah ${f.name} ke sampah`}
                                onClick={() => trashItem(f)}
                              >
                                <IconTrash />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </section>
                )}

                {!busy && here.length === 0 && subfolders.length === 0 && (
                  <div className="empty glass">
                    {filter === "trash" ? (
                      <>
                        <b>Tempat sampah kosong</b>
                        File yang dipindah ke sampah akan muncul di sini.
                      </>
                    ) : filter === "archive" ? (
                      <>
                        <b>Arsip kosong</b>
                        File yang diarsipkan akan muncul di sini.
                      </>
                    ) : (
                      <>
                        <b>Folder ini kosong</b>
                        Tekan tombol plus untuk mengunggah file.
                      </>
                    )}
                  </div>
                )}
              </>
            )}
          </>
        )}

        {view === "gallery" && !locked && (
          <>
            {!drive && !busy && (
              <div className="empty glass">
                <b>Belum ada drive</b>
                Buat drive dan unggah media untuk melihat galeri.
              </div>
            )}
            {busy && !drive && <p className="summary">Memuat...</p>}
            {drive && (
              <>
                <div className="listhead">
                  <p className="summary">
                    {mediaFiles.length} media · {fmtBytes(mediaFiles.reduce((a, f) => a + f.size, 0))}
                  </p>
                  <div className="viewtoggle glass" role="group" aria-label="Tampilan galeri">
                    <button
                      type="button"
                      aria-pressed={settings.galleryGrid}
                      aria-label="Tampilan grid galeri"
                      title="Grid"
                      onClick={() => changeSettings({ galleryGrid: true })}
                    >
                      <IconGrid />
                    </button>
                    <button
                      type="button"
                      aria-pressed={!settings.galleryGrid}
                      aria-label="Tampilan daftar galeri"
                      title="Daftar"
                      onClick={() => changeSettings({ galleryGrid: false })}
                    >
                      <IconList />
                    </button>
                  </div>
                </div>

                {busy && <p className="summary">Memuat...</p>}
                {!busy && mediaFiles.length === 0 && (
                  <div className="empty glass">
                    <b>Belum ada media</b>
                    Unggah foto, video, atau audio untuk melihatnya di galeri.
                  </div>
                )}

                {mediaFiles.length > 0 && settings.galleryGrid && (
                  <section className="tgrid" style={galleryColsStyle} aria-label="Galeri media">
                    {mediaFiles.map((f) => {
                      const kind = fileKind(f.name, f.mime);
                      return (
                        <button
                          key={f.id || f.msgId}
                          type="button"
                          className="tile glass"
                          onClick={() => openGallery(f, mediaFiles)}
                          aria-label={`Buka ${f.name}`}
                        >
                          <Thumb key={`${thumbEpoch}:${thumbKeyOf(f)}`} drive={drive} item={f} thumbKey={thumbKeyOf(f)} big />
                          <span className="tile-cap">
                            <span className={`tile-kind ${kind}`}>
                              <KindIcon kind={kind} />
                            </span>
                            <span className="tile-name">{f.name}</span>
                          </span>
                        </button>
                      );
                    })}
                  </section>
                )}

                {mediaFiles.length > 0 && !settings.galleryGrid && (
                  <section className="stack" aria-label="Galeri media">
                    {mediaFiles.map((f) => (
                      <div key={f.id || f.msgId} className="row glass file-row">
                        <button
                          type="button"
                          className="file-main"
                          onClick={() => openGallery(f, mediaFiles)}
                          aria-label={`Buka ${f.name}`}
                        >
                          <Thumb key={`${thumbEpoch}:${thumbKeyOf(f)}`} drive={drive} item={f} thumbKey={thumbKeyOf(f)} />
                          <div className="info">
                            <h3>{f.name}</h3>
                            <p>
                              {fmtBytes(f.size)} · {fmtDate(f.at)}
                            </p>
                          </div>
                        </button>
                        <div className="end">
                          <button
                            type="button"
                            className="mini"
                            aria-label={`Unduh ${f.name}`}
                            onClick={() => downloadItem(f)}
                          >
                            <IconDown />
                          </button>
                        </div>
                      </div>
                    ))}
                  </section>
                )}
              </>
            )}
          </>
        )}

        {view === "settings" && (
          <SettingsView
            meName={meName}
            settings={settings}
            onChange={changeSettings}
            drives={drives}
            drive={drive}
            fileCount={files.length}
            totalSize={totalSize}
            transfers={transfers}
            thumbInfo={thumbInfo}
            storageInfo={storageInfo}
            notifyPermission={notifyPermission}
            onLogout={logoutAndClear}
            onRebuild={() => void rebuildIndex()}
            onManageDrives={() => go("files")}
            onBackupFiles={() => fileInput.current?.click()}
            onBackupFolder={() => folderInput.current?.click()}
            onClearThumbs={clearThumbCache}
            onClearCache={clearCacheAll}
            onRequestNotifications={() => void requestNotifications()}
            onPauseTransfer={pauseTransfer}
            onResumeTransfer={resumeTransfer}
            onOpenTrash={() => {
              go("files");
              setFilter("trash");
            }}
            onOpenArchive={() => {
              go("files");
              setFilter("archive");
            }}
            onLockDrive={lockDrive}
            onNewRecovery={() => void makeNewRecovery()}
            backRef={settingsBackRef}
          />
        )}
      </main>

      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const v = versionTarget.current;
          versionTarget.current = null;
          void onPick(e.target.files, v ? { versionOf: v } : {});
        }}
      />
      <input
        ref={folderInput}
        type="file"
        multiple
        hidden
        // @ts-expect-error atribut non-standar untuk memilih folder
        webkitdirectory=""
        onChange={(e) => void onPick(e.target.files, { preserve: true })}
      />

      {active && (
        <div className="transfer">
          <div className="transfer-in glass" role="status" aria-live="polite">
            <div className="grab" />
            <div className="t-row">
              <div style={{ minWidth: 0 }}>
                <div className="pct">{Math.round(active.progress * 100)}%</div>
                <div className="t-info">
                  <b>{active.name}</b> · {activeLabel(active.kind)} ·{" "}
                  {active.state === "paused" ? "Dijeda" : `${fmtBytes(active.speed)}/s`}
                </div>
              </div>
              <button
                type="button"
                className={`pbtn${active.state === "paused" ? " is-paused" : ""}`}
                aria-label={active.state === "run" ? "Jeda transfer" : "Lanjutkan transfer"}
                onClick={() => (active.state === "run" ? pauseTransfer(active.id) : resumeTransfer(active.id))}
              >
                {active.state === "run" ? <IconPause /> : <IconPlay />}
              </button>
            </div>
            <div className="bar">
              <i style={{ width: `${Math.round(active.progress * 100)}%` }} />
            </div>
          </div>
        </div>
      )}

      {gallery && (
        <>
          <Gallery
            entries={gallery.entries}
            index={gallery.index}
            onIndex={onGalleryIndex}
            onClose={closeGallery}
            onShare={(entry) => void shareEntry(entry)}
            onDownload={(entry) => void downloadEntry(entry)}
            onDelete={(entry) => void deleteEntry(entry)}
            streaming={settings.streaming}
            resumePlayback={settings.resumePlayback}
            autoplayNext={settings.autoplayNext}
          />
          {error && (
            <div className="toast glass" role="alert" onClick={() => setError("")}>
              {error}
            </div>
          )}
        </>
      )}

      {recovery && (
        <div className="scrim">
          <div className="modal glass" role="dialog" aria-modal="true" aria-label="Kode pemulihan">
            <h2>Simpan kode pemulihan</h2>
            <p className="hint">
              Kode ini hanya ditampilkan sekali. Simpan di tempat aman untuk membuka drive &ldquo;{recovery.name}
              &rdquo; jika lupa kata sandi enkripsi atau saat memasang ulang aplikasi.
            </p>
            <code className="recovery-code">{recovery.code}</code>
            <button type="button" className="btn" onClick={() => void copyRecovery()}>
              {copied ? "Tersalin" : "Salin kode"}
            </button>
            <button type="button" className="btn ghost" onClick={() => setRecovery(null)}>
              Saya sudah menyimpan
            </button>
          </div>
        </div>
      )}

      {detail && drive && !locked && (
        <div className="scrim" onClick={() => setDetail(null)}>
          <div
            className="modal glass detail-modal"
            role="dialog"
            aria-modal="true"
            aria-label={`Detail ${detail.name}`}
            onClick={(e) => e.stopPropagation()}
          >
            <h2>{detail.name}</h2>
            <p className="hint">
              {fmtBytes(detail.size)} · {fmtDate(detail.at)}
              {detail.version && detail.version > 1 ? ` · versi ${detail.version}` : ""}
              {detail.parts && detail.parts.length > 1 ? ` · ${detail.parts.length} bagian` : ""}
              {detail.archived ? " · diarsipkan" : ""}
              {detail.trashed ? " · di sampah" : ""}
            </p>
            <div className="detail-actions">
              {!detail.trashed && (
                <button type="button" className="btn" onClick={() => downloadItem(detail)}>
                  Unduh
                </button>
              )}
              {!detail.trashed && (
                <button type="button" className="btn ghost" onClick={() => openVersionPicker(detail)}>
                  Unggah versi baru
                </button>
              )}
              {!detail.trashed && (
                <button type="button" className="btn ghost" onClick={() => void toggleArchive(detail)}>
                  {detail.archived ? "Keluarkan dari arsip" : "Arsipkan"}
                </button>
              )}
              {detail.trashed ? (
                <>
                  <button type="button" className="btn ghost" onClick={() => void restoreItem(detail)}>
                    Pulihkan dari sampah
                  </button>
                  <button type="button" className="btn danger" onClick={() => void deletePermanently(detail)}>
                    Hapus permanen
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => {
                    trashItem(detail);
                    setDetail(null);
                  }}
                >
                  Pindah ke sampah
                </button>
              )}
              <button type="button" className="btn ghost" onClick={() => setDetail(null)}>
                Tutup
              </button>
            </div>
            {detail.versions && detail.versions.length > 0 && (
              <div className="versions">
                <p className="set-group-label">Riwayat versi</p>
                {detail.versions.map((ver) => (
                  <div key={ver.v} className="ver-row">
                    <div>
                      <b>
                        Versi {ver.v}
                        {ver.v === detail.version ? " · terbaru" : ""}
                      </b>
                      <small>
                        {fmtDate(ver.at)} · {fmtBytes(ver.size)}
                      </small>
                    </div>
                    <button
                      type="button"
                      className="set-pill"
                      onClick={() => void downloadVersion(detail, ver)}
                    >
                      Unduh
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {dlg && (
        <div className="scrim" onClick={() => !dlgBusy && setDlg(null)}>
          <form className="modal glass" onClick={(e) => e.stopPropagation()} onSubmit={submitDialog}>
            <h2>{dlg.kind === "drive" ? "Drive baru" : "Folder baru"}</h2>
            <div className="field">
              <label htmlFor="dname">Nama</label>
              <input
                id="dname"
                type="text"
                value={dlg.value}
                maxLength={60}
                autoFocus
                onChange={(e) => setDlg({ ...dlg, value: e.target.value })}
              />
            </div>
            {dlg.kind === "drive" && (
              <>
                <div className="field">
                  <label htmlFor="dpass">Kata sandi enkripsi drive (min. 8 karakter)</label>
                  <input
                    id="dpass"
                    type="password"
                    autoComplete="new-password"
                    value={dlg.pass ?? ""}
                    onChange={(e) => setDlg({ ...dlg, pass: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label htmlFor="dpass2">Ulangi kata sandi enkripsi</label>
                  <input
                    id="dpass2"
                    type="password"
                    autoComplete="new-password"
                    value={dlg.pass2 ?? ""}
                    onChange={(e) => setDlg({ ...dlg, pass2: e.target.value })}
                  />
                </div>
                <p className="hint">
                  Nama file, metadata, dan isi file dienkripsi AES-256 sebelum dikirim ke Telegram. Kode pemulihan
                  akan ditampilkan setelah drive dibuat.
                </p>
              </>
            )}
            {dlgErr && <p className="err">{dlgErr}</p>}
            <button className="btn" type="submit" disabled={dlgBusy || !dlg.value.trim()}>
              {dlgBusy ? "Membuat..." : "Buat"}
            </button>
            <button className="btn ghost" type="button" disabled={dlgBusy} onClick={() => setDlg(null)}>
              Batal
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
