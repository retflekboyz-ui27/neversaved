import { Buffer } from "buffer";
import bigInt from "big-integer";
import { getClient } from "./tg";
import { guessMime } from "./format";

// Format metadata v1 (dipakai bersama oleh web dan Android nanti):
//  - Pesan tersemat pertama di channel : "NSV1-MANIFEST " + JSON manifest
//  - Tiap file (dokumen)                : caption "NSV1 " + JSON metadata file
// File besar (>200 MB) dipecah menjadi beberapa dokumen (part) dengan id file yang sama.
export const TITLE_PREFIX = "Neversaved · ";
const MANIFEST = "NSV1-MANIFEST ";
const FILE = "NSV1 ";

// File di atas 200 MB dipecah; tiap potongan maksimal 190 MB (aman di memori browser).
export const SPLIT_THRESHOLD = 200 * 1024 * 1024;
export const MAX_PART_BYTES = 190 * 1024 * 1024;

export type Folder = { id: string; name: string; parent: string | null };
export type Manifest = {
  app: "neversaved";
  v: 1;
  driveId: string;
  name: string;
  createdAt: number;
  encrypted: false;
  folders: Folder[];
};
export type Drive = { entity: any; title: string; manifestMsgId: number; manifest: Manifest };
export type FilePart = { msgId: number; index: number; size: number };
export type FileItem = {
  msgId: number;
  id: string;
  name: string;
  size: number;
  mime: string;
  folder: string | null;
  at: number;
  /** Urutan potongan file. File biasa punya satu part. */
  parts?: FilePart[];
};

export type ProgressControl = {
  onProgress?: (p: number) => void;
  waitIfPaused?: () => Promise<void>;
  cancelled?: () => boolean;
  retry?: number;
};

async function readManifest(entity: any): Promise<{ manifestMsgId: number; manifest: Manifest } | null> {
  const { Api } = await import("telegram");
  const msgs: any[] = await getClient().getMessages(entity, {
    limit: 5,
    filter: new Api.InputMessagesFilterPinned(),
  });
  for (const m of msgs) {
    if (typeof m.message === "string" && m.message.startsWith(MANIFEST)) {
      try {
        return { manifestMsgId: m.id, manifest: JSON.parse(m.message.slice(MANIFEST.length)) };
      } catch {}
    }
  }
  return null;
}

/** Temukan semua drive lama di akun ini (dipakai juga untuk pemulihan setelah instal ulang). */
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

export async function createDrive(name: string): Promise<Drive> {
  const c = getClient();
  const { Api } = await import("telegram");
  const clean = name.trim().slice(0, 60) || "Personal Drive";
  const title = TITLE_PREFIX + clean;
  const res: any = await c.invoke(
    new Api.channels.CreateChannel({
      title,
      about: "Neversaved drive v1. Jangan hapus pesan yang disematkan.",
      broadcast: true,
    })
  );
  const channel = res.chats[0];
  const manifest: Manifest = {
    app: "neversaved",
    v: 1,
    driveId: crypto.randomUUID(),
    name: clean,
    createdAt: Date.now(),
    encrypted: false,
    folders: [],
  };
  const sent: any = await c.sendMessage(channel, { message: MANIFEST + JSON.stringify(manifest) });
  await c.pinMessage(channel, sent.id, { notify: false });
  return { entity: channel, title, manifestMsgId: sent.id, manifest };
}

export async function saveManifest(drive: Drive, manifest: Manifest): Promise<void> {
  const text = MANIFEST + JSON.stringify(manifest);
  if (text.length > 3900) throw new Error("Daftar folder terlalu besar untuk manifest saat ini.");
  await getClient().editMessage(drive.entity, { message: drive.manifestMsgId, text });
}

