// Enkripsi Neversaved (Tahap 4).
// - Kunci utama (master key) acak 256-bit per drive.
// - Kunci utama dibungkus (wrap) AES-256-GCM dengan kunci turunan PBKDF2-SHA256
//   dari kata sandi enkripsi dan dari kode pemulihan.
// - Metadata (nama drive, folder, nama file, mime, status) dienkripsi AES-256-GCM.
// - Isi file dienkripsi AES-256-CTR per potongan (counter acak 16 byte per part)
//   supaya streaming / Range request tetap bisa mendekripsi sebagian tanpa
//   mengunduh seluruh file.
//
// WebCrypto mengikat satu CryptoKey ke satu algoritma. Kunci drive yang dipegang
// modul ini adalah kunci "AES-CTR" (extractable). Untuk operasi GCM, kunci yang
// sama diimpor ulang sebagai AES-GCM dan di-cache di WeakMap.

import { secureGetItem, secureRemoveItem, secureSetItem } from "./secure";

const enc = new TextEncoder();
const dec = new TextDecoder();
const ITER = 310_000;
const KEY_CACHE = "ns.drivekeys.v1";

export type WrappedKey = { iv: string; ct: string };
export type CryptoInfo = {
  v: 1;
  salt: string;
  iter: number;
  pass: WrappedKey;
  recovery: WrappedKey;
};

export function b64(u: Uint8Array): string {
  let s = "";
  for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s);
}

export function unb64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomBytes(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n));
}

/** Kode pemulihan: NS-XXXX-XXXX-XXXX-XXXX-XXXX (tanpa karakter ambigu). */
export function generateRecoveryCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(20);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    if (i > 0 && i % 4 === 0) out += "-";
    out += alphabet[bytes[i] % alphabet.length];
  }
  return "NS-" + out;
}

function normalizeSecret(secret: string): string {
  return secret.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
}

function importCtr(raw: ArrayBuffer | Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", raw as BufferSource, { name: "AES-CTR" }, true, [
    "encrypt",
    "decrypt",
  ]);
}

const gcmCache = new WeakMap<CryptoKey, Promise<CryptoKey>>();

function gcmOf(key: CryptoKey): Promise<CryptoKey> {
  let k = gcmCache.get(key);
  if (!k) {
    k = crypto.subtle.exportKey("raw", key).then((raw) =>
      crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"])
    );
    gcmCache.set(key, k);
  }
  return k;
}

async function deriveKek(secret: string, salt: Uint8Array, iter: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", enc.encode(normalizeSecret(secret)), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: iter, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

async function wrapRaw(raw: Uint8Array, kek: CryptoKey): Promise<WrappedKey> {
  const iv = randomBytes(12);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, kek, raw as BufferSource)
  );
  return { iv: b64(iv), ct: b64(ct) };
}

async function unwrapRaw(wrapped: WrappedKey, kek: CryptoKey): Promise<Uint8Array | null> {
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(wrapped.iv) as BufferSource },
      kek,
      unb64(wrapped.ct) as BufferSource
    );
    return new Uint8Array(pt);
  } catch {
    return null;
  }
}

/** Buat kunci drive acak + bungkus dengan kata sandi enkripsi dan kode pemulihan. */
export async function createCrypto(
  pass: string,
  recovery: string
): Promise<{ info: CryptoInfo; key: CryptoKey }> {
  const raw = randomBytes(32);
  const salt = randomBytes(16);
  const passKek = await deriveKek(pass, salt, ITER);
  const recKek = await deriveKek(recovery, salt, ITER);
  const info: CryptoInfo = {
    v: 1,
    salt: b64(salt),
    iter: ITER,
    pass: await wrapRaw(raw, passKek),
    recovery: await wrapRaw(raw, recKek),
  };
  return { info, key: await importCtr(raw) };
}

/** Buka bungkus kunci dengan kata sandi enkripsi atau kode pemulihan. */
export async function unwrapWithSecret(info: CryptoInfo, secret: string): Promise<CryptoKey | null> {
  if (!secret.trim()) return null;
  const salt = unb64(info.salt);
  const kek = await deriveKek(secret, salt, info.iter);
  for (const wrapped of [info.pass, info.recovery]) {
    const raw = await unwrapRaw(wrapped, kek);
    if (raw) return importCtr(raw);
  }
  return null;
}

export async function rewrapRecovery(
  info: CryptoInfo,
  key: CryptoKey,
  recovery: string
): Promise<CryptoInfo> {
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  const salt = unb64(info.salt);
  const kek = await deriveKek(recovery, salt, info.iter);
  return { ...info, recovery: await wrapRaw(raw, kek) };
}

// --- Metadata (AES-GCM) ---

export async function encryptText(key: CryptoKey, text: string): Promise<WrappedKey> {
  const iv = randomBytes(12);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: iv as BufferSource },
      await gcmOf(key),
      enc.encode(text)
    )
  );
  return { iv: b64(iv), ct: b64(ct) };
}

