"use client";
import { useEffect, useState } from "react";
import { useStore } from "@/lib/store";
import { LevelMeter } from "./level-meter";
import { Spectrogram } from "./spectrogram";
import { ScoreBadge } from "./score-badge";
import type { DeviceInfo } from "@/lib/protocol";

type Props = {
  device: DeviceInfo;
  isMe: boolean;
  onRename(label: string): void;
  onDownload?(deviceId: string): void;
};

const STALE_LEVEL_MS = 1500;

export function DeviceCard({ device, isMe, onRename, onDownload }: Props) {
  const level = useStore((s) => s.levels[device.id]);
  const analysis = useStore((s) => s.analyses[device.id]);
  const recording = useStore((s) => s.recording);
  const sessionFolder = useStore((s) => s.sessionFolder);
  const [editing, setEditing] = useState(false);
  const [labelDraft, setLabelDraft] = useState(device.label);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => setLabelDraft(device.label), [device.label]);

  // Tick once a second so the "stale level" indicator updates.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, []);

  function commitRename() {
    setEditing(false);
    if (labelDraft.trim() && labelDraft !== device.label) onRename(labelDraft.trim());
  }

  const stale = !level || now - level.ts > STALE_LEVEL_MS;
  const rms = stale ? 0 : level!.rms;
  const peak = stale ? 0 : level!.peak;

  return (
    <div className="rounded-2xl border border-neutral-800 bg-neutral-900/60 p-4 sm:p-5 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          {editing ? (
            <input
              value={labelDraft}
              onChange={(e) => setLabelDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitRename();
                if (e.key === "Escape") {
                  setLabelDraft(device.label);
                  setEditing(false);
                }
              }}
              autoFocus
              className="w-full bg-neutral-800 rounded px-2 py-1 text-base"
            />
          ) : (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="text-left truncate text-base sm:text-lg font-semibold hover:underline"
              title="Click to rename"
            >
              {device.label}
            </button>
          )}
          <div className="mt-1 flex items-center gap-2 text-xs text-neutral-400">
            <span className="rounded bg-neutral-800 px-1.5 py-0.5 uppercase tracking-wider">
              {device.role}
            </span>
            {isMe && <span className="text-emerald-400">this device</span>}
            {stale && (
              <span className="text-red-400">no signal</span>
            )}
          </div>
        </div>
        {analysis && (
          <ScoreBadge
            score={analysis.score}
            centerHz={analysis.centerHz}
            bandwidthHz={analysis.bandwidthHz}
          />
        )}
      </div>

      <LevelMeter rms={rms} peak={peak} />

      <Spectrogram deviceId={device.id} height={70} />

      {analysis ? (
        <div className="space-y-1 text-xs font-mono">
          <div className="text-neutral-400">
            peak harmonic band: {Math.round(analysis.centerHz)} Hz ± {Math.round(analysis.bandwidthHz / 2)} Hz · PAPR {analysis.paprDb.toFixed(1)} dB · flatness {analysis.flatness.toFixed(2)}
          </div>
          {analysis.isDroneCandidate !== undefined && (
            <div
              className={
                analysis.isDroneCandidate
                  ? "text-emerald-300"
                  : "text-neutral-500"
              }
            >
              {analysis.isDroneCandidate ? "✓ drone candidate" : "✗ not a drone"} ·
              BPF {analysis.bpfHz ? Math.round(analysis.bpfHz) : 0} Hz · {analysis.harmonicCount ?? 0} harmonics ·
              persistence {((analysis.persistenceFraction ?? 0) * 100).toFixed(0)}%
              {typeof analysis.cepstrumPeak === "number" && ` · cepstrum ${analysis.cepstrumPeak.toFixed(2)}`}
            </div>
          )}
        </div>
      ) : recording.active ? (
        <div className="text-xs text-neutral-500">recording…</div>
      ) : sessionFolder ? (
        <div className="text-xs text-neutral-500">analyzing…</div>
      ) : null}

      {analysis && onDownload && (
        <button
          type="button"
          onClick={() => onDownload(device.id)}
          className="text-xs rounded-lg border border-neutral-700 hover:border-neutral-500 px-3 py-1.5"
        >
          Download WAV
        </button>
      )}
    </div>
  );
}
