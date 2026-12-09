import { RotateCcw, Trash2 } from "lucide-react";
import { RecoverySnapshot } from "../services/tauriBridge";

interface CrashRecoveryDialogProps {
  snapshot: RecoverySnapshot;
  onRecover: () => void;
  onDiscard: () => void;
}

export function CrashRecoveryDialog({
  snapshot,
  onRecover,
  onDiscard,
}: CrashRecoveryDialogProps) {
  const epochSec = Number(snapshot.savedAt);
  const formattedTime = Number.isFinite(epochSec) && epochSec > 1000000
    ? new Date(epochSec * 1000).toLocaleString()
    : snapshot.savedAt;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-lg bg-zinc-900 border border-zinc-700 shadow-2xl p-4 space-y-3">
        <h2 className="text-sm font-semibold text-zinc-100">
          Recover Unsaved Session?
        </h2>
        <p className="text-xs text-zinc-400">
          MitFlipper Video Editor closed unexpectedly during your previous session. An autosave
          snapshot from <span className="text-zinc-200">{formattedTime}</span> was found.
        </p>
        {snapshot.sourcePath && (
          <div className="text-[11px] text-zinc-500 bg-zinc-950 border border-zinc-800 rounded p-2 break-all">
            Project file: {snapshot.sourcePath}
          </div>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button
            onClick={onDiscard}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-300"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Discard
          </button>
          <button
            onClick={onRecover}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Recover Session
          </button>
        </div>
      </div>
    </div>
  );
}
