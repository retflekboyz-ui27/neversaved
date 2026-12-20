import { Buffer } from "buffer";
import bigInt from "big-integer";
import { getClient } from "./tg";
import { guessMime } from "./format";
import {
  CryptoInfo,
  WrappedKey,
  b64,
  cacheDriveKey,
  createCrypto,
  decryptCtr,
  decryptText,
  encryptCtr,
  encryptText,
  generateRecoveryCode,
  getCachedDriveKey,
  randomBytes,
  rewrapRecovery,
  unb64,
  unwrapWithSecret,
} from "./crypto";

// Format metadata (dipakai bersama oleh web dan Android):
//  - Pesan tersemat channel : "NSV1-MANIFEST " untuk drive lama (tanpa enkripsi),
//                             "NSV2-MANIFEST " untuk drive terenkripsi (Tahap 4).
//  - Tiap dokumen file       : "NSV1 " + JSON metadata (drive lama) atau
//                             "NSV2 " + JSON {iv, ct} (metadata terenkripsi AES-GCM).
//  - File besar (>200 MB) dipecah menjadi beberapa dokumen (part) dengan id file yang sama.
//  - Enkripsi isi file       : AES-256-CTR per part, IV 16 byte disimpan di metadata part ("civ").
export const TITLE_PREFIX = "Neversaved · ";
const MANIFEST_V1 = "NSV1-MANIFEST ";
const MANIFEST_V2 = "NSV2-MANIFEST ";
const FILE_V1 = "NSV1 ";
const FILE_V2 = "NSV2 ";

// File di atas 200 MB dipecah; tiap potongan maksimal 190 MB.
export const SPLIT_THRESHOLD = 200 * 1024 * 1024;
export const MAX_PART_BYTES = 190 * 1024 * 1024;

const MAX_CAPTION = 1000;
const MAX_MANIFEST = 3900;

export type Folder = { id: string; name: string; parent: string | null };
export type Manifest = {
  app: "neversaved";
  v: 1 | 2;
  driveId: string;
  name: string;
  createdAt: number;
  encrypted: boolean;
  folders: Folder[];
  /** Info kunci terenkripsi (drive v2). */
  crypto?: CryptoInfo;
  /** Metadata drive terenkripsi: {iv, ct} dari JSON { name, folders }. */
  data?: WrappedKey;
  /** Hanya runtime: true bila kunci drive belum ada di sesi ini. */
  locked?: boolean;
};
export type Drive = { entity: any; title: string; manifestMsgId: number; manifest: Manifest };
export type FilePart = { msgId: number; index: number; size: number; civ?: string; caption?: string };
export type FileVersion = { v: number; at: number; size: number; parts: FilePart[] };
export type FileItem = {
  msgId: number;
  id: string;
  name: string;
  size: number;
  mime: string;
  folder: string | null;
  at: number;
  /** Urutan potongan file versi terbaru. File biasa punya satu part. */
  parts?: FilePart[];
  /** Nomor versi terbaru (1 untuk file lama). */
  version?: number;
  /** Semua versi lengkap, terbaru lebih dulu. */
  versions?: FileVersion[];
  /** Timestamp saat dipindah ke tempat sampah. */
  trashed?: number | null;
  /** true bila file diarsipkan. */
  archived?: boolean;
};

export type ProgressControl = {
  onProgress?: (p: number) => void;
  waitIfPaused?: () => Promise<void>;
  cancelled?: () => boolean;
  retry?: number;
};

type WireMeta = {
  id: string;
  name: string;
  size: number;
  mime: string;
  folder: string | null;
  at: number;
  part?: { i: number; n: number; size: number };
  civ?: string;
  v?: number;
  trash?: number;
  archive?: boolean;
};

// ---------- Manifest ----------

