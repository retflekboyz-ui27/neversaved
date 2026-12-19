export function fmtBytes(n: number): string {
  if (!isFinite(n) || n <= 0) return "0 B";
  if (n < 1024) return n + " B";
  const units = ["KB", "MB", "GB", "TB"];
  let v = n;
  let i = -1;
  do {
    v /= 1024;
    i++;
  } while (v >= 1024 && i < units.length - 1);
  return v.toLocaleString("id-ID", { maximumFractionDigits: v >= 100 ? 0 : 1 }) + " " + units[i];
}

export function fmtDate(ts: number): string {
  return new Date(ts).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
}

export type FileKind = "image" | "video" | "audio" | "other";

const EXT_MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  avif: "image/avif",
  heic: "image/heic",
  heif: "image/heif",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mkv: "video/x-matroska",
  mov: "video/quicktime",
  avi: "video/x-msvideo",
  "3gp": "video/3gpp",
  ts: "video/mp2t",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  flac: "audio/flac",
  amr: "audio/amr",
  wma: "audio/x-ms-wma",
  pdf: "application/pdf",
  txt: "text/plain",
  json: "application/json",
  zip: "application/zip",
};

/** MIME dari metadata, atau tebak dari ekstensi kalau kosong / octet-stream. */
export function guessMime(name: string, mime?: string): string {
  const ext = (name.split(".").pop() || "").toLowerCase();
  const byExt = EXT_MIME[ext];
  if (mime && mime !== "application/octet-stream" && mime !== "binary/octet-stream") return mime;
  return byExt || mime || "application/octet-stream";
}

export function fileKind(name: string, mime?: string): FileKind {
  const m = guessMime(name, mime);
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  return "other";
}

const MAP: Record<string, string> = {
  PHONE_NUMBER_INVALID: "Nomor telepon tidak valid. Pakai format internasional, contoh +62812xxxxxxx.",
  PHONE_CODE_INVALID: "Kode verifikasi salah.",
  PHONE_CODE_EXPIRED: "Kode kedaluwarsa. Minta kode baru.",
  PASSWORD_HASH_INVALID: "Kata sandi verifikasi dua langkah salah.",
  API_ID_INVALID: "API ID atau API Hash ditolak Telegram.",
  PHONE_NUMBER_BANNED: "Nomor ini diblokir oleh Telegram.",
  SESSION_REVOKED: "Sesi dicabut. Silakan login ulang.",
  AUTH_KEY_UNREGISTERED: "Sesi tidak berlaku lagi. Silakan login ulang.",
};

export function errMsg(e: any): string {
  if (e && typeof e.seconds === "number") return `Terlalu banyak percobaan. Tunggu ${e.seconds} detik.`;
  const raw: string = e?.errorMessage || e?.message || String(e);
  if (MAP[raw]) return MAP[raw];
  if (/FLOOD/.test(raw)) return "Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.";
  return raw;
}
