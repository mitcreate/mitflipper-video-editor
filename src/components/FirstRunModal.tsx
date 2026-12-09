import { CheckCircle2, ShieldCheck } from "lucide-react";
import { t, UiLanguage } from "../model/i18n";
import { EncoderProbeInfo, SystemMetrics } from "../services/tauriBridge";

interface FirstRunModalProps {
  isOpen: boolean;
  language: UiLanguage;
  encoderInfo: EncoderProbeInfo | null;
  metrics: SystemMetrics | null;
  onContinue: () => void;
}

export function FirstRunModal({
  isOpen,
  language,
  encoderInfo,
  metrics,
  onContinue,
}: FirstRunModalProps) {
  if (!isOpen) return null;

  const allCandidates = ["h264_qsv", "h264_amf", "h264_nvenc", "h264_mf", "libopenh264"];
  const working = new Set(encoderInfo?.workingEncoders ?? []);

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-xl bg-zinc-900 border border-zinc-700 shadow-2xl overflow-hidden text-xs">
        <div className="px-4 py-3 border-b border-zinc-800 flex items-center gap-2.5">
          <img
            src="/logo.png"
            alt="MitFlipper Logo"
            className="w-6 h-6 rounded object-cover shrink-0"
          />
          <h2 className="text-sm font-semibold text-zinc-100">
            MitFlipper Video Editor — {t(language, "firstRunTitle")}
          </h2>
        </div>

        <div className="p-4 space-y-3">
          <p className="text-zinc-300">{t(language, "firstRunSubtitle")}</p>

          <div className="space-y-1.5">
            {allCandidates.map((enc) => {
              const ok = working.has(enc);
              const isActive = encoderInfo?.activeEncoder === enc;
              return (
                <div
                  key={enc}
                  className={`px-3 py-2 rounded border flex items-center justify-between font-mono ${
                    ok
                      ? isActive
                        ? "bg-emerald-950/50 border-emerald-700 text-emerald-100"
                        : "bg-zinc-950 border-zinc-800 text-zinc-200"
                      : "bg-zinc-950/50 border-zinc-800/70 text-zinc-500"
                  }`}
                >
                  <span>{enc}</span>
                  <span className="flex items-center gap-1.5">
                    {isActive && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-700 text-white text-[10px]">
                        ACTIVE
                      </span>
                    )}
                    {ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <span>unavailable</span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="p-2.5 rounded bg-zinc-950 border border-zinc-800 flex items-center justify-between text-[11px] text-zinc-300">
            <span className="flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              LGPL-Compliant Build (Zero libx264/libx265, Zero Watermark)
            </span>
            {metrics && (
              <span className="font-mono text-zinc-400">
                {Math.round(metrics.totalRamMb / 1024)} GB RAM
              </span>
            )}
          </div>
        </div>

        <div className="px-4 py-3 border-t border-zinc-800 bg-zinc-950/60 flex justify-end">
          <button
            onClick={onContinue}
            className="px-4 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white font-medium"
          >
            {t(language, "continueBtn")}
          </button>
        </div>
      </div>
    </div>
  );
}
