import MP4Box, { MP4ArrayBuffer, MP4Info, MP4Sample } from "mp4box";

export interface CompactTrackIndex {
  trackId: number;
  codec: string;
  description?: Uint8Array;
  sampleRate?: number;
  channelCount?: number;
  count: number;
  offsets: Float64Array;
  sizes: Uint32Array;
  ctsUs: Float64Array;
  durationsUs: Uint32Array;
  isSync: Uint8Array;
}

export interface Mp4MediaIndex {
  url: string;
  fileSize: number;
  durationSec: number;
  width: number;
  height: number;
  video: CompactTrackIndex | null;
  audio: CompactTrackIndex | null;
}

function extractBoxDescription(
  iso: ReturnType<typeof MP4Box.createFile>,
  trackId: number,
  boxName: "avcC" | "hvcC" | "esds"
): Uint8Array | undefined {
  const trak = iso.getTrackById(trackId);
  const entries = trak?.mdia?.minf?.stbl?.stsd?.entries ?? [];
  for (const entry of entries) {
    if (boxName === "esds") {
      const esds = entry.esds;
      const dsi = esds?.esd?.findDescriptor(0x04)?.findDescriptor(0x05);
      if (dsi?.data && dsi.data.length > 0) {
        return new Uint8Array(dsi.data);
      }
      continue;
    }
    const box = entry[boxName];
    if (box) {
      const ds = new MP4Box.DataStream(undefined, 0, MP4Box.DataStream.BIG_ENDIAN);
      box.write(ds);
      return new Uint8Array(ds.buffer.slice(8));
    }
  }
  return undefined;
}

function buildCompactTrack(
  iso: ReturnType<typeof MP4Box.createFile>,
  trackId: number,
  codec: string,
  samples: MP4Sample[],
  kind: "video" | "audio",
  sampleRate?: number,
  channelCount?: number
): CompactTrackIndex {
  const n = samples.length;
  const offsets = new Float64Array(n);
  const sizes = new Uint32Array(n);
  const ctsUs = new Float64Array(n);
  const durationsUs = new Uint32Array(n);
  const isSync = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    const s = samples[i];
    const ts = s.timescale || 1;
    offsets[i] = s.offset;
    sizes[i] = s.size;
    ctsUs[i] = Math.round((s.cts * 1_000_000) / ts);
    durationsUs[i] = Math.max(1, Math.round((s.duration * 1_000_000) / ts));
    isSync[i] = s.is_sync ? 1 : 0;
  }

  const description =
    kind === "video"
      ? extractBoxDescription(iso, trackId, "avcC") ??
        extractBoxDescription(iso, trackId, "hvcC")
      : extractBoxDescription(iso, trackId, "esds");

  return {
    trackId,
    codec,
    description,
    sampleRate,
    channelCount,
    count: n,
    offsets,
    sizes,
    ctsUs,
    durationsUs,
    isSync,
  };
}

async function fetchHttpRange(
  url: string,
  start: number,
  endInclusive: number
): Promise<{ data: ArrayBuffer; totalSize: number }> {
  const resp = await fetch(url, {
    headers: { Range: `bytes=${start}-${endInclusive}` },
  });
  if (!resp.ok && resp.status !== 206) {
    throw new Error(`Range fetch failed (${resp.status}) for ${url}`);
  }
  const cr = resp.headers.get("Content-Range");
  let totalSize = 0;
  if (cr) {
    const m = cr.match(/\/(\d+)$/);
    if (m) totalSize = Number(m[1]);
  }
  const data = await resp.arrayBuffer();
  const reqLen = endInclusive - start + 1;
  if (!totalSize) {
    totalSize = data.byteLength >= reqLen ? Infinity : start + data.byteLength;
  }
  return { data, totalSize };
}

/**
 * Parses ONLY the MP4 metadata (`moov` sample table) via HTTP Range requests
 * without loading video `mdat` payloads into JavaScript memory.
 */
