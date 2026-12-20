"use client";
import { useEffect, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import type { Drive } from "@/lib/drive";
import { fmtBytes } from "@/lib/format";
import type { Settings } from "@/lib/settings";
import {
  getNativePrivacyState,
  setNativeAppLock,
  setNativeScreenSecure,
  setNativeThumbEncryption,
  type NativePrivacyState,
} from "@/lib/native";
import {
  IconBack,
  IconBell,
  IconChevronRight,
  IconCloud,
  IconDatabase,
  IconFile,
  IconFolder,
  IconGallery,
  IconGrid,
  IconInfo,
  IconList,
  IconLock,
  IconLogout,
  IconPalette,
  IconPause,
  IconPlay,
  IconPlayCircle,
  IconRefresh,
  IconSettings,
  IconShield,
  IconSliders,
  IconTransfer,
  IconTrash,
  IconUser,
  IconWifi,
} from "./icons";

export type TransferView = {
  id: string;
  name: string;
  kind: "up" | "down" | "share";
  size: number;
  progress: number;
  state: "run" | "paused" | "done" | "error" | "dup";
  error?: string;
  speed: number;
};

type Page =
  | "root"
  | "akun"
  | "cadangan"
  | "penyimpanan"
  | "penampilan"
  | "pemutaran"
  | "notifikasi"
  | "keamanan"
  | "izin"
  | "lanjutan"
  | "transfer"
  | "tentang";

type Props = {
  meName: string;
  settings: Settings;
  onChange: (patch: Partial<Settings>) => void;
  drives: Drive[];
  drive?: Drive;
  fileCount: number;
  totalSize: number;
  transfers: TransferView[];
  thumbInfo: { count: number; bytes: number };
  storageInfo: { usage: number; quota: number } | null;
  notifyPermission: NotificationPermission | "unsupported";
  onLogout: () => void;
  onRebuild: () => void;
  onManageDrives: () => void;
  onBackupFiles: () => void;
  onBackupFolder: () => void;
  onClearThumbs: () => void;
  onClearCache: () => void;
  onRequestNotifications: () => void;
  onPauseTransfer: (id: string) => void;
  onResumeTransfer: (id: string) => void;
  onOpenTrash: () => void;
  onOpenArchive: () => void;
  onLockDrive: () => void;
  onNewRecovery: () => void;
  backRef?: { current: (() => boolean) | null };
};

function Toggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="switch"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  );
}

function Row({
  icon,
  title,
  desc,
  right,
  onClick,
  danger,
  chevron,
  disabled,
}: {
  icon: ReactNode;
  title: string;
  desc?: string;
  right?: ReactNode;
  onClick?: () => void;
  danger?: boolean;
  chevron?: boolean;
  disabled?: boolean;
}) {
  const body = (
    <>
      <span className="set-ico">{icon}</span>
      <span className="set-body">
        <b className={danger ? "danger" : undefined}>{title}</b>
        {desc && <small>{desc}</small>}
      </span>
      {right}
      {chevron && <IconChevronRight />}
    </>
  );
  if (onClick) {
    return (
      <button type="button" className="set-row" onClick={onClick} disabled={disabled}>
        {body}
      </button>
    );
  }
  return <div className={`set-row${disabled ? " is-disabled" : ""}`}>{body}</div>;
}

function SliderRow({
  icon,
  title,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  icon: ReactNode;
  title: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (v: number) => void;
}) {
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <div className="set-row set-row-slider">
      <span className="set-ico">{icon}</span>
      <div className="set-body">
        <div className="set-line">
          <b>{title}</b>
          <span className="set-value">{display}</span>
        </div>
        <input
          className="range"
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          aria-label={title}
          style={{ "--pct": `${pct}%` } as CSSProperties}
          onChange={(e) => onChange(Number(e.target.value))}
        />
      </div>
    </div>
  );
}

function Group({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <section className="set-group">
      {label && <p className="set-group-label">{label}</p>}
      <div className="set-card">{children}</div>
    </section>
  );
}

