"use client";
import { useEffect, useRef, useState } from "react";
import { errMsg } from "@/lib/format";
import { qrLogin, sendLoginCode, submitLoginCode, submitPassword } from "@/lib/tg";

type Mode = "phone" | "qr";
type Step = "phone" | "code" | "2fa";

export default function Login({
  apiId,
  apiHash,
  onDone,
  onReset,
}: {
  apiId: number;
  apiHash: string;
  onDone: () => Promise<void>;
  onReset: () => Promise<void>;
}) {
  const [mode, setMode] = useState<Mode>("phone");
  const [step, setStep] = useState<Step>("phone");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [pw, setPw] = useState("");
  const [hash, setHash] = useState("");
  const [viaApp, setViaApp] = useState(false);
  const [qrUrl, setQrUrl] = useState("");
  const [qrImg, setQrImg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const pwResolver = useRef<((p: string) => void) | null>(null);
  const qrStarted = useRef(false);

  async function finish() {
    try {
      await onDone();
    } catch (e) {
      setErr(errMsg(e));
      setBusy(false);
    }
  }

  async function sendPhone(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      const r = await sendLoginCode(apiId, apiHash, phone.replace(/\s+/g, ""));
      setHash(r.phoneCodeHash);
      setViaApp(r.viaApp);
      setStep("code");
    } catch (x) {
      setErr(errMsg(x));
    } finally {
      setBusy(false);
    }
  }

  async function sendCode(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      const r = await submitLoginCode(phone.replace(/\s+/g, ""), hash, code.trim());
      if (r === "2fa") {
        setStep("2fa");
        setBusy(false);
      } else {
        await finish();
      }
    } catch (x) {
      setErr(errMsg(x));
      setBusy(false);
    }
  }

  async function sendPw(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    if (pwResolver.current) {
      // alur QR: kirim kata sandi ke proses yang sedang menunggu
      const r = pwResolver.current;
      pwResolver.current = null;
      setBusy(true);
      r(pw);
      return;
    }
    setBusy(true);
    try {
      await submitPassword(apiId, apiHash, pw);
      await finish();
    } catch (x) {
      setErr(errMsg(x));
      setBusy(false);
    }
  }

  useEffect(() => {
    if (mode !== "qr" || qrStarted.current) return;
    qrStarted.current = true;
    let alive = true;
    (async () => {
      try {
        await qrLogin(
          apiId,
          apiHash,
          async (url) => {
            if (!alive) return;
            setQrUrl(url);
            const QR = (await import("qrcode")).default;
            const img = await QR.toDataURL(url, { margin: 1, width: 460, color: { dark: "#000000", light: "#ffffff" } });
            if (alive) setQrImg(img);
          },
          () =>
            new Promise<string>((resolve) => {
              setStep("2fa");
              setBusy(false);
              pwResolver.current = resolve;
            })
        );
        if (alive) await finish();
      } catch (x) {
        if (alive) {
          setErr(errMsg(x));
          qrStarted.current = false;
        }
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  async function cancelQr() {
    pwResolver.current = null;
    qrStarted.current = false;
    setQrUrl("");
    setQrImg("");
    setErr("");
    setStep("phone");
    setMode("phone");
    await onReset(); // sambungan baru karena proses QR tidak bisa dibatalkan di tengah jalan
  }

  return (
    <div className="screen">
      <div className="card glass">
        <h1>Neversaved</h1>
        <p className="by">by Nevercry</p>
        <h2>Masuk dengan Telegram</h2>

        {step !== "2fa" && (
          <div className="tabs" role="group" aria-label="Metode login">
            <button aria-pressed={mode === "phone"} disabled={mode === "qr"} onClick={() => setMode("phone")}>
              Nomor telepon
            </button>
            <button aria-pressed={mode === "qr"} disabled={busy || step === "code"} onClick={() => setMode("qr")}>
              Kode QR
            </button>
          </div>
        )}

        {mode === "phone" && step === "phone" && (
          <form onSubmit={sendPhone}>
            <div className="field">
              <label htmlFor="phone">Nomor telepon (format internasional)</label>
              <input id="phone" type="tel" placeholder="+62812xxxxxxx" value={phone} onChange={(e) => setPhone(e.target.value)} autoFocus />
            </div>
            {err && <p className="err">{err}</p>}
            <button className="btn" type="submit" disabled={busy || phone.length < 6}>
              {busy ? "Mengirim kode..." : "Kirim kode"}
            </button>
          </form>
        )}

        {mode === "phone" && step === "code" && (
          <form onSubmit={sendCode}>
            <p className="hint">
              {viaApp ? "Kode dikirim ke aplikasi Telegram di perangkat lain yang sedang masuk." : "Kode dikirim lewat SMS."}
            </p>
            <div className="field">
              <label htmlFor="code">Kode verifikasi</label>
              <input id="code" type="text" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
            </div>
            {err && <p className="err">{err}</p>}
            <button className="btn" type="submit" disabled={busy || code.length < 4}>
              {busy ? "Memeriksa..." : "Masuk"}
            </button>
            <button type="button" className="btn ghost" onClick={() => { setStep("phone"); setErr(""); setCode(""); }}>
              Ganti nomor
            </button>
          </form>
        )}

        {mode === "qr" && step !== "2fa" && (
          <div className="center">
            {qrImg ? (
              <div className="qrbox">
                <img src={qrImg} alt="Kode QR login Telegram" />
              </div>
            ) : (
              <p className="hint">Menyiapkan kode QR...</p>
            )}
            <p className="hint">
              Buka Telegram di ponsel lain, pilih Pengaturan, Perangkat, lalu Tautkan Perangkat Desktop dan pindai kode ini.
            </p>
            {qrUrl && (
              <a className="btn ghost" style={{ display: "block", textDecoration: "none" }} href={qrUrl}>
                Buka di aplikasi Telegram perangkat ini
              </a>
            )}
            {err && <p className="err">{err}</p>}
            <button className="btn ghost" type="button" onClick={cancelQr}>
              Batal
            </button>
          </div>
        )}

        {step === "2fa" && (
          <form onSubmit={sendPw}>
            <p className="hint">Akun ini memakai verifikasi dua langkah.</p>
            <div className="field">
              <label htmlFor="pw">Kata sandi Telegram</label>
              <input id="pw" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
            </div>
            {err && <p className="err">{err}</p>}
            <button className="btn" type="submit" disabled={busy || !pw}>
              {busy ? "Memeriksa..." : "Masuk"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
