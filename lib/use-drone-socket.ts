"use client";
import { useEffect, useRef } from "react";
import { DroneSocket } from "./ws-client";
import { useStore } from "./store";
import type { Role, ServerMessage } from "./protocol";

/**
 * Opens a single DroneSocket per page-mount, wires server messages into the
 * Zustand store, and exposes the socket via a ref. Pages call `socketRef.current.send(...)`
 * to talk to the server. Auto-reconnects on disconnect.
 *
 * Pass `requestedRole` to tell the server which role the user picked on the
 * home chooser page. The server still gets the final say (only one admin).
 */
export function useDroneSocket(opts: { requestedRole?: Role } = {}): { socketRef: React.RefObject<DroneSocket | null> } {
  const socketRef = useRef<DroneSocket | null>(null);
  const setSelf = useStore((s) => s.setSelf);
  const setStatus = useStore((s) => s.setStatus);
  const setDevices = useStore((s) => s.setDevices);
  const setRecording = useStore((s) => s.setRecording);
  const setLevel = useStore((s) => s.setLevel);
  const pushSpectrum = useStore((s) => s.pushSpectrum);
  const setAnalysis = useStore((s) => s.setAnalysis);
  const setSessionSummary = useStore((s) => s.setSessionSummary);
  const setDoa = useStore((s) => s.setDoa);

  const requestedRole = opts.requestedRole;
  useEffect(() => {
    const sock = new DroneSocket({ requestedRole });
    socketRef.current = sock;

    const offStatus = sock.onStatus(setStatus);
    const off = sock.on((msg: ServerMessage) => {
      switch (msg.type) {
        case "welcome":
          setSelf(msg.deviceId, msg.label, msg.role);
          break;
        case "device-list":
          setDevices(msg.devices);
          break;
        case "recording-state":
          setRecording(msg.state);
          break;
        case "start":
          setRecording({
            active: true,
            sessionId: msg.sessionId,
            startedAt: msg.targetStartMs,
            targetStartMs: msg.targetStartMs,
          });
          break;
        case "stop":
          setRecording({
            active: false,
            sessionId: null,
            startedAt: null,
            targetStartMs: null,
          });
          break;
        case "level":
          setLevel(msg.deviceId, { rms: msg.rms, peak: msg.peak, ts: msg.ts });
          break;
        case "spectrum":
          pushSpectrum(msg.deviceId, { bins: msg.bins, ts: msg.ts });
          break;
        case "analysis":
          setAnalysis(msg.result);
          break;
        case "session-summary":
          setSessionSummary(msg.folder, msg.results);
          break;
        case "doa":
          setDoa(msg.result);
          break;
      }
    });

    sock.connect();
    return () => {
      off();
      offStatus();
      sock.close();
    };
  }, [
    requestedRole,
    setSelf,
    setStatus,
    setDevices,
    setRecording,
    setLevel,
    pushSpectrum,
    setAnalysis,
    setSessionSummary,
    setDoa,
  ]);

  return { socketRef };
}
