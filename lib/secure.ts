// Penyimpanan persisten lintas-restart untuk aplikasi Android (Capacitor).
// Di APK, MainActivity menyediakan bridge `NeversavedNative.secureGet/secureSet/secureRemove`
// yang menyimpan data di SharedPreferences terenkripsi AES-GCM dengan kunci
// Android Keystore (tidak bisa diekspor). Di web biasa fungsi ini tidak melakukan apa-apa,
// sehingga sesi tetap memakai sessionStorage seperti sebelumnya.

type NativeSecure = {
  secureGet?: (name: string) => string | null;
  secureSet?: (name: string, value: string) => boolean;
  secureRemove?: (name: string) => void;
};

function bridge(): Required<NativeSecure> | null {
  try {
    const n = (globalThis as any).NeversavedNative as NativeSecure | undefined;
    if (
      n &&
      typeof n.secureGet === "function" &&
      typeof n.secureSet === "function" &&
      typeof n.secureRemove === "function"
    ) {
      return n as Required<NativeSecure>;
    }
  } catch {}
  return null;
}

export function hasSecureStore(): boolean {
  return !!bridge();
}

export function secureGetItem(name: string): string | null {
  const b = bridge();
  if (!b) return null;
  try {
    const v = b.secureGet(name);
    return typeof v === "string" ? v : null;
  } catch {
    return null;
  }
}

export function secureSetItem(name: string, value: string): void {
  const b = bridge();
  if (!b) return;
  try {
    b.secureSet(name, value);
  } catch {}
}

export function secureRemoveItem(name: string): void {
  const b = bridge();
  if (!b) return;
  try {
    b.secureRemove(name);
  } catch {}
}
