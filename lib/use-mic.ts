"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { AudioCapture, buildAudioFrame, isAudioWorkletSupported } from "./audio-capture";
import type { DroneSocket } from "./ws-client";
import { useStore } from "./store";

export type MicPhase =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "unsupported"; reason: string }
  | { kind: "needs-permission" }
  | { kind: "ready"; rms: number; peak: number }
  | { kind: "error"; message: string };

/**
 * Owns a single AudioCapture instance for the page lifetime.
 *
 * Responsibilities:
 *  - request mic permission
 *  - publish the local level (10 Hz, set by AudioWorklet frame cadence)
 *  - send a 'level' control message to the server at 10 Hz
 *  - schedule streaming start at a target wall-clock timestamp
 *  - send PCM frames as binary WS messages while streaming is active
 */
export function useMic(socketRef: React.RefObject<DroneSocket | null>) {
  const recording = useStore((s) => s.recording);
  const captureRef = useRef<AudioCapture | null>(null);
  const startTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [phase, setPhase] = useState<MicPhase>({ kind: "idle" });

  const requestPermission = useCallback(async () => {
    setPhase({ kind: "checking" });
    if (!isAudioWorkletSupported()) {
      setPhase({
        kind: "unsupported",
        reason: "This browser does not support AudioWorklet. Please update or use a recent Chrome/Safari.",
      });
      return;
    }
    try {
      const cap = new AudioCapture();
      await cap.init();
      cap.onLevel(({ rms, peak }) => {
        setPhase({ kind: "ready", rms, peak });
      });
      cap.onFrame(({ pcm, captureTs }) => {
        const sock = socketRef.current;
        if (!sock) return;
        const seq = cap.nextSeq();
        sock.sendBinary(buildAudioFrame(seq, captureTs, pcm));
      });
      captureRef.current = cap;
      setPhase({ kind: "ready", rms: 0, peak: 0 });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setPhase({ kind: "error", message });
    }
  }, [socketRef]);

  // Push level updates to the admin at 10 Hz on a fixed interval. We keep a
  // ref pointing at the latest phase (synced inside an effect) so the
  // interval doesn't capture a stale closure or fire a send-per-render.
  const phaseRef = useRef<MicPhase>({ kind: "idle" });
  useEffect(() => {
    phaseRef.current = phase;
  });
  useEffect(() => {
    if (phase.kind !== "ready") return;
    const sock = socketRef.current;
    if (!sock) return;
    const id = setInterval(() => {
      const p = phaseRef.current;
      if (p.kind !== "ready") return;
      sock.send({ type: "level", rms: p.rms, peak: p.peak, ts: Date.now() });
    }, 100);
    return () => clearInterval(id);
  }, [phase.kind, socketRef]);

  // React to recording state: schedule start at targetStartMs, stop on stop.
  useEffect(() => {
    const cap = captureRef.current;
    if (!cap) return;
    if (recording.active && recording.targetStartMs) {
      const delay = Math.max(0, recording.targetStartMs - Date.now());
      if (startTimeoutRef.current) clearTimeout(startTimeoutRef.current);
      startTimeoutRef.current = setTimeout(() => {
        cap.startStreaming();
      }, delay);
    } else {
      if (startTimeoutRef.current) {
        clearTimeout(startTimeoutRef.current);
        startTimeoutRef.current = null;
      }
      cap.stopStreaming();
    }
  }, [recording.active, recording.targetStartMs]);

  useEffect(() => {
    return () => {
      if (startTimeoutRef.current) clearTimeout(startTimeoutRef.current);
      captureRef.current?.destroy();
      captureRef.current = null;
    };
  }, []);

  return { phase, requestPermission };
}