async function hydrateManifest(m: Manifest): Promise<Manifest> {
  if (!m.encrypted || !m.crypto || !m.data) return { ...m, locked: false };
  const key = await getCachedDriveKey(m.driveId);
  if (!key) return { ...m, name: "Drive terenkripsi", folders: [], locked: true };
  try {
    const plain = JSON.parse(await decryptText(key, m.data));
    return {
      ...m,
      name: String(plain?.name || "Drive terenkripsi"),
      folders: Array.isArray(plain?.folders) ? plain.folders : [],
      locked: false,
    };
  } catch {
    return { ...m, name: "Drive terenkripsi", folders: [], locked: true };
  }
}

async function readManifest(entity: any): Promise<{ manifestMsgId: number; manifest: Manifest } | null> {
  const { Api } = await import("telegram");
  const msgs: any[] = await getClient().getMessages(entity, {
    limit: 10,
    filter: new Api.InputMessagesFilterPinned(),
  });
  for (const m of msgs) {
    if (typeof m.message !== "string") continue;
    const legacy = m.message.startsWith(MANIFEST_V1);
    const modern = m.message.startsWith(MANIFEST_V2);
    if (!legacy && !modern) continue;
    try {
      const raw = JSON.parse(m.message.slice((modern ? MANIFEST_V2 : MANIFEST_V1).length));
      const manifest: Manifest = {
        app: "neversaved",
        v: modern ? 2 : 1,
        driveId: String(raw.driveId || ""),
        name: String(raw.name || "Drive"),
        createdAt: Number(raw.createdAt) || Date.now(),
        encrypted: !!raw.encrypted && modern,
        folders: Array.isArray(raw.folders) ? raw.folders : [],
        crypto: raw.crypto,
        data: raw.data,
      };
      return { manifestMsgId: m.id, manifest: await hydrateManifest(manifest) };
    } catch {}
  }
  return null;
}

/** Temukan semua drive di akun ini (dipakai juga untuk pemulihan setelah instal ulang). */
export async function listDrives(): Promise<Drive[]> {
  const dialogs: any[] = await getClient().getDialogs({ limit: 300 });
  const out: Drive[] = [];
  for (const d of dialogs) {
    const e = d.entity;
    if (!e || e.className !== "Channel" || !e.broadcast) continue;
    if (!String(e.title || "").startsWith(TITLE_PREFIX)) continue;
    const r = await readManifest(e);
    if (r) out.push({ entity: e, title: e.title, ...r });
  }
  return out;
}

/** Buat drive baru yang selalu terenkripsi. Mengembalikan kode pemulihan sekali tampil. */
export async function createDrive(
  name: string,
  pass: string
): Promise<{ drive: Drive; recoveryCode: string }> {
  if (pass.length < 8) throw new Error("Kata sandi enkripsi minimal 8 karakter.");
  const c = getClient();
  const { Api } = await import("telegram");
  const clean = name.trim().slice(0, 60) || "Personal Drive";
  const title = TITLE_PREFIX + "Terenkripsi";
  const res: any = await c.invoke(
    new Api.channels.CreateChannel({
      title,
      about: "Neversaved drive terenkripsi. Jangan hapus pesan yang disematkan.",
      broadcast: true,
    })
  );
  const channel = res.chats[0];
  const driveId = crypto.randomUUID();
  const createdAt = Date.now();
  const recoveryCode = generateRecoveryCode();
  const { info, key } = await createCrypto(pass, recoveryCode);
  const data = await encryptText(key, JSON.stringify({ name: clean, folders: [] }));
  const wire = {
    app: "neversaved",
    v: 2,
    driveId,
    createdAt,
    encrypted: true,
    crypto: info,
    data,
  };
  const text = MANIFEST_V2 + JSON.stringify(wire);
  if (text.length > MAX_MANIFEST) throw new Error("Manifest drive terlalu besar.");
  const sent: any = await c.sendMessage(channel, { message: text });
  await c.pinMessage(channel, sent.id, { notify: false });
  await cacheDriveKey(driveId, key);
  const manifest: Manifest = {
    app: "neversaved",
    v: 2,
    driveId,
    name: clean,
    createdAt,
    encrypted: true,
    folders: [],
    crypto: info,
    data,
    locked: false,
  };
  return { drive: { entity: channel, title, manifestMsgId: sent.id, manifest }, recoveryCode };
}

