"use client";
import { useState } from "react";
import { errMsg } from "@/lib/format";

export default function Unlock({
  onSubmit,
  onForget,
}: {
  onSubmit: (pass: string) => Promise<void>;
  onForget: () => void;
}) {
  const [pass, setPass] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function go(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      await onSubmit(pass);
    } catch (x) {
      setErr(errMsg(x));
      setBusy(false);
    }
  }

  return (
    <div className="screen">
      <form className="card glass" onSubmit={go}>
        <h1>Neversaved</h1>
        <p className="by">by Nevercry</p>
        <h2>Buka kunci</h2>
        <div className="field">
          <label htmlFor="pass">Kata sandi perangkat</label>
          <input id="pass" type="password" autoComplete="current-password" value={pass} onChange={(e) => setPass(e.target.value)} autoFocus />
        </div>
        {err && <p className="err">{err}</p>}
        <button className="btn" type="submit" disabled={busy || !pass}>
          {busy ? "Membuka..." : "Buka"}
        </button>
        <button
          type="button"
          className="btn ghost"
          onClick={() => {
            if (confirm("Hapus data login di browser ini? File di Telegram tidak terhapus.")) onForget();
          }}
        >
          Lupa kata sandi, hapus data perangkat
        </button>
      </form>
    </div>
  );
}
