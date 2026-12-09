declare module "mp4box" {
  export interface MP4ArrayBuffer extends ArrayBuffer {
    fileStart: number;
  }

  export interface MP4Track {
    id: number;
    type: "video" | "audio" | string;
    codec: string;
    timescale: number;
    duration: number;
    nb_samples: number;
    video?: {
      width: number;
      height: number;
    };
    audio?: {
      sample_rate: number;
      channel_count: number;
      sample_size: number;
    };
  }

  export interface MP4Info {
    duration: number;
    timescale: number;
    tracks: MP4Track[];
    videoTracks: MP4Track[];
    audioTracks: MP4Track[];
  }

  export interface MP4Sample {
    track_id: number;
    is_sync: boolean;
    cts: number;
    dts: number;
    duration: number;
    timescale: number;
    offset: number;
    size: number;
    data: Uint8Array;
  }

  export interface ISOFile {
    onReady: ((info: MP4Info) => void) | null;
    onError: ((error: string) => void) | null;
    onSamples:
      | ((trackId: number, user: unknown, samples: MP4Sample[]) => void)
      | null;
    appendBuffer(data: MP4ArrayBuffer): number;
    start(): void;
    stop(): void;
    flush(): void;
    setExtractionOptions(
      trackId: number,
      user?: unknown,
      options?: { nbSamples?: number }
    ): void;
    getTrackById(id: number): {
      samples?: MP4Sample[];
      mdia?: {
        minf?: {
          stbl?: {
            stsd?: {
              entries?: Array<{
                avcC?: { write(stream: DataStreamInstance): void };
                hvcC?: { write(stream: DataStreamInstance): void };
                esds?: {
                  write(stream: DataStreamInstance): void;
                  esd?: {
                    findDescriptor(tag: number): {
                      findDescriptor(tag: number): {
                        data?: Uint8Array;
                      } | null;
                      data?: Uint8Array;
                    } | null;
                  };
                };
              }>;
            };
          };
        };
      };
    } | null;
  }

  export interface DataStreamInstance {
    buffer: ArrayBuffer;
  }

  export const DataStream: {
    BIG_ENDIAN: number;
    new (
      arrayBuffer?: ArrayBuffer,
      byteOffset?: number,
      endianness?: number
    ): DataStreamInstance;
  };

  export function createFile(keepMdatData?: boolean): ISOFile;
  export default {
    createFile,
    DataStream,
  };
}