/** Buka drive terenkripsi dengan kata sandi enkripsi atau kode pemulihan. */
export async function unlockDrive(drive: Drive, secret: string): Promise<Drive> {
  const m = drive.manifest;
  if (!m.encrypted || !m.crypto) return drive;
  const key = await unwrapWithSecret(m.crypto, secret);
  if (!key) throw new Error("Kata sandi enkripsi atau kode pemulihan salah.");
  await cacheDriveKey(m.driveId, key);
  const manifest = await hydrateManifest(m);
  if (manifest.locked) throw new Error("Metadata drive tidak dapat dibuka.");
  return { ...drive, manifest };
}

/** Buat kode pemulihan baru untuk drive terenkripsi (kode lama tidak berlaku lagi). */
export async function regenerateRecovery(
  drive: Drive
): Promise<{ drive: Drive; recoveryCode: string }> {
  const m = drive.manifest;
  if (!m.encrypted || !m.crypto) throw new Error("Drive ini belum terenkripsi.");
  const key = await getCachedDriveKey(m.driveId);
  if (!key) throw new Error("Drive terkunci.");
  const recoveryCode = generateRecoveryCode();
  const crypto = await rewrapRecovery(m.crypto, key, recoveryCode);
  const next: Manifest = { ...m, crypto };
  await saveManifest(drive, next);
  return { drive: { ...drive, manifest: next }, recoveryCode };
}

export async function saveManifest(drive: Drive, manifest: Manifest): Promise<void> {
  let text: string;
  if (manifest.encrypted) {
    const key = await getCachedDriveKey(manifest.driveId);
    if (!key || !manifest.crypto) throw new Error("Drive terkunci. Buka kunci dulu.");
    const data = await encryptText(key, JSON.stringify({ name: manifest.name, folders: manifest.folders }));
    const wire = {
      app: "neversaved",
      v: 2,
      driveId: manifest.driveId,
      createdAt: manifest.createdAt,
      encrypted: true,
      crypto: manifest.crypto,
      data,
    };
    text = MANIFEST_V2 + JSON.stringify(wire);
  } else {
    text =
      MANIFEST_V1 +
      JSON.stringify({
        app: "neversaved",
        v: 1,
        driveId: manifest.driveId,
        name: manifest.name,
        createdAt: manifest.createdAt,
        encrypted: false,
        folders: manifest.folders,
      });
  }
  if (text.length > MAX_MANIFEST) throw new Error("Daftar folder terlalu besar untuk manifest saat ini.");
  await getClient().editMessage(drive.entity, { message: drive.manifestMsgId, text });
}

// ---------- Metadata file ----------

async function driveKeyOf(drive: Drive): Promise<CryptoKey | null> {
  if (!drive.manifest.encrypted) return null;
  const key = await getCachedDriveKey(drive.manifest.driveId);
  if (!key) throw new Error("Drive terkunci. Buka kunci dulu.");
  return key;
}

async function encodeMeta(key: CryptoKey | null, meta: WireMeta, encrypted: boolean): Promise<string> {
  let caption: string;
  if (encrypted && key) {
    caption = FILE_V2 + JSON.stringify(await encryptText(key, JSON.stringify(meta)));
  } else {
    caption = FILE_V1 + JSON.stringify(meta);
  }
  if (caption.length > MAX_CAPTION) throw new Error("Nama file terlalu panjang.");
  return caption;
}

async function decodeMeta(text: string, key: CryptoKey | null): Promise<WireMeta | null> {
  try {
    if (text.startsWith(FILE_V2)) {
      if (!key) return null;
      const wrapped = JSON.parse(text.slice(FILE_V2.length));
      const meta = JSON.parse(await decryptText(key, wrapped));
      if (meta && typeof meta === "object") return meta as WireMeta;
      return null;
    }
    if (text.startsWith(FILE_V1)) {
      const meta = JSON.parse(text.slice(FILE_V1.length));
      if (meta && typeof meta === "object") return meta as WireMeta;
    }
  } catch {}
  return null;
}

