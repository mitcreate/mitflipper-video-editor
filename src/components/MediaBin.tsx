import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Film,
  Image as ImageIcon,
  Music,
  Plus,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Asset } from "../model/project";
import { getLazyThumbnailUrl, ProxyProgressEvent } from "../services/tauriBridge";

interface LazyThumbnailProps {
  asset: Asset;
  isMissing: boolean;
}

function LazyThumbnail({ asset, isMissing }: LazyThumbnailProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const requestedRef = useRef(false);

  useEffect(() => {
    requestedRef.current = false;
    setThumbUrl(null);
  }, [asset.path, asset.hash]);

  useEffect(() => {
    if (isMissing || asset.type === "audio") return;
    const el = containerRef.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && !requestedRef.current) {
            requestedRef.current = true;
            const timeSec = asset.type === "video" ? Math.min(1, asset.duration * 0.25) : 0;
            void getLazyThumbnailUrl(asset.path, asset.hash, timeSec, asset.type)
              .then((url) => setThumbUrl(url))
              .catch(() => {
                // ignore broken thumbnail safely
              });
            observer.disconnect();
          }
        }
      },
      { threshold: 0.05 }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [asset.path, asset.hash, asset.type, asset.duration, isMissing]);

  return (
    <div
      ref={containerRef}
      className="w-20 h-12 rounded bg-zinc-950 border border-zinc-800 overflow-hidden flex items-center justify-center shrink-0"
    >
      {thumbUrl ? (
        <img
          src={thumbUrl}
          alt={asset.name}
          className="w-full h-full object-cover"
          loading="lazy"
        />
      ) : asset.type === "audio" ? (
        <Music className="w-4 h-4 text-emerald-400" />
      ) : asset.type === "image" ? (
        <ImageIcon className="w-4 h-4 text-zinc-500" />
      ) : (
        <Film className="w-4 h-4 text-zinc-500" />
      )}
    </div>
  );
}

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, "0");
  return `${m}:${s}`;
}

interface MediaBinProps {
  assets: Asset[];
  selectedAssetId: string | null;
  missingAssetIds: Set<string>;
  proxyProgress: Record<string, ProxyProgressEvent>;
  isDraggingOver: boolean;
  isProbing: boolean;
  onImportClick: () => void;
  onSelectAsset: (assetId: string) => void;
  onStartDragAsset: (asset: Asset, clientX: number, clientY: number) => void;
  onAddToTimeline: (asset: Asset, trackId: string) => void;
  onCancelProxy: (assetId: string) => void;
  onRetryProxy: (asset: Asset) => void;
  onRemoveAsset: (asset: Asset) => void;
  onRelinkAsset: (asset: Asset) => void;
}

