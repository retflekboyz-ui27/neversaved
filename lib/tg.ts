import type { TelegramClient } from "telegram";

let client: TelegramClient | null = null;

export async function dropClient(): Promise<void> {
  try {
    await client?.disconnect();
  } catch {}
  client = null;
}

export async function createClient(
  apiId: number,
  apiHash: string,
  session = ""
): Promise<TelegramClient> {
  await dropClient();
  const { TelegramClient } = await import("telegram");
  const { StringSession } = await import("telegram/sessions");
  const c = new TelegramClient(new StringSession(session), apiId, apiHash, {
    connectionRetries: 5,
    useWSS: true,
    deviceModel: "Neversaved Web",
    appVersion: "0.1.0",
  });
  c.setLogLevel("none" as any); // jangan tulis apa pun ke console
  client = c;
  try {
    await c.connect();
  } catch (e) {
    if (client === c) client = null;
    try {
      await c.disconnect();
    } catch {}
    throw e;
  }
  return c;
}

export function getClient(): TelegramClient {
  if (!client) throw new Error("Belum terhubung ke Telegram.");
  return client;
}

/** Coba sambungkan lagi klien yang sudah ada (dipakai saat koneksi kembali online). */
export async function reconnectClient(timeoutMs = 7000): Promise<boolean> {
  const c = client;
  if (!c) return false;
  try {
    const p = c.connect();
    p.catch(() => {});
    const res = await Promise.race([
      p,
      new Promise<false>((resolve) => setTimeout(() => resolve(false), timeoutMs)),
    ]);
    return res !== false;
  } catch {
    return false;
  }
}

export type AuthState = "ok" | "invalid" | "offline";

/** Bedakan sesi yang dicabut dari tidak adanya jaringan. */
export async function authState(timeoutMs = 5000): Promise<AuthState> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "offline";
  try {
    const { Api } = await import("telegram");
    const req = getClient().invoke(new Api.updates.GetState() as any);
    req.catch(() => {});
    const res = await Promise.race([
      req.then(() => "ok" as const),
      new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), timeoutMs)),
    ]);
    if (res === "ok") return "ok";
    return "offline";
  } catch (e: any) {
    const msg = String(e?.errorMessage || e?.message || e);
    if (/AUTH_KEY|SESSION_(REVOKED|EXPIRED|REVOKED)|USER_DEACTIVATED|SESSION_REVOKED/i.test(msg)) return "invalid";
    return "offline";
  }
}

export function exportSession(c: TelegramClient): string {
  return (c.session as any).save() as string;
}

export async function sendLoginCode(apiId: number, apiHash: string, phone: string) {
  const r: any = await getClient().sendCode({ apiId, apiHash }, phone);
  return { phoneCodeHash: r.phoneCodeHash as string, viaApp: !!r.isCodeViaApp };
}

/** "ok" = berhasil masuk, "2fa" = perlu kata sandi verifikasi dua langkah */
export async function submitLoginCode(phone: string, phoneCodeHash: string, phoneCode: string): Promise<"ok" | "2fa"> {
  const { Api } = await import("telegram");
  try {
    const r: any = await getClient().invoke(new Api.auth.SignIn({ phoneNumber: phone, phoneCodeHash, phoneCode }));
    if (r?.className === "auth.AuthorizationSignUpRequired") {
      throw new Error("Nomor ini belum terdaftar di Telegram. Daftar dulu lewat aplikasi Telegram.");
    }
    return "ok";
  } catch (e: any) {
    if (e?.errorMessage === "SESSION_PASSWORD_NEEDED") return "2fa";
    throw e;
  }
}

export async function submitPassword(apiId: number, apiHash: string, password: string): Promise<void> {
  let last: any = null;
  try {
    await getClient().signInWithPassword(
      { apiId, apiHash },
      {
        password: async () => password,
        onError: async (e: any) => {
          last = e;
          return true; // berhenti, jangan ulang otomatis
        },
      }
    );
  } catch (e) {
    throw last ?? e;
  }
}

export async function qrLogin(
  apiId: number,
  apiHash: string,
  onQr: (url: string) => void,
  askPassword: (hint?: string) => Promise<string>
): Promise<void> {
  let last: any = null;
  try {
    await getClient().signInUserWithQrCode(
      { apiId, apiHash },
      {
        qrCode: async (code: { token: Buffer }) => {
          const b64 = code.token.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
          onQr("tg://login?token=" + b64);
        },
        password: askPassword,
        onError: async (e: any) => {
          last = e;
          return true;
        },
      }
    );
  } catch (e) {
    throw last ?? e;
  }
}

export async function currentName(): Promise<string> {
  const u: any = await getClient().getMe();
  return u?.firstName || u?.username || "Pengguna";
}

export async function isAuthorized(): Promise<boolean> {
  return await getClient().checkAuthorization();
}

export async function logOut(): Promise<void> {
  const c = client;
  if (!c) return;
  try {
    const { Api } = await import("telegram");
    await Promise.race([
      c.invoke(new Api.auth.LogOut() as any),
      new Promise((_, reject) => setTimeout(() => reject(new Error("TIMEOUT_LOGOUT")), 2500)),
    ]);
  } catch {}
  try {
    await c.disconnect();
  } catch {}
  if (client === c) client = null;
}