// ---------- Daftar file ----------

export async function listFiles(drive: Drive): Promise<FileItem[]> {
  const key = await driveKeyOf(drive);
  type VerAcc = {
    v: number;
    at: number;
    size: number;
    name: string;
    mime: string;
    folder: string | null;
    trashed?: number;
    archived?: boolean;
    expected: number;
    parts: FilePart[];
  };
  type FileAcc = { id: string; versions: Map<number, VerAcc> };
  const map = new Map<string, FileAcc>();
  const order: string[] = [];

  for await (const m of getClient().iterMessages(drive.entity, { limit: 3000 })) {
    const t: string | undefined = (m as any).message;
    if (!t || !(m as any).media) continue;
    if (!t.startsWith(FILE_V1) && !t.startsWith(FILE_V2)) continue;
    const meta = await decodeMeta(t, key);
    if (!meta || !meta.id) continue;

    const id = String(meta.id);
    const v = Math.max(1, Number(meta.v) || 1);
    let fa = map.get(id);
    if (!fa) {
      fa = { id, versions: new Map() };
      map.set(id, fa);
      order.push(id);
    }
    let va = fa.versions.get(v);
    if (!va) {
      va = {
        v,
        at: Number(meta.at) || Date.now(),
        size: Number(meta.size) || 0,
        name: String(meta.name ?? "file"),
        mime: String(meta.mime ?? "application/octet-stream"),
        folder: meta.folder ?? null,
        trashed: typeof meta.trash === "number" ? meta.trash : undefined,
        archived: !!meta.archive,
        expected: 1,
        parts: [],
      };
      fa.versions.set(v, va);
    }
    if (meta.archive) va.archived = true;
    if (typeof meta.trash === "number") va.trashed = meta.trash;

    const part = meta.part && typeof meta.part === "object" ? meta.part : null;
    if (part) {
      va.expected = Math.max(va.expected, Math.max(1, Number(part.n) || 1));
      va.parts.push({
        msgId: m.id,
        index: Number(part.i) || 0,
        size: Number(part.size) || 0,
        civ: typeof meta.civ === "string" ? meta.civ : undefined,
        caption: t,
      });
    } else {
      va.parts.push({
        msgId: m.id,
        index: 0,
        size: va.size,
        civ: typeof meta.civ === "string" ? meta.civ : undefined,
        caption: t,
      });
    }
  }

  const out: FileItem[] = [];
  for (const id of order) {
    const fa = map.get(id);
    if (!fa) continue;
    const complete: FileVersion[] = [];
    let state: VerAcc | null = null;
    const vers = [...fa.versions.values()].sort((a, b) => b.v - a.v);
    for (const va of vers) {
      va.parts.sort((a, b) => a.index - b.index);
      const unique = va.parts.filter((p, idx, arr) => arr.findIndex((q) => q.index === p.index) === idx);
      // Potongan yang belum lengkap (unggahan terputus) tidak ditampilkan.
      if (unique.length !== va.expected) continue;
      complete.push({
        v: va.v,
        at: va.at,
        size: va.size || unique.reduce((a, p) => a + p.size, 0),
        parts: unique,
      });
      if (!state) state = va;
    }
    if (!complete.length || !state) continue;
    out.push({
      msgId: complete[0].parts[0]?.msgId ?? 0,
      id,
      name: state.name,
      size: complete[0].size,
      mime: state.mime,
      folder: state.folder,
      at: state.at,
      parts: complete[0].parts,
      version: state.v,
      versions: complete,
      trashed: typeof state.trashed === "number" ? state.trashed : null,
      archived: !!state.archived,
    });
  }
  return out;
}

// ---------- Unggah ----------

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitTurn(ctl: ProgressControl) {
  if (ctl.waitIfPaused) await ctl.waitIfPaused();
  if (ctl.cancelled?.()) throw new Error("Transfer dibatalkan.");
}

type ByteReader = (begin: number, end: number) => Promise<Uint8Array>;

