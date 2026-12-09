import { useEffect, useRef, useState } from "react";
import { Mic, ShieldCheck, Square, Volume2 } from "lucide-react";
import {
  AudioMixSettings,
  defaultAudioMixSettings,
  Track,
} from "../model/project";

interface AudioPanelProps {
  tracks: Track[];
  audioMix?: AudioMixSettings;
  playheadSec: number;
  onTrackVolumeChange: (trackId: string, volume: number) => void;
  onToggleTrackMute: (trackId: string) => void;
  onUpdateAudioMix: (patch: Partial<AudioMixSettings>) => void;
  onSaveVoiceover: (
    pcmFloat32: Float32Array,
    sampleRate: number,
    clipName: string,
    startAtSec: number
  ) => Promise<void>;
  onError: (msg: string) => void;
}

export function AudioPanel({
  tracks,
  audioMix,
  playheadSec,
  onTrackVolumeChange,
  onToggleTrackMute,
  onUpdateAudioMix,
  onSaveVoiceover,
  onError,
}: AudioPanelProps) {
  const mix = audioMix ?? defaultAudioMixSettings();
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState("");
  const [isRecording, setIsRecording] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [recDurationSec, setRecDurationSec] = useState(0);
  const [clipLabel, setClipLabel] = useState("VoiceOver");

  const recStateRef = useRef<{
    stream: MediaStream;
    ctx: AudioContext;
    proc: ScriptProcessorNode;
    source: MediaStreamAudioSourceNode;
    analyser: AnalyserNode;
    chunks: Float32Array[];
    rafId: number;
    timerId: number;
    startPlayhead: number;
    startMs: number;
  } | null>(null);

  const refreshMics = async () => {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      const list = await navigator.mediaDevices.enumerateDevices();
      const inputs = list.filter((d) => d.kind === "audioinput");
      setMics(inputs);
      if (inputs.length > 0 && !selectedMicId) {
        setSelectedMicId(inputs[0].deviceId);
      }
    } catch {
      // ignore before mic permission
    }
  };

  useEffect(() => {
    void refreshMics();
    return () => {
      const s = recStateRef.current;
      if (s) {
        cancelAnimationFrame(s.rafId);
        window.clearInterval(s.timerId);
        s.proc.disconnect();
        s.source.disconnect();
        s.stream.getTracks().forEach((t) => t.stop());
        void s.ctx.close();
        recStateRef.current = null;
      }
    };
  }, []);

  const handleStartRec = async () => {
    if (isRecording || isSaving) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: selectedMicId
          ? { deviceId: { exact: selectedMicId }, echoCancellation: true, noiseSuppression: true }
          : { echoCancellation: true, noiseSuppression: true },
      });
      await refreshMics();

      const ctx = new AudioContext();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      const proc = ctx.createScriptProcessor(4096, 1, 1);
      const zeroGain = ctx.createGain();
      zeroGain.gain.value = 0;

      const chunks: Float32Array[] = [];
      proc.onaudioprocess = (ev) => {
        const input = ev.inputBuffer.getChannelData(0);
        chunks.push(new Float32Array(input));
      };

      source.connect(analyser);
      analyser.connect(proc);
      proc.connect(zeroGain);
      zeroGain.connect(ctx.destination);

      const levelBuf = new Float32Array(analyser.fftSize);
      const sampleMeter = () => {
        analyser.getFloatTimeDomainData(levelBuf);
        let peak = 0;
        for (let i = 0; i < levelBuf.length; i++) {
          const a = Math.abs(levelBuf[i]);
          if (a > peak) peak = a;
        }
        setMicLevel(Math.min(1, peak * 2.2));
        if (recStateRef.current) {
          recStateRef.current.rafId = requestAnimationFrame(sampleMeter);
        }
      };

      const startMs = performance.now();
      const timerId = window.setInterval(() => {
        setRecDurationSec((performance.now() - startMs) / 1000);
      }, 100);

      recStateRef.current = {
        stream,
        ctx,
        proc,
        source,
        analyser,
        chunks,
        rafId: requestAnimationFrame(sampleMeter),
        timerId,
        startPlayhead: playheadSec,
        startMs,
      };
      setRecDurationSec(0);
      setIsRecording(true);
    } catch (e) {
      onError(`Microphone access failed: ${String(e)}`);
    }
  };

  const handleStopRec = async () => {
    const s = recStateRef.current;
    if (!s) return;
    recStateRef.current = null;
    setIsRecording(false);
    setMicLevel(0);

    cancelAnimationFrame(s.rafId);
    window.clearInterval(s.timerId);
    s.proc.disconnect();
    s.source.disconnect();
    s.stream.getTracks().forEach((t) => t.stop());

    const sampleRate = s.ctx.sampleRate;
    const totalLen = s.chunks.reduce((acc, c) => acc + c.length, 0);
    const merged = new Float32Array(totalLen);
    let offset = 0;
    for (const c of s.chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    await s.ctx.close();

    if (totalLen < sampleRate * 0.1) {
      onError("Recording too short (< 0.1s).");
      return;
    }

    setIsSaving(true);
    try {
      await onSaveVoiceover(merged, sampleRate, clipLabel.trim() || "VoiceOver", s.startPlayhead);
    } catch (e) {
      onError(String(e));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-4 text-xs">
      <div className="space-y-2.5">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          Voice-Over Recorder (Audio 2)
        </h3>

        <label className="block space-y-1">
          <span className="text-zinc-400">Microphone Input</span>
          <select
            value={selectedMicId}
            onChange={(e) => setSelectedMicId(e.target.value)}
            disabled={isRecording}
            className="w-full rounded bg-zinc-950 border border-zinc-700 px-2 py-1 text-zinc-100"
          >
            {mics.length === 0 ? (
              <option value="">Default System Microphone</option>
            ) : (
              mics.map((m, idx) => (
                <option key={m.deviceId || idx} value={m.deviceId}>
                  {m.label || `Microphone ${idx + 1}`}
                </option>
              ))
            )}
          </select>
        </label>

        <label className="block space-y-1">
          <span className="text-zinc-400">Take Name</span>
          <input
            type="text"
            value={clipLabel}
            onChange={(e) => setClipLabel(e.target.value)}
            disabled={isRecording}
            className="w-full rounded bg-zinc-950 border border-zinc-700 px-2 py-1 text-zinc-100"
          />
        </label>

        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px] text-zinc-400">
            <span>Input Level</span>
            <span className="font-mono text-zinc-300">
              {isRecording ? `REC ${recDurationSec.toFixed(1)}s` : isSaving ? "Saving WAV..." : "Ready"}
            </span>
          </div>
          <div className="w-full h-3 bg-zinc-950 border border-zinc-800 rounded overflow-hidden">
            <div
              className={`h-full transition-all duration-75 ${
                micLevel > 0.85 ? "bg-red-500" : micLevel > 0.55 ? "bg-amber-400" : "bg-emerald-400"
              }`}
              style={{ width: `${Math.round(micLevel * 100)}%` }}
            />
          </div>
        </div>

        <button
          onClick={() => (isRecording ? void handleStopRec() : void handleStartRec())}
          disabled={isSaving}
          className={`w-full py-2 rounded font-medium flex items-center justify-center gap-2 ${
            isRecording
              ? "bg-red-600 hover:bg-red-500 text-white"
              : "bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-50"
          }`}
        >
          {isRecording ? <Square className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
          {isRecording
            ? "Stop & Add to Audio 2"
            : `Record Voice-Over @ ${playheadSec.toFixed(1)}s`}
        </button>
      </div>

      <div className="pt-3 border-t border-zinc-800 space-y-2.5">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          Track Mixer
        </h3>
        {tracks.map((tr) => (
          <div key={tr.id} className="space-y-1 bg-zinc-950/70 p-2 rounded border border-zinc-800/80">
            <div className="flex items-center justify-between">
              <span className="font-medium text-zinc-200">
                {tr.name} ({tr.id === "a1" ? "Music" : tr.id === "a2" ? "Voice" : tr.id.toUpperCase()})
              </span>
              <div className="flex items-center gap-2">
                <span className="font-mono text-[11px] text-zinc-400">
                  {Math.round(tr.volume * 100)}%
                </span>
                <button
                  onClick={() => onToggleTrackMute(tr.id)}
                  className={`px-1.5 py-0.5 rounded text-[10px] ${
                    tr.muted
                      ? "bg-red-950/70 text-red-300 border border-red-800"
                      : "bg-zinc-800 text-zinc-300"
                  }`}
                >
                  {tr.muted ? "Muted" : "Live"}
                </button>
              </div>
            </div>
            <input
              type="range"
              min={0}
              max={1.5}
              step={0.05}
              value={tr.volume}
              onChange={(e) => onTrackVolumeChange(tr.id, Number(e.target.value))}
              className="w-full accent-emerald-500"
            />
          </div>
        ))}
      </div>

      <div className="pt-3 border-t border-zinc-800 space-y-2.5">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
          Master Limiter & Ducking
        </h3>

        <label className="flex items-center justify-between bg-zinc-950 p-2 rounded border border-zinc-800 cursor-pointer">
          <div>
            <div className="text-zinc-200 font-medium">Master Limiter (-1.5 dB)</div>
            <div className="text-[10px] text-zinc-500">Prevents clipping when mixing tracks</div>
          </div>
          <input
            type="checkbox"
            checked={mix.limiterEnabled}
            onChange={(e) => onUpdateAudioMix({ limiterEnabled: e.target.checked })}
            className="accent-emerald-500"
          />
        </label>

        <div className="bg-zinc-950 p-2 rounded border border-zinc-800 space-y-2">
          <label className="flex items-center justify-between cursor-pointer">
            <div>
              <div className="text-zinc-200 font-medium flex items-center gap-1">
                <Volume2 className="w-3.5 h-3.5 text-blue-400" />
                Auto-Duck Music (A1) under Voice (A2)
              </div>
              <div className="text-[10px] text-zinc-500">
                Lowers Audio 1 smoothly whenever Audio 2 speaks
              </div>
            </div>
            <input
              type="checkbox"
              checked={mix.duckingEnabled}
              onChange={(e) => onUpdateAudioMix({ duckingEnabled: e.target.checked })}
              className="accent-blue-500"
            />
          </label>

          {mix.duckingEnabled && (
            <label className="block space-y-1">
              <span className="text-zinc-400 text-[11px]">
                Duck Attenuation: {mix.duckAmountDb} dB
              </span>
              <input
                type="range"
                min={-24}
                max={-3}
                step={1}
                value={mix.duckAmountDb}
                onChange={(e) => onUpdateAudioMix({ duckAmountDb: Number(e.target.value) })}
                className="w-full accent-blue-500"
              />
            </label>
          )}
        </div>
      </div>
    </div>
  );
}
