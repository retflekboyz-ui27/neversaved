// Brankas lokal: API ID, API Hash, dan sesi Telegram dienkripsi AES-256-GCM
// dengan kunci dari kata sandi perangkat (PBKDF2-SHA256). Tidak pernah keluar dari browser.

import { secureGetItem, secureRemoveItem, secureSetItem } from "./secure";

const KEY = "ns.vault.v1";
const ITER = 600_000;
const enc = new TextEncoder();
const dec = new TextDecoder();

export type VaultData = { apiId: number; apiHash: string; session: string };

const SESSION_KEY = "ns.session.v1";

type CachedSession = VaultData & { pass: string };

function parseSession(raw: string | null): CachedSession | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw);
    if (
      typeof j?.apiId !== "number" ||
      typeof j?.apiHash !== "string" ||
      typeof j?.session !== "string" ||
      typeof j?.pass !== "string"
    ) {
      return null;
    }
    return { apiId: j.apiId, apiHash: j.apiHash, session: j.session, pass: j.pass };
  } catch {
    return null;
  }
}

/**
 * Simpan sesi terdekripsi agar refresh tidak perlu kata sandi.
 * Di web: sessionStorage (hilang saat tab ditutup).
 * Di APK: juga disimpan ke secure store Android (Keystore AES-GCM) supaya
 * membuka ulang aplikasi tidak meminta kata sandi perangkat lagi.
 */
export function saveSessionCache(data: CachedSession): void {
  const raw = JSON.stringify(data);
  try {
    sessionStorage.setItem(SESSION_KEY, raw);
  } catch {}
  secureSetItem(SESSION_KEY, raw);
}

export function loadSessionCache(): CachedSession | null {
  try {
    const fromSession = parseSession(sessionStorage.getItem(SESSION_KEY));
    if (fromSession) return fromSession;
  } catch {}
  const fromSecure = parseSession(secureGetItem(SESSION_KEY));
  if (fromSecure) {
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(fromSecure));
    } catch {}
  }
  return fromSecure;
}

export function clearSessionCache(): void {
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {}
  secureRemoveItem(SESSION_KEY);
}

function b64(u: Uint8Array): string {
  let s = "";
  for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s);
}
function unb64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveKey(pass: string, salt: Uint8Array, iter: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", enc.encode(pass), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: iter, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export function hasVault(): boolean {
  try {
    return !!localStorage.getItem(KEY);
  } catch {
    return false;
  }
}

export async function saveVault(pass: string, data: VaultData): Promise<void> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(pass, salt, ITER);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, enc.encode(JSON.stringify(data)))
  );
  localStorage.setItem(KEY, JSON.stringify({ v: 1, iter: ITER, salt: b64(salt), iv: b64(iv), ct: b64(ct) }));
}

export async function openVault(pass: string): Promise<VaultData> {
  const raw = localStorage.getItem(KEY);
  if (!raw) throw new Error("Brankas tidak ditemukan.");
  const j = JSON.parse(raw);
  const key = await deriveKey(pass, unb64(j.salt), j.iter);
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(j.iv) as BufferSource }, key, unb64(j.ct) as BufferSource);
    return JSON.parse(dec.decode(pt));
  } catch {
    throw new Error("Kata sandi perangkat salah.");
  }
}

export function wipeVault(): void {
  localStorage.removeItem(KEY);
}