/**
 * Unggah byte apa adanya sebagai dokumen Telegram (bukan foto/video terkompresi).
 * Potongan 512 KB diunggah berurutan dan dibaca lewat `read(begin, end)` supaya
 * file besar tidak perlu dimuat seluruhnya ke memori.
 */
async function uploadBytesAsDocument(
  entity: any,
  size: number,
  read: ByteReader,
  mime: string,
  fileName: string,
  caption: string,
  ctl: ProgressControl
): Promise<any> {
  const c = getClient();
  const { Api } = await import("telegram");
  const Helpers: any = await import("telegram/Helpers");
  const fileId = Helpers.readBigIntFromBuffer(Helpers.generateRandomBytes(8), true, true);
  const isLarge = size > 10 * 1024 * 1024;
  const partSize = isLarge ? 512 * 1024 : 128 * 1024;
  const partCount = Math.max(1, Math.ceil(size / partSize));
  const maxAttempts = Math.max(1, Math.floor(ctl.retry ?? 4));

  for (let i = 0; i < partCount; i++) {
    await waitTurn(ctl);
    const begin = i * partSize;
    const end = Math.min(size, begin + partSize);
    const plain = await read(begin, end);
    const bytes = Buffer.from(plain.buffer, plain.byteOffset, plain.byteLength);
    for (let attempt = 0; ; attempt++) {
      try {
        if (isLarge) {
          await c.invoke(
            new Api.upload.SaveBigFilePart({
              fileId,
              filePart: i,
              fileTotalParts: partCount,
              bytes,
            })
          );
        } else {
          await c.invoke(new Api.upload.SaveFilePart({ fileId, filePart: i, bytes }));
        }
        break;
      } catch (e: any) {
        const wait = Number(e?.seconds) || 0;
        const flood = /FLOOD/.test(String(e?.errorMessage || ""));
        if (attempt < maxAttempts - 1 && (flood || wait > 0)) {
          await sleep((wait || 2) * 1000 + 500);
          continue;
        }
        throw e;
      }
    }
    ctl.onProgress?.(size > 0 ? end / size : 1);
  }

  await waitTurn(ctl);
  const inputFile = isLarge
    ? new Api.InputFileBig({ id: fileId, parts: partCount, name: "neversaved.bin" })
    : new Api.InputFile({ id: fileId, parts: partCount, name: "neversaved.bin", md5Checksum: "" });
  const media = new Api.InputMediaUploadedDocument({
    file: inputFile,
    mimeType: mime || "application/octet-stream",
    attributes: [new Api.DocumentAttributeFilename({ fileName })],
    forceFile: true,
  });
  const sent: any = await c.sendFile(entity, { file: media as any, caption });
  return sent;
}

