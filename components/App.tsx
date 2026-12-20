"use client";
import { useEffect, useState } from "react";
import Setup from "./Setup";
import Unlock from "./Unlock";
import Login from "./Login";
import Dashboard from "./Dashboard";
import {
  clearSessionCache,
  hasVault,
  loadSessionCache,
  openVault,
  saveSessionCache,
  saveVault,
  wipeVault,
} from "@/lib/vault";
import {
  authState,
  createClient,
  currentName,
  dropClient,
  exportSession,
  getClient,
  logOut,
} from "@/lib/tg";
import { clearThumbs } from "@/lib/thumbs";
import { clearAllDriveKeys } from "@/lib/crypto";

type Phase = "boot" | "setup" | "unlock" | "login" | "ready";
type Cred = { apiId: number; apiHash: string; pass: string };

export default function App() {
  const [phase, setPhase] = useState<Phase>("boot");
  const [cred, setCred] = useState<Cred | null>(null);
  const [me, setMe] = useState("");

  useEffect(() => {
    let dead = false;
    (async () => {
      if (!hasVault()) {
        if (!dead) setPhase("setup");
        return;
      }
      const cached = loadSessionCache();
      if (!cached) {
        if (!dead) setPhase("unlock");
        return;
      }
      try {
        await createClient(cached.apiId, cached.apiHash, cached.session);
        const state = await authState();
        if (dead) return;
        setCred({ apiId: cached.apiId, apiHash: cached.apiHash, pass: cached.pass });
        if (state === "ok") {
          setMe(await currentName());
          if (!dead) setPhase("ready");
          return;
        }
        if (state === "invalid") {
          clearSessionCache();
          setPhase("login");
          return;
        }
      } catch {}
      if (!dead) setPhase("unlock");
    })();
    return () => {
      dead = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function enter(name?: string) {
    setMe(name ?? (await currentName()));
    setPhase("ready");
  }

  async function startFresh(apiId: number, apiHash: string, pass: string) {
    clearSessionCache();
    await createClient(apiId, apiHash);
    setCred({ apiId, apiHash, pass });
    setPhase("login");
  }

  async function unlock(pass: string) {
    const v = await openVault(pass);
    setCred({ apiId: v.apiId, apiHash: v.apiHash, pass });
    if (!v.session) {
      setPhase("login");
      return;
    }
    try {
      await createClient(v.apiId, v.apiHash, v.session);
    } catch {
      throw new Error("Tidak dapat terhubung ke Telegram. Periksa koneksi internet lalu coba lagi.");
    }
    const state = await authState();
    if (state === "ok") {
      saveSessionCache({ apiId: v.apiId, apiHash: v.apiHash, session: v.session, pass });
      await enter();
      return;
    }
    if (state === "invalid") {
      setPhase("login");
      return;
    }
    throw new Error("Tidak dapat memeriksa sesi Telegram. Periksa koneksi internet lalu coba lagi.");
  }

  async function loginDone() {
    if (!cred) throw new Error("Data setup hilang. Muat ulang halaman.");
    const name = await currentName();
    const session = exportSession(getClient());
    await saveVault(cred.pass, {
      apiId: cred.apiId,
      apiHash: cred.apiHash,
      session,
    });
    saveSessionCache({
      apiId: cred.apiId,
      apiHash: cred.apiHash,
      session,
      pass: cred.pass,
    });
    setMe(name);
    setPhase("ready");
  }

  async function resetClient() {
    if (cred) await createClient(cred.apiId, cred.apiHash);
  }

  async function logout() {
    const sessionEnd = logOut();
    clearSessionCache();
    clearAllDriveKeys();
    clearThumbs();
    wipeVault();
    setCred(null);
    setMe("");
    setPhase("setup");
    void sessionEnd;
  }

  function forget() {
    clearSessionCache();
    clearAllDriveKeys();
    wipeVault();
    dropClient();
    clearThumbs();
    setMe("");
    setPhase("setup");
  }

  if (phase === "boot") {
    return (
      <div className="screen">
        <div className="card glass center">
          <h1>Neversaved</h1>
          <p className="by">by Nevercry</p>
          <p className="hint">Memeriksa sesi...</p>
        </div>
      </div>
    );
  }
  if (phase === "setup") return <Setup onSubmit={startFresh} />;
  if (phase === "unlock") return <Unlock onSubmit={unlock} onForget={forget} />;
  if (phase === "login" && cred)
    return <Login apiId={cred.apiId} apiHash={cred.apiHash} onDone={loginDone} onReset={resetClient} />;
  if (phase === "ready") return <Dashboard meName={me} onLogout={() => void logout()} />;
  return null;
}
