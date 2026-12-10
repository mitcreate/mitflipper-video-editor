import { useEffect, useState } from "react";
import {
  Check,
  ClipboardCopy,
  FolderOpen,
  HardDrive,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { t, UiLanguage } from "../model/i18n";
import {
  AppSettings,
  CacheStats,
  checkSignedAppUpdate,
  clearAppCaches,
  EncoderProbeInfo,
  getCacheStats,
  getDiagnosticsReport,
  pickCacheFolder,
  rerunEncoderCheck,
} from "../services/tauriBridge";

interface SettingsModalProps {
  isOpen: boolean;
  settings: AppSettings;
  encoderInfo: EncoderProbeInfo | null;
  onClose: () => void;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  onEncoderRefreshed: (info: EncoderProbeInfo) => void;
  onError: (msg: string) => void;
}

export function SettingsModal({
  isOpen,
  settings,
  encoderInfo,
  onClose,
  onSaveSettings,
  onEncoderRefreshed,
  onError,
}: SettingsModalProps) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDraft(settings);
    if (isOpen) {
      setStatusMsg(null);
      setCopied(false);
      void getCacheStats()
        .then(setCacheStats)
        .catch(() => {});
    }
  }, [isOpen, settings]);

  if (!isOpen) return null;

  const lang = (draft.language as UiLanguage) || "en";

  const handleBrowseCache = async () => {
    const picked = await pickCacheFolder(draft.cacheDir);
    if (picked) {
      const next = { ...draft, cacheDir: picked };
      setDraft(next);
      await onSaveSettings(next);
      const st = await getCacheStats();
      setCacheStats(st);
    }
  };

  const handlePatch = async (patch: Partial<AppSettings>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    try {
      await onSaveSettings(next);
    } catch (e) {
      onError(String(e));
    }
  };

  const handleClearCaches = async () => {
    setBusy(true);
    try {
      const freed = await clearAppCaches();
      const updated = await getCacheStats();
      setCacheStats(updated);
      setStatusMsg(`Cleared ${freed.totalMb.toFixed(1)} MB of cached proxies/thumbs/waveforms.`);
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleRerunEncoders = async () => {
    setBusy(true);
    try {
      const res = await rerunEncoderCheck();
      onEncoderRefreshed(res);
      setStatusMsg(
        `Verified LGPL encoders: ${res.workingEncoders.join(", ")} (active: ${res.activeEncoder})`
      );
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleCopyDiagnostics = async () => {
    try {
      const txt = await getDiagnosticsReport();
      await navigator.clipboard.writeText(txt);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch (e) {
      onError(String(e));
    }
  };

  const handleCheckUpdates = async () => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await checkSignedAppUpdate();
      setStatusMsg(res);
    } catch (e) {
      setStatusMsg(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="w-full max-w-xl rounded-xl bg-zinc-900 border border-zinc-700 shadow-2xl overflow-hidden text-xs">
        <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-zinc-100">{t(lang, "settingsTitle")}</h2>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 max-h-[75vh] overflow-y-auto">
          {/* Language */}
          <div className="flex items-center justify-between p-2.5 rounded bg-zinc-950 border border-zinc-800">
            <span className="font-medium text-zinc-200">{t(lang, "languageLabel")}</span>
            <div className="flex gap-1.5">
              <button
                onClick={() => void handlePatch({ language: "en" })}
                className={`px-2.5 py-1 rounded border ${
                  lang === "en"
                    ? "bg-blue-600 border-blue-500 text-white"
                    : "bg-zinc-900 border-zinc-700 text-zinc-300"
                }`}
              >
                English
              </button>
              <button
                onClick={() => void handlePatch({ language: "hi" })}
                className={`px-2.5 py-1 rounded border ${
                  lang === "hi"
                    ? "bg-blue-600 border-blue-500 text-white"
                    : "bg-zinc-900 border-zinc-700 text-zinc-300"
                }`}
              >
                हिन्दी (Devanagari)
              </button>
            </div>
          </div>

          {/* Cache & Proxy Folder */}
          <div className="p-3 rounded bg-zinc-950 border border-zinc-800 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-medium text-zinc-200 flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5 text-sky-400" />
                {t(lang, "cacheFolder")}
              </span>
              <span className="font-mono text-[11px] text-zinc-400">
                {cacheStats ? `${cacheStats.totalMb.toFixed(1)} MB used` : "..."}
              </span>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                readOnly
                value={draft.cacheDir}
                className="flex-1 rounded bg-zinc-900 border border-zinc-700 px-2 py-1 text-[11px] text-zinc-300 font-mono"
              />
              <button
                onClick={() => void handleBrowseCache()}
                className="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 flex items-center gap-1"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                {t(lang, "browseFolder")}
              </button>
              <button
                disabled={busy}
                onClick={() => void handleClearCaches()}
                className="px-2.5 py-1 rounded bg-rose-950/70 hover:bg-rose-900 text-rose-200 border border-rose-800/70 flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {t(lang, "clearCaches")}
              </button>
            </div>
          </div>

          {/* Proxy Quality, Auto-Proxy Mode & Encoder */}
          <div className="grid grid-cols-2 gap-3">
            <div className="p-2.5 rounded bg-zinc-950 border border-zinc-800 space-y-2">
              <label className="block space-y-1">
                <span className="text-zinc-300 font-medium block">{t(lang, "proxyQuality")}</span>
                <select
                  value={draft.proxyQuality}
                  onChange={(e) => void handlePatch({ proxyQuality: e.target.value })}
                  className="w-full rounded bg-zinc-900 border border-zinc-700 px-2 py-1.5 text-zinc-100"
                >
                  <option value="fast-360p">360p Fast (Lowest RAM / Weak Laptop)</option>
                  <option value="balanced-540p">540p Balanced (Recommended)</option>
                  <option value="crisp-720p">720p Crisp (Higher Quality)</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-zinc-300 font-medium block">{t(lang, "autoProxyMode")}</span>
                <select
                  value={draft.autoProxyMode ?? "smart"}
                  onChange={(e) => void handlePatch({ autoProxyMode: e.target.value })}
                  className="w-full rounded bg-zinc-900 border border-zinc-700 px-2 py-1.5 text-zinc-100"
                >
                  <option value="smart">Smart (&gt;1080p / MKV Only · Instant Import)</option>
                  <option value="always">Always Build 540p Proxy on Import</option>
                  <option value="manual">Manual Only (Click Proxy Button)</option>
                </select>
              </label>
            </div>

            <div className="p-2.5 rounded bg-zinc-950 border border-zinc-800 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-zinc-300 font-medium">{t(lang, "hardwareEncoder")}</span>
                <button
                  disabled={busy}
                  onClick={() => void handleRerunEncoders()}
                  className="text-[10px] text-sky-400 hover:text-sky-300 flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" />
                  {t(lang, "rerunEncoderCheck")}
                </button>
              </div>
              <select
                value={draft.preferredEncoder}
                onChange={(e) => void handlePatch({ preferredEncoder: e.target.value })}
                className="w-full rounded bg-zinc-900 border border-zinc-700 px-2 py-1.5 text-zinc-100 font-mono"
              >
                <option value="auto">
                  Auto ({encoderInfo?.activeEncoder ?? "detect"})
                </option>
                {(encoderInfo?.workingEncoders ?? ["h264_qsv", "h264_mf", "libopenh264"]).map(
                  (enc) => (
                    <option key={enc} value={enc}>
                      {enc}
                    </option>
                  )
                )}
              </select>
            </div>
          </div>

          {/* Crash reporting + Diagnostics + Signed Updates */}
          <div className="p-3 rounded bg-zinc-950 border border-zinc-800 space-y-2.5">
            <label className="flex items-center gap-2 text-zinc-200 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.optInCrashReports}
                onChange={(e) => void handlePatch({ optInCrashReports: e.target.checked })}
                className="accent-blue-500"
              />
              <span>{t(lang, "crashOptIn")}</span>
            </label>
            <p className="text-[11px] text-zinc-500 leading-relaxed">
              Crash reports are stored strictly offline in %LOCALAPPDATA%\com.mitflipper.videoeditor\logs with paths scrubbed. Nothing is sent over the network.
            </p>

            <div className="flex flex-wrap gap-2 pt-1">
              <button
                onClick={() => void handleCopyDiagnostics()}
                className="px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-zinc-700 flex items-center gap-1.5"
              >
                {copied ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <ClipboardCopy className="w-3.5 h-3.5 text-sky-400" />
                )}
                {copied ? t(lang, "diagnosticsCopied") : t(lang, "copyDiagnostics")}
              </button>

              <button
                disabled={busy}
                onClick={() => void handleCheckUpdates()}
                className="px-3 py-1.5 rounded bg-blue-600/20 hover:bg-blue-600/30 text-blue-200 border border-blue-500/50 flex items-center gap-1.5"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-blue-400" />
                {t(lang, "checkUpdates")}
              </button>
            </div>
          </div>

          {statusMsg && (
            <div className="p-2.5 rounded bg-emerald-950/40 border border-emerald-800/70 text-[11px] text-emerald-200 break-words">
              {statusMsg}
            </div>
          )}
        </div>

        <div className="px-4 py-2.5 border-t border-zinc-800 flex justify-end bg-zinc-950/60">
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white font-medium"
          >
            {t(lang, "close")}
          </button>
        </div>
      </div>
    </div>
  );
}