export async function uploadFile(
  drive: Drive,
  file: File,
  folder: string | null,
  ctl: ProgressControl,
  opts: { versionOf?: FileItem } = {}
): Promise<FileItem> {
  const encrypted = !!drive.manifest.encrypted;
  const key = await driveKeyOf(drive);
  const mime = guessMime(file.name, file.type);
  const total = file.size;
  const prev = opts.versionOf;
  const id = prev ? prev.id : crypto.randomUUID();
  const version = prev ? Math.max(1, prev.version ?? 1) + 1 : 1;
  const at = Date.now();
  const partCount = total > SPLIT_THRESHOLD ? Math.max(2, Math.ceil(total / MAX_PART_BYTES)) : 1;
  const sentIds: number[] = [];
  const parts: FilePart[] = [];
  const carryTrash = prev && typeof prev.trashed === "number" ? prev.trashed : undefined;
  const carryArchive = prev?.archived || undefined;

  try {
    for (let i = 0; i < partCount; i++) {
      await waitTurn(ctl);
      const start = Math.floor((total * i) / partCount);
      const end = Math.floor((total * (i + 1)) / partCount);
      const len = end - start;
      const civBytes = encrypted ? randomBytes(16) : null;
      const civ = civBytes ? b64(civBytes) : undefined;
      const meta: WireMeta = { id, name: file.name, size: total, mime, folder, at, v: version };
      if (partCount > 1) meta.part = { i, n: partCount, size: len };
      if (civ) meta.civ = civ;
      if (carryTrash) meta.trash = carryTrash;
      if (carryArchive) meta.archive = true;
      const caption = await encodeMeta(key, meta, encrypted);

      const read: ByteReader = async (b, e) => {
        if (e <= b) return new Uint8Array(0);
        const plain = new Uint8Array(await file.slice(start + b, start + e).arrayBuffer());
        if (!encrypted || !key || !civBytes) return plain;
        return encryptCtr(key, civBytes, b, plain);
      };
      const partCtl: ProgressControl = {
        waitIfPaused: ctl.waitIfPaused,
        cancelled: ctl.cancelled,
        retry: ctl.retry,
        onProgress: (p) => {
          if (total > 0) ctl.onProgress?.((start + p * len) / total);
          else ctl.onProgress?.(1);
        },
      };
      const sent = await uploadBytesAsDocument(
        drive.entity,
        len,
        read,
        mime,
        file.name,
        caption,
        partCtl
      );
      sentIds.push(sent.id);
      parts.push({ msgId: sent.id, index: i, size: len, civ, caption });
      ctl.onProgress?.(total > 0 ? end / total : 1);
    }
  } catch (e) {
    if (sentIds.length) {
      try {
        await getClient().deleteMessages(drive.entity, sentIds, { revoke: true });
      } catch {}
    }
    throw e;
  }

  const oldVersions = (prev?.versions ?? []).filter((v) => v.v !== version);
  const versions: FileVersion[] = [{ v: version, at, size: total, parts }, ...oldVersions].sort(
    (a, b) => b.v - a.v
  );
  return {
    msgId: parts[0].msgId,
    id,
    name: file.name,
    size: total,
    mime,
    folder,
    at,
    parts,
    version,
    versions,
    trashed: prev?.trashed ?? null,
    archived: prev?.archived ?? false,
  };
}

// ---------- Unduh & streaming ----------

/** Ambil seluruh byte file (menggabungkan part dan mendekripsi bila perlu) sebagai Blob. */
export async function fetchFileBlob(
  drive: Drive,
  item: FileItem,
  ctl: ProgressControl = {}
): Promise<Blob> {
  const c = getClient();
  const key = await driveKeyOf(drive);
  const parts: FilePart[] =
    item.parts && item.parts.length
      ? [...item.parts].sort((a, b) => a.index - b.index)
      : [{ msgId: item.msgId, index: 0, size: item.size }];
  const total = item.size || parts.reduce((a, p) => a + p.size, 0);
  const buffers: Uint8Array[] = [];
  let done = 0;

  for (const part of parts) {
    await waitTurn(ctl);
    const msgs: any[] = await c.getMessages(drive.entity, { ids: [part.msgId] });
    const m = msgs[0];
    if (!m) throw new Error("Pesan file tidak ditemukan di channel.");
    let partReceived = 0;
    const data: any = await c.downloadMedia(m, {
      progressCallback: async (rec: any, tot: any) => {
        await waitTurn(ctl);
        const t = Number(String(tot)) || part.size || 0;
        const r = Number(String(rec)) || 0;
        partReceived = t > 0 ? Math.min(part.size || t, (r / t) * (part.size || t)) : r;
        if (total > 0) ctl.onProgress?.(Math.min(1, (done + partReceived) / total));
      },
    });
    if (!data || (data.length === 0 && part.size > 0)) throw new Error("Unduhan kosong.");
    let u8: Uint8Array = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (key && part.civ) u8 = await decryptCtr(key, unb64(part.civ), 0, u8);
    buffers.push(u8);
    done += part.size || u8.length;
    if (total > 0) ctl.onProgress?.(Math.min(1, done / total));
  }

  const mime = guessMime(item.name, item.mime);
  return new Blob(buffers as BlobPart[], { type: mime });
}

type NativeDownloadBridge = {
  begin: (name: string, mime: string) => void;
  write: (base64: string) => void;
  end: () => void;
  cancel: () => void;
};

