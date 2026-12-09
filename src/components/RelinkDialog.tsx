import { AlertTriangle, FolderSearch, X } from "lucide-react";
import { Asset } from "../model/project";

interface RelinkDialogProps {
  missingAssets: Asset[];
  onRelinkOne: (asset: Asset) => void;
  onClose: () => void;
}

export function RelinkDialog({
  missingAssets,
  onRelinkOne,
  onClose,
}: RelinkDialogProps) {
  if (missingAssets.length === 0) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-lg bg-zinc-900 border border-zinc-700 shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-amber-200">
            <AlertTriangle className="w-4 h-4 text-amber-400" />
            Missing Media Files ({missingAssets.length})
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-2.5 max-h-80 overflow-y-auto text-xs">
          <p className="text-zinc-400">
            Some files referenced by this project could not be found at their saved path.
            Relink them below to restore thumbnails and proxies.
          </p>

          {missingAssets.map((asset) => (
            <div
              key={asset.id}
              className="rounded border border-zinc-800 bg-zinc-950 p-2.5 flex items-center justify-between gap-3"
            >
              <div className="min-w-0 flex-1">
                <div className="font-medium text-zinc-100 truncate">{asset.name}</div>
                <div className="text-[11px] text-zinc-500 break-all mt-0.5">
                  {asset.path}
                </div>
              </div>
              <button
                onClick={() => onRelinkOne(asset)}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white font-medium shrink-0"
              >
                <FolderSearch className="w-3.5 h-3.5" />
                Relink...
              </button>
            </div>
          ))}
        </div>

        <div className="px-4 py-2.5 border-t border-zinc-800 bg-zinc-950/60 flex justify-end">
          <button
            onClick={onClose}
            className="px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200"
          >
            Continue Offline
          </button>
        </div>
      </div>
    </div>
  );
}