export async function loadMp4MediaIndex(url: string): Promise<Mp4MediaIndex> {
  const iso = MP4Box.createFile(false);
  let readyInfo: MP4Info | null = null;
  let parseErr: string | null = null;

  iso.onReady = (info) => {
    readyInfo = info;
  };
  iso.onError = (e) => {
    parseErr = String(e);
  };

  let nextOffset = 0;
  let totalSize = Infinity;
  const CHUNK_SIZE = 256 * 1024;
  let steps = 0;

  while (!readyInfo && !parseErr && steps < 64 && nextOffset < totalSize) {
    steps++;
    const end = Number.isFinite(totalSize)
      ? Math.min(totalSize - 1, nextOffset + CHUNK_SIZE - 1)
      : nextOffset + CHUNK_SIZE - 1;
    const { data, totalSize: reportedTotal } = await fetchHttpRange(url, nextOffset, end);
    totalSize = reportedTotal;
    if (data.byteLength === 0) break;

    if (steps === 1 && data.byteLength >= 8) {
      const b = new Uint8Array(data, 0, 8);
      const isEbml =
        b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
      const magic = String.fromCharCode(b[0], b[1], b[2], b[3]);
      if (
        isEbml ||
        magic === "OggS" ||
        magic === "RIFF" ||
        magic === "fLaC" ||
        magic.startsWith("ID3")
      ) {
        throw new Error("Non-MP4 container cannot use MP4 range index");
      }
    }

    const ab = data as MP4ArrayBuffer;
    ab.fileStart = nextOffset;
    const advanced = iso.appendBuffer(ab);
    if (advanced === nextOffset) {
      nextOffset += data.byteLength;
    } else {
      nextOffset = advanced;
    }
  }
  iso.flush();

  if (parseErr) throw new Error(`MP4 index parse error: ${parseErr}`);
  if (!readyInfo) throw new Error("MP4 moov box not found via range scan");

  const info: MP4Info = readyInfo;
  const vMeta = info.videoTracks[0];
  const aMeta = info.audioTracks[0];

  const vSamples = vMeta ? iso.getTrackById(vMeta.id)?.samples ?? [] : [];
  const aSamples = aMeta ? iso.getTrackById(aMeta.id)?.samples ?? [] : [];

  const video =
    vMeta && vSamples.length > 0
      ? buildCompactTrack(iso, vMeta.id, vMeta.codec, vSamples, "video")
      : null;

  const audio =
    aMeta && aSamples.length > 0
      ? buildCompactTrack(
          iso,
          aMeta.id,
          aMeta.codec,
          aSamples,
          "audio",
          aMeta.audio?.sample_rate,
          aMeta.audio?.channel_count
        )
      : null;

  return {
    url,
    fileSize: Number.isFinite(totalSize) ? totalSize : 0,
    durationSec: info.timescale > 0 ? info.duration / info.timescale : 0,
    width: vMeta?.video?.width ?? 0,
    height: vMeta?.video?.height ?? 0,
    video,
    audio,
  };
}