function nativeDownloadBridge(): NativeDownloadBridge | null {
  try {
    const n = (globalThis as any).NeversavedNative;
    if (n && typeof n.begin === "function" && typeof n.write === "function" && typeof n.end === "function") {
      return n as NativeDownloadBridge;
    }
  } catch {}
  return null;
}

/**
 * Simpan file lewat bridge native aplikasi Android (MainActivity.java) supaya
 * hasil unduhan masuk ke folder Download/Neversaved. Data dikirim per 512 KB
 * dalam base64 supaya memori tetap kecil, lalu memakai MediaStore di Android 10+.
 */
async function saveBlobNative(native: NativeDownloadBridge, blob: Blob, name: string): Promise<void> {
  const mime = blob.type || "application/octet-stream";
  native.begin(name, mime);
  try {
    const CHUNK = 512 * 1024;
    const STEP = 0x8000;
    for (let off = 0; off < blob.size; off += CHUNK) {
      const bytes = new Uint8Array(await blob.slice(off, off + CHUNK).arrayBuffer());
      let bin = "";
      for (let i = 0; i < bytes.length; i += STEP) {
        bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + STEP)) as any);
      }
      native.write(btoa(bin));
      if (Math.floor(off / CHUNK) % 4 === 3) await new Promise((r) => setTimeout(r, 0));
    }
    native.end();
  } catch (e) {
    try {
      native.cancel();
    } catch {}
    throw e;
  }
}

