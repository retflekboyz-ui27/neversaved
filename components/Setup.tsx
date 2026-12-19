"use client";
import { useState } from "react";
import { errMsg } from "@/lib/format";

export default function Setup({
  onSubmit,
}: {
  onSubmit: (apiId: number, apiHash: string, pass: string) => Promise<void>;
}) {
  const [apiId, setApiId] = useState("");
  const [apiHash, setApiHash] = useState("");
  const [pass, setPass] = useState("");
  const [pass2, setPass2] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function go(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    const id = Number(apiId.trim());
    if (!Number.isInteger(id) || id <= 0) return setErr("API ID harus berupa angka.");
    if (!/^[a-f0-9]{32}$/i.test(apiHash.trim())) return setErr("API Hash harus 32 karakter heksadesimal.");
    if (pass.length < 8) return setErr("Kata sandi perangkat minimal 8 karakter.");
    if (pass !== pass2) return setErr("Konfirmasi kata sandi tidak sama.");
    setBusy(true);
    try {
      await onSubmit(id, apiHash.trim(), pass);
    } catch (x) {
      setErr(errMsg(x));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="screen">
      <form className="card glass" onSubmit={go}>
        <h1>Neversaved</h1>
        <p className="by">by Nevercry</p>
        <h2>Hubungkan Telegram</h2>
        <p className="hint">
          Buat API ID dan API Hash milikmu di{" "}
          <a href="https://my.telegram.org" target="_blank" rel="noreferrer">
            my.telegram.org
          </a>{" "}
          (menu API development tools). Data ini disimpan terenkripsi di perangkat ini dan hanya dipakai untuk
          berbicara dengan Telegram.
        </p>
        <div className="field">
          <label htmlFor="apiId">API ID</label>
          <input id="apiId" type="text" inputMode="numeric" autoComplete="off" value={apiId} onChange={(e) => setApiId(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="apiHash">API Hash</label>
          <input id="apiHash" type="password" autoComplete="off" value={apiHash} onChange={(e) => setApiHash(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="pass">Kata sandi perangkat (untuk mengunci data di browser ini)</label>
          <input id="pass" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="pass2">Ulangi kata sandi</label>
          <input id="pass2" type="password" autoComplete="new-password" value={pass2} onChange={(e) => setPass2(e.target.value)} />
        </div>
        {err && <p className="err">{err}</p>}
        <button className="btn" type="submit" disabled={busy}>
          {busy ? "Menghubungkan..." : "Lanjut"}
        </button>
      </form>
    </div>
  );
}