export function findSampleIndexByTime(
  track: CompactTrackIndex,
  targetUs: number
): number {
  if (track.count === 0) return -1;
  let lo = 0;
  let hi = track.count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (track.ctsUs[mid] <= targetUs) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function findPrecedingSyncIndex(
  track: CompactTrackIndex,
  fromIdx: number
): number {
  let idx = Math.max(0, Math.min(track.count - 1, fromIdx));
  while (idx > 0 && track.isSync[idx] === 0) {
    idx--;
  }
  return idx;
}

export function findNextSyncIndex(
  track: CompactTrackIndex,
  afterIdx: number
): number {
  let idx = Math.max(0, afterIdx + 1);
  while (idx < track.count && track.isSync[idx] === 0) {
    idx++;
  }
  return idx;
}

/**
 * Bounded LRU cache of compressed byte slices (~4 MB max) so seeking/scrubbing
 * inside a GOP avoids duplicate HTTP range fetches while holding minimal RAM.
 */
export class BoundedRangeSliceCache {
  private map = new Map<string, Uint8Array>();
  private totalBytes = 0;
  private readonly maxBytes: number;

  constructor(maxBytes = 4 * 1024 * 1024) {
    this.maxBytes = maxBytes;
  }

  public async readRange(
    url: string,
    startByte: number,
    endByteInclusive: number
  ): Promise<Uint8Array> {
    const key = `${url}:${startByte}-${endByteInclusive}`;
    const hit = this.map.get(key);
    if (hit) {
      this.map.delete(key);
      this.map.set(key, hit);
      return hit;
    }

    const { data } = await fetchHttpRange(url, startByte, endByteInclusive);
    const bytes = new Uint8Array(data);
    this.map.set(key, bytes);
    this.totalBytes += bytes.byteLength;

    while (this.totalBytes > this.maxBytes && this.map.size > 1) {
      const oldestKey = this.map.keys().next().value;
      if (!oldestKey) break;
      const old = this.map.get(oldestKey)!;
      this.map.delete(oldestKey);
      this.totalBytes -= old.byteLength;
    }
    return bytes;
  }

  public getByteUsage(): number {
    return this.totalBytes;
  }

  public clear(): void {
    this.map.clear();
    this.totalBytes = 0;
  }
}

export async function fetchTrackSamplesRange(
  url: string,
  track: CompactTrackIndex,
  startIdx: number,
  endIdxInclusive: number,
  cache: BoundedRangeSliceCache
): Promise<Array<{ idx: number; data: Uint8Array }>> {
  const s = Math.max(0, startIdx);
  const e = Math.min(track.count - 1, endIdxInclusive);
  if (s > e) return [];

  let minByte = Infinity;
  let maxByte = 0;
  for (let i = s; i <= e; i++) {
    const off = track.offsets[i];
    const sz = track.sizes[i];
    if (off < minByte) minByte = off;
    if (off + sz - 1 > maxByte) maxByte = off + sz - 1;
  }
  if (!Number.isFinite(minByte) || maxByte < minByte) return [];

  // Coalesce closely packed samples (<= 1.5 MB span, <= 256 KB gap) to avoid dozens
  // of slow sequential HTTP range fetches on high-bitrate video segments.
  const out: Array<{ idx: number; data: Uint8Array }> = [];
  let batchStart = s;
  while (batchStart <= e) {
    let batchMin = track.offsets[batchStart];
    let batchMax = batchMin + track.sizes[batchStart] - 1;
    let batchEnd = batchStart;

    while (batchEnd + 1 <= e) {
      const nextOff = track.offsets[batchEnd + 1];
      const nextEnd = nextOff + track.sizes[batchEnd + 1] - 1;
      const candMin = Math.min(batchMin, nextOff);
      const candMax = Math.max(batchMax, nextEnd);
      const gap = nextOff > batchMax ? nextOff - batchMax : 0;
      if (candMax - candMin <= 1536 * 1024 && gap <= 256 * 1024) {
        batchMin = candMin;
        batchMax = candMax;
        batchEnd++;
      } else {
        break;
      }
    }

    const block = await cache.readRange(url, batchMin, batchMax);
    for (let i = batchStart; i <= batchEnd; i++) {
      const rel = track.offsets[i] - batchMin;
      out.push({
        idx: i,
        data: block.subarray(rel, rel + track.sizes[i]),
      });
    }
    batchStart = batchEnd + 1;
  }
  return out;
}

/**
 * Shared LRU cache of parsed MP4 MOOV indices + bounded compressed byte slice cache
 * shared between AudioEngine and VideoCompositor so zero MOOV metadata is duplicated.
 */
export class SharedMp4IndexCache {
  private readonly maxIndices: number;
  private indices = new Map<string, Promise<Mp4MediaIndex | null>>();
  private mediaUrls = new Map<string, Promise<string>>();
  public readonly sliceCache: BoundedRangeSliceCache;

  constructor(maxIndices = 16, maxSliceBytes = 8 * 1024 * 1024) {
    this.maxIndices = maxIndices;
    this.sliceCache = new BoundedRangeSliceCache(maxSliceBytes);
  }

  public getMediaUrl(
    key: string,
    path: string,
    resolver: (k: string, p: string) => Promise<string>
  ): Promise<string> {
    const cacheKey = `${key}::${path}`;
    const hit = this.mediaUrls.get(cacheKey);
    if (hit) return hit;
    const promise = resolver(key, path).catch((err) => {
      this.mediaUrls.delete(cacheKey);
      throw err;
    });
    this.mediaUrls.set(cacheKey, promise);
    while (this.mediaUrls.size > 64) {
      const oldest = this.mediaUrls.keys().next().value;
      if (!oldest) break;
      this.mediaUrls.delete(oldest);
    }
    return promise;
  }

  public getIndex(url: string): Promise<Mp4MediaIndex | null> {
    const existing = this.indices.get(url);
    if (existing) {
      this.indices.delete(url);
      this.indices.set(url, existing);
      return existing;
    }

    const promise = loadMp4MediaIndex(url).catch(() => null);
    this.indices.set(url, promise);
    while (this.indices.size > this.maxIndices) {
      const oldest = this.indices.keys().next().value;
      if (!oldest) break;
      this.indices.delete(oldest);
    }
    return promise;
  }

  public invalidate(url: string): void {
    this.indices.delete(url);
  }

  public clear(): void {
    this.indices.clear();
    this.mediaUrls.clear();
    this.sliceCache.clear();
  }
}

export const sharedMp4Cache = new SharedMp4IndexCache();