function saveBlobWeb(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function saveBlob(blob: Blob, name: string): void {
  const native = nativeDownloadBridge();
  if (native) {
    void saveBlobNative(native, blob, name).catch((e: any) => {
      try {
        alert("Gagal menyimpan file: " + String(e?.message || e));
      } catch {}
    });
    return;
  }
  saveBlobWeb(blob, name);
}

export async function downloadFile(
  drive: Drive,
  item: FileItem,
  ctl: ProgressControl
): Promise<void> {
  const blob = await fetchFileBlob(drive, item, ctl);
  saveBlob(blob, item.name);
}

export async function deleteFile(drive: Drive, item: FileItem): Promise<void> {
  const ids = new Set<number>();
  for (const v of item.versions ?? []) for (const p of v.parts) ids.add(p.msgId);
  for (const p of item.parts ?? []) ids.add(p.msgId);
  if (item.msgId) ids.add(item.msgId);
  await getClient().deleteMessages(drive.entity, [...ids], { revoke: true });
}

// ---------- Sampah, arsip, versi ----------

/**
 * Ubah status file (pindah/pulihkan sampah, arsipkan/keluarkan dari arsip).
 * Semua part dari semua versi diedit caption-nya agar konsisten.
 */
export async function setFileState(
  drive: Drive,
  item: FileItem,
  patch: { trashed?: number | null; archived?: boolean }
): Promise<FileItem> {
  const c = getClient();
  const key = await driveKeyOf(drive);
  const encrypted = !!drive.manifest.encrypted;
  const versions: FileVersion[] =
    item.versions && item.versions.length
      ? item.versions
      : [
          {
            v: item.version ?? 1,
            at: item.at,
            size: item.size,
            parts: item.parts?.length ? item.parts : [{ msgId: item.msgId, index: 0, size: item.size }],
          },
        ];
  const seen = new Set<number>();
  for (const ver of versions) {
    for (const part of ver.parts) {
      if (seen.has(part.msgId)) continue;
      seen.add(part.msgId);
      let caption: string;
      if (part.caption) {
        const meta = await decodeMeta(part.caption, key);
        if (!meta) throw new Error("Metadata file tidak terbaca.");
        if ("trashed" in patch) {
          if (typeof patch.trashed === "number") meta.trash = patch.trashed;
          else delete meta.trash;
        }
        if ("archived" in patch) {
          if (patch.archived) meta.archive = true;
          else delete meta.archive;
        }
        caption = await encodeMeta(key, meta, encrypted);
      } else {
        // Cadangan bila caption tidak tersimpan di item: ambil pesan dari Telegram.
        const msgs: any[] = await c.getMessages(drive.entity, { ids: [part.msgId] });
        const m = msgs[0];
        const meta = await decodeMeta(String(m?.message || ""), key);
        if (!meta) throw new Error("Metadata file tidak terbaca.");
        if ("trashed" in patch) {
          if (typeof patch.trashed === "number") meta.trash = patch.trashed;
          else delete meta.trash;
        }
        if ("archived" in patch) {
          if (patch.archived) meta.archive = true;
          else delete meta.archive;
        }
        caption = await encodeMeta(key, meta, encrypted);
      }
      await c.editMessage(drive.entity, { message: part.msgId, text: caption });
      part.caption = caption;
    }
  }
  return {
    ...item,
    parts: versions.find((v) => v.v === (item.version ?? versions[0].v))?.parts ?? item.parts,
    trashed: "trashed" in patch ? patch.trashed ?? null : item.trashed,
    archived: "archived" in patch ? !!patch.archived : item.archived,
  };
}

/**
 * Alirkan sebagian byte file langsung dari Telegram tanpa mengunduh seluruh file.
 * Dipakai oleh Service Worker untuk streaming video/audio (Range request).
 * Menghasilkan potongan Uint8Array berurutan dari byte `start` sampai `end` (inklusif).
 */
export async function* streamFileRange(
  drive: Drive,
  item: FileItem,
  start: number,
  end: number
): AsyncGenerator<Uint8Array, void, unknown> {
  const c = getClient();
  const key = await driveKeyOf(drive);
  const parts: FilePart[] =
    item.parts && item.parts.length
      ? [...item.parts].sort((a, b) => a.index - b.index)
      : [{ msgId: item.msgId, index: 0, size: item.size }];
  const total = item.size || parts.reduce((a, p) => a + p.size, 0);
  if (total <= 0) return;
  const gStart = Math.max(0, Math.min(total - 1, Math.floor(start)));
  const gEnd = Math.max(gStart, Math.min(total - 1, Math.floor(end)));

  const CHUNK = 512 * 1024;
  let base = 0;
  for (const part of parts) {
    const partSize = part.size || 0;
    if (partSize <= 0) continue;
    const partStart = base;
    const partEnd = base + partSize - 1;
    base += partSize;
    if (partEnd < gStart) continue;
    if (partStart > gEnd) break;

    const localStart = Math.max(gStart, partStart) - partStart;
    const localEnd = Math.min(gEnd, partEnd) - partStart;

    const msgs: any[] = await c.getMessages(drive.entity, { ids: [part.msgId] });
    const m = msgs[0];
    if (!m || !m.media) throw new Error("Pesan file tidak ditemukan di channel.");

    const aligned = Math.floor(localStart / CHUNK) * CHUNK;
    const skip = localStart - aligned;
    const need = localEnd - localStart + 1;
    const chunkCount = Math.max(1, Math.ceil((skip + need) / CHUNK));
    const iter = c.iterDownload({
      file: m.media as any,
      offset: bigInt(aligned),
      limit: chunkCount,
      requestSize: CHUNK,
      chunkSize: CHUNK,
      stride: CHUNK,
      fileSize: bigInt(partSize),
    });

    const civ = key && part.civ ? unb64(part.civ) : null;
    let seen = 0;
    let emitted = 0;
    for await (const raw of iter as any) {
      let chunk: Uint8Array = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
      const chunkStart = seen;
      if (civ && key) {
        // Offset counter dihitung relatif terhadap awal part (ciphertext = plaintext untuk CTR).
        chunk = await decryptCtr(key, civ, aligned + chunkStart, chunk);
      }
      const chunkEnd = chunkStart + chunk.length;
      seen = chunkEnd;
      const from = Math.max(0, skip - chunkStart);
      const to = Math.min(chunk.length, skip + need - chunkStart);
      if (to <= from) {
        if (seen >= skip + need) break;
        continue;
      }
      const piece = chunk.subarray(from, to);
      emitted += piece.length;
      yield piece;
      if (emitted >= need) break;
    }
    if (base >= gEnd + 1) break;
  }
}