export function MediaBin({
  assets,
  selectedAssetId,
  missingAssetIds,
  proxyProgress,
  isDraggingOver,
  isProbing,
  onImportClick,
  onSelectAsset,
  onStartDragAsset,
  onAddToTimeline,
  onCancelProxy,
  onRetryProxy,
  onRemoveAsset,
  onRelinkAsset,
}: MediaBinProps) {
  const dragStartRef = useRef<{ asset: Asset; x: number; y: number; fired: boolean } | null>(null);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const ds = dragStartRef.current;
      if (!ds || ds.fired) return;
      if (Math.hypot(e.clientX - ds.x, e.clientY - ds.y) > 6) {
        ds.fired = true;
        onStartDragAsset(ds.asset, e.clientX, e.clientY);
      }
    };
    const onUp = () => {
      dragStartRef.current = null;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [onStartDragAsset]);
  return (
    <aside
      className={`flex flex-col h-full bg-zinc-900 border-r border-zinc-800 transition-colors ${
        isDraggingOver ? "ring-2 ring-inset ring-blue-500 bg-blue-950/20" : ""
      }`}
    >
      <div className="px-3 py-2 border-b border-zinc-800 flex items-center justify-between gap-2 shrink-0">
        <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
          Media Bin ({assets.length})
        </span>
        <button
          onClick={onImportClick}
          disabled={isProbing}
          className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white"
        >
          <Upload className="w-3.5 h-3.5" />
          {isProbing ? "Probing..." : "Import"}
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
        {assets.length === 0 ? (
          <div className="h-full min-h-48 border border-dashed border-zinc-700 rounded-md flex flex-col items-center justify-center p-4 text-center gap-2">
            <Upload className="w-6 h-6 text-zinc-500" />
            <div className="text-xs text-zinc-300 font-medium">
              Drop video, audio, or image files here
            </div>
            <p className="text-[11px] text-zinc-500">
              Supports spaces, Hindi filenames, and VFR normalization to 540p proxies
            </p>
            <button
              onClick={onImportClick}
              className="mt-1 px-3 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 border border-zinc-700"
            >
              Browse Files
            </button>
          </div>
        ) : (
          assets.map((asset) => {
            const isSelected = asset.id === selectedAssetId;
            const isMissing = missingAssetIds.has(asset.id);
            const prog: ProxyProgressEvent | undefined = proxyProgress[asset.id];
            const status: string = prog?.status ?? asset.proxyStatus;

            return (
              <div
                key={asset.id}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  if ((e.target as HTMLElement).closest("button")) return;
                  dragStartRef.current = {
                    asset,
                    x: e.clientX,
                    y: e.clientY,
                    fired: false,
                  };
                }}
                onClick={() => onSelectAsset(asset.id)}
                title="Click to preview or drag onto a timeline track"
                className={`rounded border p-2 cursor-grab active:cursor-grabbing transition-colors space-y-1.5 ${
                  isSelected
                    ? "bg-zinc-800/90 border-blue-500/80"
                    : "bg-zinc-950/60 border-zinc-800 hover:border-zinc-700"
                }`}
              >
                <div className="flex items-start gap-2">
                  <LazyThumbnail asset={asset} isMissing={isMissing} />
                  <div className="min-w-0 flex-1">
                    <div
                      className="text-xs font-medium text-zinc-100 truncate"
                      title={asset.path}
                    >
                      {asset.name}
                    </div>
                    <div className="text-[11px] text-zinc-400 font-mono mt-0.5 flex flex-wrap gap-x-2">
                      <span>{formatDuration(asset.duration)}</span>
                      {asset.type === "video" && (
                        <>
                          <span>
                            {asset.width}x{asset.height}
                          </span>
                          <span>{asset.fps}fps</span>
                        </>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1 mt-1">
                      {asset.isVfr && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-950 text-amber-300 border border-amber-800/70">
                          VFR→CFR
                        </span>
                      )}
                      {isMissing ? (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onRelinkAsset(asset);
                          }}
                          className="flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-red-950 text-red-200 border border-red-800 hover:bg-red-900"
                        >
                          <AlertTriangle className="w-2.5 h-2.5" />
                          Missing · Relink
                        </button>
                      ) : asset.type === "video" ? (
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded border ${
                            status === "ready"
                              ? "bg-emerald-950/60 text-emerald-300 border-emerald-800/60"
                              : status === "error"
                                ? "bg-red-950 text-red-300 border-red-800"
                                : "bg-zinc-900 text-zinc-400 border-zinc-800"
                          }`}
                        >
                          {status === "ready"
                            ? "Proxy 540p"
                            : status === "generating"
                              ? `Proxy ${Math.round(prog?.progressPct ?? 0)}% ${prog?.speed ?? ""}`
                              : status === "queued" || status === "pending"
                                ? "Proxy queued"
                                : status === "cancelled"
                                  ? "Proxy cancelled"
                                  : "Proxy error"}
                        </span>
                      ) : (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-900 text-zinc-400 border border-zinc-800">
                          {asset.type}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {(status === "generating" || status === "queued" || status === "pending") &&
                  asset.type === "video" &&
                  !isMissing && (
                    <div className="flex items-center gap-2">
                      <div className="flex-1 h-1.5 bg-zinc-800 rounded overflow-hidden">
                        <div
                          className="h-full bg-blue-500 transition-all"
                          style={{
                            width: `${
                              status === "generating" ? Math.max(4, prog?.progressPct ?? 4) : 4
                            }%`,
                          }}
                        />
                      </div>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onCancelProxy(asset.id);
                        }}
                        title="Cancel Proxy"
                        className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 flex items-center gap-0.5"
                      >
                        <X className="w-2.5 h-2.5" />
                        Cancel
                      </button>
                    </div>
                  )}

                <div className="flex items-center justify-between pt-1 border-t border-zinc-800/60">
                  <div className="flex items-center gap-1">
                    {asset.type !== "audio" && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onAddToTimeline(asset, "v1");
                        }}
                        className="flex items-center gap-0.5 text-[11px] px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200"
                      >
                        <Plus className="w-3 h-3" />
                        V1
                      </button>
                    )}
                    {(asset.type === "audio" || asset.hasAudio) && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onAddToTimeline(asset, "a1");
                        }}
                        className="flex items-center gap-0.5 text-[11px] px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200"
                      >
                        <Plus className="w-3 h-3" />
                        A1
                      </button>
                    )}
                    {(status === "cancelled" || status === "error") &&
                      asset.type === "video" &&
                      !isMissing && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onRetryProxy(asset);
                          }}
                          className="text-[11px] px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-blue-300"
                        >
                          Retry Proxy
                        </button>
                      )}
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveAsset(asset);
                    }}
                    title="Remove asset"
                    className="p-1 rounded text-zinc-500 hover:text-red-400 hover:bg-zinc-800"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