export async function decryptText(key: CryptoKey, wrapped: WrappedKey): Promise<string> {
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(wrapped.iv) as BufferSource },
    await gcmOf(key),
    unb64(wrapped.ct) as BufferSource
  );
  return dec.decode(pt);
}

// --- Isi file (AES-CTR, random access) ---

function addCounter(iv: Uint8Array, blocks: number): Uint8Array {
  const out = new Uint8Array(iv);
  let carry = Math.max(0, Math.floor(blocks));
  for (let i = out.length - 1; i >= 0 && carry > 0; i--) {
    const sum = out[i] + (carry & 0xff);
    out[i] = sum & 0xff;
    carry = Math.floor(carry / 256) + (sum > 255 ? 1 : 0);
  }
  return out;
}

async function ctrXor(
  key: CryptoKey,
  iv: Uint8Array,
  offsetBytes: number,
  data: Uint8Array,
  encrypt: boolean
): Promise<Uint8Array> {
  if (iv.length !== 16) throw new Error("IV enkripsi tidak valid.");
  if (!data.length) return new Uint8Array(0);
  const off = Math.max(0, Math.floor(offsetBytes));
  const counter = addCounter(iv, Math.floor(off / 16));
  const skip = off % 16;
  const alg = { name: "AES-CTR", counter: counter as BufferSource, length: 128 };
  const op = encrypt ? "encrypt" : "decrypt";
  if (skip === 0) {
    return new Uint8Array(await crypto.subtle[op](alg, key, data as BufferSource));
  }
  const padded = new Uint8Array(skip + data.length);
  padded.set(data, skip);
  const out = new Uint8Array(await crypto.subtle[op](alg, key, padded as BufferSource));
  return out.slice(skip);
}

export function encryptCtr(
  key: CryptoKey,
  iv: Uint8Array,
  offsetBytes: number,
  data: Uint8Array
): Promise<Uint8Array> {
  return ctrXor(key, iv, offsetBytes, data, true);
}

export function decryptCtr(
  key: CryptoKey,
  iv: Uint8Array,
  offsetBytes: number,
  data: Uint8Array
): Promise<Uint8Array> {
  return ctrXor(key, iv, offsetBytes, data, false);
}

// --- Cache kunci drive (sesi + penyimpanan aman Android) ---
// Di web: sessionStorage, hilang saat tab ditutup.
// Di APK: juga ditulis ke secure store Android (Keystore AES-GCM) sehingga
// drive tidak perlu dibuka kuncinya lagi setiap kali aplikasi dibuka.
// Tombol "Kunci" di Pengaturan atau keluar akun menghapus cache ini.

const memKeys = new Map<string, CryptoKey>();

function parseMap(raw: string | null): Record<string, string> | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw);
    return j && typeof j === "object" ? j : null;
  } catch {
    return null;
  }
}

function readSessionMap(): Record<string, string> | null {
  try {
    return parseMap(sessionStorage.getItem(KEY_CACHE));
  } catch {
    return null;
  }
}

function readCacheMap(): Record<string, string> {
  const fromSession = readSessionMap();
  if (fromSession && Object.keys(fromSession).length > 0) return fromSession;
  const fromSecure = parseMap(secureGetItem(KEY_CACHE));
  if (fromSecure) {
    try {
      sessionStorage.setItem(KEY_CACHE, JSON.stringify(fromSecure));
    } catch {}
    return fromSecure;
  }
  return fromSession ?? {};
}

function writeCacheMap(map: Record<string, string>): void {
  const raw = JSON.stringify(map);
  try {
    sessionStorage.setItem(KEY_CACHE, raw);
  } catch {}
  secureSetItem(KEY_CACHE, raw);
}

export async function cacheDriveKey(driveId: string, key: CryptoKey): Promise<void> {
  memKeys.set(driveId, key);
  try {
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
    const map = readCacheMap();
    map[driveId] = b64(raw);
    writeCacheMap(map);
  } catch {}
}

export async function getCachedDriveKey(driveId: string): Promise<CryptoKey | null> {
  const mem = memKeys.get(driveId);
  if (mem) return mem;
  const raw = readCacheMap()[driveId];
  if (!raw) return null;
  try {
    const key = await importCtr(unb64(raw));
    memKeys.set(driveId, key);
    return key;
  } catch {
    return null;
  }
}

export function clearCachedDriveKey(driveId: string): void {
  memKeys.delete(driveId);
  const map = readCacheMap();
  delete map[driveId];
  writeCacheMap(map);
}

export function clearAllDriveKeys(): void {
  memKeys.clear();
  try {
    sessionStorage.removeItem(KEY_CACHE);
  } catch {}
  secureRemoveItem(KEY_CACHE);
}