export async function listFiles(drive: Drive): Promise<FileItem[]> {
  type Acc = {
    base: Omit<FileItem, "msgId" | "parts">;
    parts: FilePart[];
    expected: number;
  };
  const map = new Map<string, Acc>();
  const order: string[] = [];

  for await (const m of getClient().iterMessages(drive.entity, { limit: 3000 })) {
    const t: string | undefined = (m as any).message;
    if (!t || !t.startsWith(FILE) || !(m as any).media) continue;
    try {
      const j = JSON.parse(t.slice(FILE.length));
      const base = {
        id: String(j.id ?? m.id),
        name: String(j.name ?? "file"),
        size: Number(j.size) || 0,
        mime: String(j.mime ?? "application/octet-stream"),
        folder: j.folder ?? null,
        at: Number(j.at) || Date.now(),
      };
      const part = j.part && typeof j.part === "object" ? j.part : null;
      if (part) {
        const index = Number(part.i) || 0;
        const expected = Math.max(1, Number(part.n) || 1);
        let acc = map.get(base.id);
        if (!acc) {
          acc = { base, parts: [], expected };
          map.set(base.id, acc);
          order.push(base.id);
        } else {
          acc.expected = Math.max(acc.expected, expected);
        }
        acc.parts.push({
          msgId: m.id,
          index,
          size: Number(part.size) || 0,
        });
      } else {
        if (!map.has(base.id)) order.push(base.id);
        map.set(base.id, {
          base,
          parts: [{ msgId: m.id, index: 0, size: base.size }],
          expected: 1,
        });
      }
    } catch {}
  }

  const out: FileItem[] = [];
  for (const id of order) {
    const acc = map.get(id);
    if (!acc) continue;
    acc.parts.sort((a, b) => a.index - b.index);
    // Potongan yang belum lengkap (unggahan terputus) tidak ditampilkan.
    if (acc.parts.length !== acc.expected) continue;
    out.push({
      msgId: acc.parts[0]?.msgId ?? 0,
      ...acc.base,
      parts: acc.parts,
    });
  }
  return out;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitTurn(ctl: ProgressControl) {
  if (ctl.waitIfPaused) await ctl.waitIfPaused();
  if (ctl.cancelled?.()) throw new Error("Transfer dibatalkan.");
}

/**
 * Unggah byte apa adanya sebagai dokumen Telegram (bukan foto/video terkompresi).
 * Potongan diunggah berurutan supaya bisa dijeda di antara potongan.
 */
async function uploadBytesAsDocument(
  entity: any,
  data: Buffer,
  mime: string,
  fileName: string,
  caption: string,
  ctl: ProgressControl
): Promise<any> {
  const c = getClient();
  const { Api } = await import("telegram");
  const Helpers: any = await import("telegram/Helpers");
  const size = data.length;
  const fileId = Helpers.readBigIntFromBuffer(Helpers.generateRandomBytes(8), true, true);
  const isLarge = size > 10 * 1024 * 1024;
  const partSize = size > 10 * 1024 * 1024 ? 512 * 1024 : 128 * 1024;
  const partCount = Math.max(1, Math.ceil(size / partSize));
  const maxAttempts = Math.max(1, Math.floor(ctl.retry ?? 4));

  for (let i = 0; i < partCount; i++) {
    await waitTurn(ctl);
    const begin = i * partSize;
    const end = Math.min(size, begin + partSize);
    const bytes = Buffer.from(data.buffer, data.byteOffset + begin, end - begin);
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
  ctl: ProgressControl
): Promise<FileItem> {
  const c = getClient();
  const mime = guessMime(file.name, file.type);
  const total = file.size;
  const id = crypto.randomUUID();
  const at = Date.now();
  const partCount = total > SPLIT_THRESHOLD ? Math.max(2, Math.ceil(total / MAX_PART_BYTES)) : 1;
  const sentIds: number[] = [];
  const parts: FilePart[] = [];

  try {
    for (let i = 0; i < partCount; i++) {
      await waitTurn(ctl);
      const start = Math.floor((total * i) / partCount);
      const end = Math.floor((total * (i + 1)) / partCount);
      const chunk = Buffer.from(await file.slice(start, end).arrayBuffer());
      const meta: any = { id, name: file.name, size: total, mime, folder, at };
      if (partCount > 1) meta.part = { i, n: partCount, size: chunk.length };
      const caption = FILE + JSON.stringify(meta);
      if (caption.length > 1000) throw new Error("Nama file terlalu panjang.");
      const partCtl: ProgressControl = {
        waitIfPaused: ctl.waitIfPaused,
        cancelled: ctl.cancelled,
        retry: ctl.retry,
        onProgress: (p) => {
          if (total > 0) ctl.onProgress?.((start + p * (end - start)) / total);
          else ctl.onProgress?.(1);
        },
      };
      const sent = await uploadBytesAsDocument(drive.entity, chunk, mime, file.name, caption, partCtl);
      sentIds.push(sent.id);
      parts.push({ msgId: sent.id, index: i, size: chunk.length });
      ctl.onProgress?.(total > 0 ? end / total : 1);
    }
  } catch (e) {
    if (sentIds.length) {
      try {
        await c.deleteMessages(drive.entity, sentIds, { revoke: true });
      } catch {}
    }
    throw e;
  }

  return {
    msgId: parts[0].msgId,
    id,
    name: file.name,
    size: total,
    mime,
    folder,
    at,
    parts,
  };
}

/** Ambil seluruh byte file (menggabungkan part bila file dipecah) sebagai Blob. */
export async function fetchFileBlob(
  drive: Drive,
  item: FileItem,
  ctl: ProgressControl = {}
): Promise<Blob> {
  const c = getClient();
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
    const u8: Uint8Array = data instanceof Uint8Array ? data : new Uint8Array(data);
    buffers.push(u8);
    done += part.size || u8.length;
    if (total > 0) ctl.onProgress?.(Math.min(1, done / total));
  }

  const mime = guessMime(item.name, item.mime);
  return new Blob(buffers as BlobPart[], { type: mime });
}

export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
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
  const ids = item.parts?.length ? item.parts.map((p) => p.msgId) : [item.msgId];
  await getClient().deleteMessages(drive.entity, ids, { revoke: true });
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

    let seen = 0;
    let emitted = 0;
    for await (const raw of iter as any) {
      const chunk: Uint8Array = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
      const chunkStart = seen;
      const chunkEnd = seen + chunk.length; // eksklusif, relatif terhadap aligned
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