function SubHead({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <div className="set-head">
      <button type="button" className="set-back" aria-label="Kembali" onClick={onBack}>
        <IconBack />
      </button>
      <h1>{title}</h1>
    </div>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "NS";
  return (parts[0][0] + (parts[1]?.[0] || "")).toUpperCase();
}

function transferLabel(kind: TransferView["kind"]): string {
  if (kind === "up") return "Unggah";
  if (kind === "share") return "Berbagi";
  return "Unduh";
}

const TITLES: Record<Exclude<Page, "root">, string> = {
  akun: "Akun",
  cadangan: "Cadangan",
  penyimpanan: "Penyimpanan",
  penampilan: "Penampilan",
  pemutaran: "Pemutaran",
  notifikasi: "Notifikasi",
  keamanan: "Keamanan",
  izin: "Izin",
  lanjutan: "Lanjutan",
  transfer: "Riwayat transfer",
  tentang: "Tentang",
};

export default function SettingsView({
  meName,
  settings,
  onChange,
  drives,
  drive,
  fileCount,
  totalSize,
  transfers,
  thumbInfo,
  storageInfo,
  notifyPermission,
  onLogout,
  onRebuild,
  onManageDrives,
  onBackupFiles,
  onBackupFolder,
  onClearThumbs,
  onClearCache,
  onRequestNotifications,
  onPauseTransfer,
  onResumeTransfer,
  onOpenTrash,
  onOpenArchive,
  onLockDrive,
  onNewRecovery,
  backRef,
}: Props) {
  const [page, setPage] = useState<Page>("root");
  const [privacy, setPrivacy] = useState<NativePrivacyState>(() => getNativePrivacyState());
  const back = () => setPage("root");

  useEffect(() => {
    if (page === "keamanan") setPrivacy(getNativePrivacyState());
  }, [page]);

  if (backRef) {
    backRef.current = () => {
      if (page === "root") return false;
      if (page === "transfer") setPage("lanjutan");
      else setPage("root");
      return true;
    };
  }
  useEffect(() => {
    return () => {
      if (backRef) backRef.current = null;
    };
  }, [backRef]);

  if (page === "root") {
    return (
      <div className="settings">
        <h1 className="set-title">Pengaturan</h1>

        <Group>
          <Row icon={<IconUser />} title="Akun" desc="Drive, indeks, keluar" chevron onClick={() => setPage("akun")} />
          <Row icon={<IconCloud />} title="Cadangan" desc="Folder, jadwal, aturan" chevron onClick={() => setPage("cadangan")} />
          <Row icon={<IconDatabase />} title="Penyimpanan" desc="Unduhan, cache, sampah" chevron onClick={() => setPage("penyimpanan")} />
        </Group>

        <Group>
          <Row icon={<IconPalette />} title="Penampilan" desc="Tema, kisi, tata letak" chevron onClick={() => setPage("penampilan")} />
          <Row icon={<IconPlayCircle />} title="Pemutaran" desc="Streaming, lanjutkan pemutaran" chevron onClick={() => setPage("pemutaran")} />
          <Row icon={<IconBell />} title="Notifikasi" desc="Hasil cadangan dan kegagalan" chevron onClick={() => setPage("notifikasi")} />
        </Group>

        <Group>
          <Row icon={<IconLock />} title="Keamanan" desc="Privasi, enkripsi" chevron onClick={() => setPage("keamanan")} />
          <Row icon={<IconShield />} title="Izin" desc="Penyimpanan, notifikasi, baterai" chevron onClick={() => setPage("izin")} />
          <Row icon={<IconSliders />} title="Lanjutan" desc="Proxy, transfer, debug" chevron onClick={() => setPage("lanjutan")} />
        </Group>

        <Group>
          <Row icon={<IconInfo />} title="Tentang" desc="Versi, tautan, dan pembaruan" chevron onClick={() => setPage("tentang")} />
        </Group>
      </div>
    );
  }

  const title = TITLES[page];

  if (page === "akun") {
    return (
      <div className="settings">
        <SubHead title={title} onBack={back} />
        <div className="account-hero">
          <span className="account-avatar">{initials(meName)}</span>
          <b>{meName || "Pengguna"}</b>
          <small>Terhubung · {drives.length} drive · {fileCount} file</small>
        </div>
        <Group>
          <Row
            icon={<IconRefresh />}
            title="Bangun ulang indeks dari Telegram"
            desc="Muat ulang daftar file dari channel penyimpanan"
            chevron
            onClick={onRebuild}
          />
          <Row
            icon={<IconDatabase />}
            title="Channel penyimpanan"
            desc={`${drive?.manifest.name || "Belum ada drive"} · ${fmtBytes(totalSize)}`}
            chevron
            onClick={onManageDrives}
          />
          <Row
            icon={<IconLogout />}
            title="Keluar akun"
            desc="Hapus sesi dan kredensial API yang tersimpan"
            danger
            chevron
            onClick={() => {
              if (confirm("Keluar dan hapus data login dari perangkat ini? File di Telegram tidak terhapus.")) onLogout();
            }}
          />
        </Group>
      </div>
    );
  }

  if (page === "cadangan") {
    return (
      <div className="settings">
        <SubHead title={title} onBack={back} />
        <Group label="Jadwal">
          <Row
            icon={<IconCloud />}
            title="Pencadangan otomatis"
            desc="Belum tersedia di versi web. Gunakan pencadangan manual di bawah."
            right={<Toggle checked={false} disabled onChange={() => {}} label="Pencadangan otomatis" />}
          />
        </Group>
        <Group label="Aturan">
          <Row
            icon={<IconWifi />}
            title="Cadangkan hanya melalui Wi-Fi"
            desc="Berlaku juga untuk unggahan, unduhan, dan berbagi."
            right={<Toggle checked={settings.wifiOnly} onChange={(v) => onChange({ wifiOnly: v })} label="Hanya Wi-Fi" />}
          />
          <Row
            icon={<IconDatabase />}
            title="Hapus salinan lokal setelah dicadangkan"
            desc="Neversaved tidak membuat salinan file di perangkat."
            right={<Toggle checked={false} disabled onChange={() => {}} label="Hapus salinan lokal" />}
          />
          <Row
            icon={<IconPlay />}
            title="Hanya saat mengisi daya"
            desc="Belum tersedia di versi web."
            right={<Toggle checked={false} disabled onChange={() => {}} label="Hanya saat mengisi daya" />}
          />
          <SliderRow
            icon={<IconFile />}
            title="Lewati file lebih besar dari"
            value={settings.maxFileMB}
            min={0}
            max={2048}
            step={128}
            display={
              settings.maxFileMB <= 0
                ? "Tanpa batas"
                : settings.maxFileMB >= 1024
                  ? `${(settings.maxFileMB / 1024).toFixed(1)} GB`
                  : `${settings.maxFileMB} MB`
            }
            onChange={(v) => onChange({ maxFileMB: v })}
          />
          <Row
            icon={<IconList />}
            title="Pengecualian"
            desc="Belum tersedia di versi web."
          />
        </Group>
        <Group label="Folder pencadangan">
          <Row
            icon={<IconFolder />}
            title="Kamera, Gambar, Film, Unduhan, Dokumen"
            desc="Di browser, pilih sendiri foldernya lewat tombol Cadangkan folder di bawah."
          />
          <Row
            icon={<IconFile />}
            title="Cadangkan file"
            desc="Pilih satu atau beberapa file dari perangkat"
            chevron
            onClick={onBackupFiles}
          />
          <Row
            icon={<IconFolder />}
            title="Cadangkan folder"
            desc={
              settings.keepFolderStructure
                ? "Pilih folder dan pertahankan struktur folder di drive"
                : "Pilih folder; semua file disimpan di folder saat ini"
            }
            chevron
            onClick={onBackupFolder}
          />
        </Group>
        <p className="set-note">File tetap disimpan di Telegram, bukan di penyimpanan HP. Ruang HP hanya terpakai untuk cache thumbnail sementara yang bisa dihapus kapan saja.</p>
      </div>
    );
  }

  if (page === "penyimpanan") {
    return (
      <div className="settings">
        <SubHead title={title} onBack={back} />
        <Group label="File">
          <Row
            icon={<IconGrid />}
            title="Pertahankan struktur folder"
            desc="Saat mencadangkan folder, buat ulang struktur folder di drive."
            right={<Toggle checked={settings.keepFolderStructure} onChange={(v) => onChange({ keepFolderStructure: v })} label="Pertahankan struktur folder" />}
          />
        </Group>
        <Group label="Ruang">
          <Row
            icon={<IconDatabase />}
            title="Kosongkan ruang"
            desc={`${thumbInfo.count} thumbnail di memori · ${fmtBytes(thumbInfo.bytes)}`}
            chevron
            onClick={onClearCache}
          />
          <Row
            icon={<IconTrash />}
            title="Hapus cache"
            desc="Cache aplikasi dan thumbnail sesi ini"
            chevron
            onClick={onClearCache}
          />
          <Row
            icon={<IconGallery />}
            title="Hapus thumbnail"
            desc={`${thumbInfo.count} thumbnail · ${fmtBytes(thumbInfo.bytes)}`}
            chevron
            onClick={onClearThumbs}
          />
          <SliderRow
            icon={<IconDatabase />}
            title="Batas cache thumbnail"
            value={settings.cacheLimitMB}
            min={64}
            max={4096}
            step={64}
            display={settings.cacheLimitMB >= 1024 ? `${(settings.cacheLimitMB / 1024).toFixed(1)} GB` : `${settings.cacheLimitMB} MB`}
            onChange={(v) => onChange({ cacheLimitMB: v })}
          />
          <Row
            icon={<IconTrash />}
            title="Kosongkan tempat sampah otomatis"
            desc="Belum tersedia — Neversaved belum punya tempat sampah."
            right={<Toggle checked={false} disabled onChange={() => {}} label="Kosongkan tempat sampah" />}
          />
        </Group>
        <Group label="Browser">
          <Row
            icon={<IconDatabase />}
            title="Penyimpanan browser"
            desc={
              storageInfo
                ? `${fmtBytes(storageInfo.usage)} terpakai dari ${fmtBytes(storageInfo.quota)}`
                : "Menghitung pemakaian penyimpanan..."
            }
          />
        </Group>
        <p className="set-note">Neversaved menyimpan file di Telegram. Tidak ada file pengguna yang disimpan permanen di HP; thumbnail hanya ada di memori dan hilang saat halaman dimuat ulang.</p>
      </div>
    );
  }

  if (page === "penampilan") {
    return (
      <div className="settings">
        <SubHead title={title} onBack={back} />
        <Group label="Tampilan">
          <Row icon={<IconPalette />} title="Tema" desc="Mode terang belum tersedia" right={<span className="set-value">Gelap</span>} />
          <Row
            icon={<IconPalette />}
            title="Hitam pekat"
            desc="Gunakan latar hitam penuh pada mode gelap."
            right={<Toggle checked={settings.pureBlack} onChange={(v) => onChange({ pureBlack: v })} label="Hitam pekat" />}
          />
          <Row
            icon={<IconGrid />}
            title="Kaca cair"
            desc="Efek kaca pada bilah navigasi dan kartu."
            right={<Toggle checked={settings.glass} onChange={(v) => onChange({ glass: v })} label="Kaca cair" />}
          />
          <Row
            icon={<IconPlay />}
            title="Kurangi animasi"
            desc="Matikan animasi latar dan transisi agar lebih ringan."
            right={<Toggle checked={settings.reduceMotion} onChange={(v) => onChange({ reduceMotion: v })} label="Kurangi animasi" />}
          />
          <Row
            icon={<IconPlay />}
            title="Matikan saat penghemat baterai"
            desc="Belum tersedia di browser versi web."
            right={<Toggle checked={false} disabled onChange={() => {}} label="Matikan saat penghemat baterai" />}
          />
        </Group>
        <Group label="Tata letak">
          <Row
            icon={<IconGrid />}
            title="Tampilan grid File"
            desc="Tampilkan file sebagai kartu grid, bukan daftar."
            right={<Toggle checked={settings.fileGrid} onChange={(v) => onChange({ fileGrid: v })} label="Grid file" />}
          />
          <SliderRow
            icon={<IconGrid />}
            title="Kolom grid file"
            value={settings.fileCols}
            min={2}
            max={5}
            step={1}
            display={String(settings.fileCols)}
            onChange={(v) => onChange({ fileCols: v })}
          />
          <Row
            icon={<IconGallery />}
            title="Tampilan grid Galeri"
            desc="Tampilkan media sebagai grid thumbnail."
            right={<Toggle checked={settings.galleryGrid} onChange={(v) => onChange({ galleryGrid: v })} label="Grid galeri" />}
          />
          <SliderRow
            icon={<IconGallery />}
            title="Kolom grid galeri"
            value={settings.galleryCols}
            min={2}
            max={6}
            step={1}
            display={String(settings.galleryCols)}
            onChange={(v) => onChange({ galleryCols: v })}
          />
        </Group>
        <Group label="Konten">
          <Row
            icon={<IconRefresh />}
            title="File terbaru"
            desc="Tampilkan file yang baru ditambahkan di Beranda."
            right={<Toggle checked={settings.recentFiles} onChange={(v) => onChange({ recentFiles: v })} label="File terbaru" />}
          />
          <Row
            icon={<IconList />}
            title="Pratinjau tautan"
            desc="Belum tersedia untuk file yang diunggah sebagai dokumen."
            right={<Toggle checked={false} disabled onChange={() => {}} label="Pratinjau tautan" />}
          />
          <Row
            icon={<IconFile />}
            title="Tempat sampah"
            desc="File yang dipindah ke sampah tetap tersimpan sampai dihapus permanen."
            right={
              <button type="button" className="set-pill" onClick={onOpenTrash}>
                Buka
              </button>
            }
          />
          <Row
            icon={<IconFile />}
            title="Arsip"
            desc="Sembunyikan file yang jarang dipakai tanpa menghapusnya."
            right={
              <button type="button" className="set-pill" onClick={onOpenArchive}>
                Buka
              </button>
            }
          />
        </Group>
      </div>
    );
  }

  if (page === "pemutaran") {
    return (
      <div className="settings">
        <SubHead title={title} onBack={back} />
        <Group>
          <Row
            icon={<IconPlayCircle />}
            title="Streaming video & audio"
            desc="Putar media langsung tanpa mengunduh seluruh file."
            right={<Toggle checked={settings.streaming} onChange={(v) => onChange({ streaming: v })} label="Streaming" />}
          />
          <Row
            icon={<IconRefresh />}
            title="Lanjutkan dari posisi terakhir"
            desc="Ingat posisi pemutaran video dan audio di perangkat ini."
            right={<Toggle checked={settings.resumePlayback} onChange={(v) => onChange({ resumePlayback: v })} label="Lanjutkan pemutaran" />}
          />
          <Row
            icon={<IconPlay />}
            title="Putar otomatis media berikutnya"
            desc="Lanjut ke media berikutnya saat video selesai."
            right={<Toggle checked={settings.autoplayNext} onChange={(v) => onChange({ autoplayNext: v })} label="Putar otomatis" />}
          />
        </Group>
        <p className="set-note">Jika streaming dimatikan, video dan audio diunduh penuh ke memori dulu sebelum diputar. Posisi pemutaran disimpan di browser, bukan di Telegram.</p>
      </div>
    );
  }

  if (page === "notifikasi") {
    return (
      <div className="settings">
        <SubHead title={title} onBack={back} />
        <Group>
          <Row
            icon={<IconCloud />}
            title="Hasil unggahan"
            desc="Beri tahu saat file selesai dicadangkan."
            right={<Toggle checked={settings.notifyBackup} onChange={(v) => onChange({ notifyBackup: v })} label="Notifikasi unggahan" />}
          />
          <Row
            icon={<IconBell />}
            title="Kegagalan transfer"
            desc="Beri tahu jika unggahan atau unduhan gagal."
            right={<Toggle checked={settings.notifyFailure} onChange={(v) => onChange({ notifyFailure: v })} label="Notifikasi kegagalan" />}
          />
          <Row
            icon={<IconShield />}
            title="Izin notifikasi"
            desc={
              notifyPermission === "unsupported"
                ? "Browser ini tidak mendukung notifikasi."
                : notifyPermission === "granted"
                  ? "Diizinkan."
                  : notifyPermission === "denied"
                    ? "Diblokir. Ubah lewat pengaturan situs di browser."
                    : "Belum diizinkan."
            }
            right={
              notifyPermission === "default" ? (
                <button type="button" className="set-pill" onClick={onRequestNotifications}>
                  Izinkan
                </button>
              ) : undefined
            }
          />
        </Group>
        <p className="set-note">Notifikasi hanya muncul saat aplikasi terbuka di versi web. Aplikasi Android nanti bisa memakai notifikasi latar belakang.</p>
      </div>
    );
  }

  if (page === "keamanan") {
    return (
      <div className="settings">
        <SubHead title={title} onBack={back} />
        <Group label="Privasi">
          <Row
            icon={<IconLock />}
            title="Kunci aplikasi"
            desc={
              !privacy.available
                ? "Hanya tersedia di aplikasi Android."
                : privacy.appLock
                  ? "Aktif — minta verifikasi perangkat saat membuka aplikasi."
                  : privacy.deviceSecure
                    ? "Minta verifikasi PIN, pola, atau sidik jari saat Neversaved dibuka."
                    : "Atur PIN, pola, sidik jari, atau kunci layar perangkat dulu."
            }
            right={
              <Toggle
                checked={privacy.appLock}
                disabled={!privacy.available || (!privacy.deviceSecure && !privacy.appLock)}
                onChange={(v) => setPrivacy(setNativeAppLock(v))}
                label="Kunci aplikasi"
              />
            }
          />
          <Row
            icon={<IconShield />}
            title="Blokir tangkapan layar"
            desc={
              !privacy.available
                ? "Hanya tersedia di aplikasi Android."
                : privacy.screenSecure
                  ? "Aktif — screenshot dan rekaman layar diblokir."
                  : "Cegah screenshot dan rekaman layar Neversaved."
            }
            right={
              <Toggle
                checked={privacy.screenSecure}
                disabled={!privacy.available}
                onChange={(v) => setPrivacy(setNativeScreenSecure(v))}
                label="Blokir tangkapan layar"
              />
            }
          />
          <Row
            icon={<IconGallery />}
            title="Enkripsi thumbnail"
            desc={
              !privacy.available
                ? "Hanya tersedia di aplikasi Android."
                : privacy.thumbEncryption
                  ? "Aktif — thumbnail disimpan terenkripsi AES-256-GCM di perangkat agar cepat dimuat ulang."
                  : "Thumbnail hanya ada di memori dan tidak disimpan permanen."
            }
            right={
              <Toggle
                checked={privacy.thumbEncryption}
                disabled={!privacy.available}
                onChange={(v) => setPrivacy(setNativeThumbEncryption(v))}
                label="Enkripsi thumbnail"
              />
            }
          />
        </Group>
        <Group label="Enkripsi">
          <Row
            icon={<IconLock />}
            title="Enkripsi unggahan"
            desc={
              !drive
                ? "Belum ada drive."
                : drive.manifest.encrypted
                  ? "Aktif — nama file, metadata, dan isi file dienkripsi AES-256 sebelum dikirim ke channel Telegram privat."
                  : "Drive ini dibuat sebelum Tahap 4 sehingga belum terenkripsi. Buat drive baru untuk mendapatkan enkripsi penuh."
            }
            right={
              <Toggle
                checked={!!drive?.manifest.encrypted}
                disabled
                onChange={() => {}}
                label="Enkripsi unggahan"
              />
            }
          />
          <Row
            icon={<IconShield />}
            title="Kunci enkripsi"
            desc={
              !drive?.manifest.encrypted
                ? "Hanya tersedia untuk drive terenkripsi."
                : drive.manifest.locked
                  ? "Drive sedang terkunci. Buka dengan kata sandi enkripsi atau kode pemulihan."
                  : "Kunci drive tersimpan terenkripsi di perangkat (Android Keystore) agar tidak perlu memasukkan sandi tiap membuka APK. Tekan Kunci untuk menguncinya sekarang."
            }
            right={
              drive?.manifest.encrypted ? (
                <button type="button" className="set-pill" onClick={onLockDrive}>
                  Kunci
                </button>
              ) : undefined
            }
          />
          <Row
            icon={<IconRefresh />}
            title="Buat ulang kode pemulihan"
            desc={
              drive?.manifest.encrypted
                ? "Buat kode pemulihan baru untuk membuka drive jika lupa kata sandi enkripsi. Kode lama tidak berlaku lagi."
                : "Hanya tersedia untuk drive terenkripsi."
            }
            chevron
            disabled={!drive?.manifest.encrypted}
            onClick={onNewRecovery}
          />
          <Row
            icon={<IconInfo />}
            title="Cara kerja enkripsi"
            desc="Metadata (nama drive, folder, nama file, status) dienkripsi AES-256-GCM. Isi file dienkripsi AES-256-CTR per potongan sehingga streaming tetap bisa dilakukan. Kunci utama dibungkus PBKDF2-SHA256 dengan kata sandi enkripsi dan kode pemulihan; Telegram hanya menyimpan data terenkripsi."
          />
        </Group>
        <Group label="Data perangkat">
          <Row
            icon={<IconDatabase />}
            title="Data login terenkripsi"
            desc="API ID, API Hash, dan sesi dikunci AES-256-GCM; kunci diturunkan dari kata sandi perangkat lewat PBKDF2-SHA256."
          />
          <Row
            icon={<IconLogout />}
            title="Keluar dan hapus data perangkat"
            desc="Hapus sesi dan kredensial yang tersimpan di browser ini. File di Telegram tidak terhapus."
            danger
            chevron
            onClick={() => {
              if (confirm("Keluar dan hapus data login dari perangkat ini? File di Telegram tidak terhapus.")) onLogout();
            }}
          />
        </Group>
      </div>
    );
  }

  if (page === "izin") {
    return (
      <div className="settings">
        <SubHead title={title} onBack={back} />
        <Group>
          <Row
            icon={<IconBell />}
            title="Notifikasi"
            desc={
              notifyPermission === "unsupported"
                ? "Tidak didukung browser."
                : notifyPermission === "granted"
                  ? "Diizinkan."
                  : notifyPermission === "denied"
                    ? "Diblokir di pengaturan browser."
                    : "Belum diminta."
            }
            right={
              notifyPermission === "default" ? (
                <button type="button" className="set-pill" onClick={onRequestNotifications}>
                  Izinkan
                </button>
              ) : undefined
            }
          />
          <Row
            icon={<IconDatabase />}
            title="Penyimpanan"
            desc={
              storageInfo
                ? `${fmtBytes(storageInfo.usage)} terpakai dari ${fmtBytes(storageInfo.quota)}`
                : "Menghitung pemakaian penyimpanan..."
            }
          />
          <Row
            icon={<IconFile />}
            title="Akses file"
            desc="Neversaved hanya membaca file yang kamu pilih lewat pemilih file."
          />
          <Row
            icon={<IconShield />}
            title="Baterai"
            desc="Tidak tersedia di browser. Penghemat baterai bisa diatur lewat perangkat."
          />
        </Group>
        <p className="set-note">Izin browser bisa diubah kapan saja lewat menu situs di address bar atau pengaturan browser.</p>
      </div>
    );
  }

  if (page === "lanjutan") {
    return (
      <div className="settings">
        <SubHead title={title} onBack={back} />
        <Group label="Jaringan">
          <Row
            icon={<IconSliders />}
            title="Proxy"
            desc="Belum tersedia di versi web."
            right={<Toggle checked={false} disabled onChange={() => {}} label="Proxy" />}
          />
          <Row
            icon={<IconWifi />}
            title="Transfer hanya lewat Wi-Fi"
            desc="Berlaku untuk unggahan, unduhan, dan berbagi."
            right={<Toggle checked={settings.wifiOnly} onChange={(v) => onChange({ wifiOnly: v })} label="Hanya Wi-Fi" />}
          />
        </Group>
        <Group label="Transfer">
          <SliderRow
            icon={<IconTransfer />}
            title="Transfer paralel"
            value={settings.parallel}
            min={1}
            max={4}
            step={1}
            display={String(settings.parallel)}
            onChange={(v) => onChange({ parallel: v })}
          />
          <SliderRow
            icon={<IconRefresh />}
            title="Jumlah percobaan ulang (retry)"
            value={settings.retry}
            min={1}
            max={6}
            step={1}
            display={String(settings.retry)}
            onChange={(v) => onChange({ retry: v })}
          />
          <Row
            icon={<IconTransfer />}
            title="Riwayat transfer"
            desc={`${transfers.length} item di sesi ini`}
            chevron
            onClick={() => setPage("transfer")}
          />
        </Group>
        <Group label="Debugging">
          <Row
            icon={<IconSliders />}
            title="Log proses debugging"
            desc="Tampilkan detail proses di console browser."
            right={<Toggle checked={settings.debug} onChange={(v) => onChange({ debug: v })} label="Log debugging" />}
          />
        </Group>
      </div>
    );
  }

  if (page === "transfer") {
    return (
      <div className="settings">
        <SubHead title={title} onBack={() => setPage("lanjutan")} />
        {transfers.length === 0 && (
          <div className="empty glass">
            <b>Belum ada transfer</b>
            Unggahan dan unduhan sesi ini akan muncul di sini.
          </div>
        )}
        <div className="stack">
          {transfers.map((t) => (
            <div key={t.id} className="row glass transfer-row">
              <div className="t-info-wrap">
                <h3>{t.name}</h3>
                <p>
                  {transferLabel(t.kind)} · {fmtBytes(t.size)} ·{" "}
                  {t.state === "run" && `${Math.round(t.progress * 100)}% · ${fmtBytes(t.speed)}/s`}
                  {t.state === "paused" && `Dijeda · ${Math.round(t.progress * 100)}%`}
                  {t.state === "done" && <span className="state-ok">Selesai</span>}
                  {t.state === "error" && <span className="state-err">{t.error}</span>}
                  {t.state === "dup" && <span className="state-dup">{t.error || "Duplikat — dilewati"}</span>}
                </p>
                {(t.state === "run" || t.state === "paused") && (
                  <div className="bar">
                    <i style={{ width: `${Math.round(t.progress * 100)}%` }} />
                  </div>
                )}
              </div>
              {(t.state === "run" || t.state === "paused") && (
                <button
                  type="button"
                  className="mini"
                  aria-label={t.state === "run" ? `Jeda ${t.name}` : `Lanjutkan ${t.name}`}
                  onClick={() => (t.state === "run" ? onPauseTransfer(t.id) : onResumeTransfer(t.id))}
                >
                  {t.state === "run" ? <IconPause /> : <IconPlay />}
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="settings">
      <SubHead title={title} onBack={back} />
      <div className="about-hero">
        <span className="about-logo">
          <IconCloud />
        </span>
        <b>Neversaved</b>
        <small>by Nevercry · versi web 0.3.0</small>
      </div>
      <Group>
        <Row icon={<IconInfo />} title="Cloud drive pribadi" desc="File disimpan di channel Telegram privat milikmu, bukan di server pihak ketiga." />
        <Row icon={<IconDatabase />} title="Drive aktif" desc={drive ? `${drive.manifest.name} · ${fileCount} file · ${fmtBytes(totalSize)}` : "Belum ada drive"} />
        <Row icon={<IconSettings />} title="Muat ulang aplikasi" desc="Ambil pembaruan terbaru dari server." chevron onClick={() => location.reload()} />
        <Row icon={<IconGallery />} title="Bersihkan cache tampilan" desc="Hapus thumbnail dari memori tanpa menghapus file." chevron onClick={onClearThumbs} />
      </Group>
      <p className="set-note">
        Tahap 4 &amp; 5: enkripsi metadata dan isi file, kode pemulihan, tempat sampah, arsip, dan riwayat versi
        file. Drive lama yang dibuat sebelum Tahap 4 tetap bisa dibaca tanpa enkripsi.
      </p>
    </div>
  );
}
