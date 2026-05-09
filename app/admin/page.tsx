"use client";
import { useEffect, useMemo, useState } from "react";
import { useStore } from "@/lib/store";
import { useDroneSocket } from "@/lib/use-drone-socket";
import { useMic } from "@/lib/use-mic";
import { useGeoStore, useHydrateGeoStore } from "@/lib/geometry-store";
import { DeviceCard } from "@/components/device-card";
import { MeshCanvas } from "@/components/mesh-canvas";
import { DoaReadout } from "@/components/doa-readout";

const CONTROL_ONLY_KEY = "dronelisten.admin.controlOnly.v1";

export default function AdminPage() {
  useHydrateGeoStore();
  const { socketRef } = useDroneSocket({ requestedRole: "admin" });
  const { phase, requestPermission } = useMic(socketRef);
  const myRole = useStore((s) => s.myRole);
  const myDeviceId = useStore((s) => s.myDeviceId);
  const devices = useStore((s) => s.devices);
  const recording = useStore((s) => s.recording);
  const status = useStore((s) => s.connectionStatus);
  const analyses = useStore((s) => s.analyses);
  const sessionFolder = useStore((s) => s.sessionFolder);
  const [now, setNow] = useState(() => Date.now());
  // "Control-only admin" — when true, this device runs the session UI but
  // does not contribute audio. Useful when the admin laptop is far from the
  // listening array, or when the admin's mic is unreliable. Persisted so a
  // reload doesn't re-prompt for mic permission unnecessarily.
  const [controlOnly, setControlOnly] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    try { return localStorage.getItem(CONTROL_ONLY_KEY) === "1"; } catch { return false; }
  });
  function setControlOnlyPersist(v: boolean): void {
    setControlOnly(v);
    try { localStorage.setItem(CONTROL_ONLY_KEY, v ? "1" : "0"); } catch { /* ignore */ }
  }

  // If the server says we're a listener, bounce to /listen.
  useEffect(() => {
    if (myRole === "listener") location.replace("/listen");
  }, [myRole]);

  // Session timer ticks while recording. Pinned to recording.startedAt so the
  // value is correct even if the page rerenders mid-flight.
  useEffect(() => {
    if (!recording.active) return;
    const id = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(id);
  }, [recording.active]);

  // Whenever the admin moves a pin or changes scale, push the layout to the
  // server so DOA can use the latest positions when this session ends.
  const positions = useGeoStore((s) => s.positions);
  useEffect(() => {
    const sock = socketRef.current;
    if (!sock) return;
    sock.send({ type: "set-positions", positions });
  }, [positions, socketRef]);

  const elapsedMs = recording.active && recording.startedAt
    ? Math.max(0, now - recording.startedAt)
    : 0;
  const elapsed = formatElapsed(elapsedMs);

  const sortedDevices = useMemo(() => {
    return [...devices].sort((a, b) => {
      // admin first, then by lastSeen ascending (oldest at top)
      if (a.role !== b.role) return a.role === "admin" ? -1 : 1;
      return a.lastSeen - b.lastSeen;
    });
  }, [devices]);

  function startRecording() {
    socketRef.current?.send({ type: "start-request" });
  }
  function stopRecording() {
    socketRef.current?.send({ type: "stop-request" });
  }
  function rename(deviceId: string, label: string) {
    socketRef.current?.send({ type: "rename", deviceId, label });
  }
  function downloadWav(deviceId: string) {
    const a = analyses[deviceId];
    if (!a) return;
    const path = a.wavPath.replace(/^recordings\//, "");
    window.open(`/api/recordings/${encodeURI(path)}`, "_blank");
  }
  function downloadSessionJson() {
    if (!sessionFolder) return;
    const url = `/api/recordings/${encodeURI(sessionFolder.replace(/^recordings\//, ""))}/session.json`;
    window.open(url, "_blank");
  }

  const levels = useStore((s) => s.levels);
  const adminMicReady = phase.kind === "ready";
  const wsOpen = status === "open";
  const listenerCount = devices.filter((d) => d.role === "listener").length;
  const listenersWithMic = devices.filter(
    (d) => d.role === "listener" && levels[d.id] && Date.now() - levels[d.id].ts < 2000,
  ).length;
  // When control-only, the admin's own mic doesn't count toward "ready"; we
  // just need at least one listener with mic ready to have something to
  // record from.
  const adminContributes = !controlOnly && adminMicReady;
  const totalReady = (adminContributes ? 1 : 0) + listenersWithMic;
  const totalDevices = devices.length;
  const haveCaptureSource = controlOnly ? listenersWithMic > 0 : adminMicReady;
  const canStart = !recording.active && wsOpen && haveCaptureSource && totalDevices > 0;

  return (
    <main className="flex-1 px-4 py-6 sm:px-6 sm:py-8 max-w-5xl mx-auto w-full">
      <header className="flex items-center justify-between gap-4">
        <div>
          <div className="text-xs uppercase tracking-widest text-neutral-500">DroneListen · admin</div>
          <h1 className="text-xl sm:text-2xl font-semibold mt-1">Session control</h1>
        </div>
        <div className="text-right">
          <div className="text-3xl sm:text-4xl font-mono tabular-nums text-neutral-200">{elapsed}</div>
          <div className="text-xs text-neutral-500">{devices.length} {devices.length === 1 ? "device" : "devices"}</div>
        </div>
      </header>

      <div className="mt-6 rounded-2xl border border-neutral-800 bg-neutral-900/60 p-4 space-y-3">
        <label className="flex items-center gap-2 text-sm text-neutral-200">
          <input
            type="checkbox"
            checked={controlOnly}
            onChange={(e) => setControlOnlyPersist(e.target.checked)}
            className="h-4 w-4 accent-emerald-500"
          />
          <span>Control-only — don&apos;t capture audio from this device</span>
        </label>
        <p className="text-xs text-neutral-500 -mt-1 ml-6">
          Use this when the admin laptop is far from the array, or you don&apos;t want it contributing to the recording.
        </p>
        {!controlOnly && phase.kind !== "ready" && (
          <div className="pt-1">
            {phase.kind === "idle" && (
              <button
                type="button"
                onClick={requestPermission}
                className="w-full rounded-xl bg-white text-black font-semibold py-3 text-base"
              >
                Enable Admin Microphone
              </button>
            )}
            {phase.kind === "checking" && <p className="text-neutral-300">Requesting microphone…</p>}
            {phase.kind === "unsupported" && <p className="text-amber-300">{phase.reason}</p>}
            {phase.kind === "error" && <p className="text-red-300">{phase.message}</p>}
          </div>
        )}
      </div>

      <div className="mt-6">
        {recording.active ? (
          <button
            type="button"
            onClick={stopRecording}
            className="w-full rounded-2xl bg-red-600 hover:bg-red-500 text-white font-semibold py-6 text-2xl active:bg-red-700 transition-colors"
          >
            Stop Recording
          </button>
        ) : (
          <button
            type="button"
            onClick={startRecording}
            disabled={!canStart}
            className="w-full rounded-2xl bg-emerald-600 hover:bg-emerald-500 disabled:bg-emerald-900 disabled:text-emerald-200/60 text-white font-semibold py-6 text-2xl active:bg-emerald-700 transition-colors shadow-lg shadow-emerald-900/40"
          >
            Start Recording on All Devices
          </button>
        )}

        {!recording.active && (
          <ul className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
            <Check ok={wsOpen} label={wsOpen ? "Connected to server" : "Connecting…"} />
            <Check
              ok={controlOnly ? true : adminMicReady}
              label={
                controlOnly
                  ? "Admin in control-only mode"
                  : adminMicReady
                    ? "Admin mic ready"
                    : "Admin mic not enabled"
              }
            />
            <Check
              ok={listenersWithMic > 0 || (listenerCount === 0 && !controlOnly)}
              warn={controlOnly ? listenersWithMic === 0 : listenerCount === 0}
              label={
                listenerCount === 0
                  ? controlOnly
                    ? "No listener devices yet — required in control-only mode"
                    : "No listener devices yet"
                  : `${listenersWithMic}/${listenerCount} listener${listenerCount === 1 ? "" : "s"} with mic ready`
              }
            />
          </ul>
        )}
        {!recording.active && totalDevices > 0 && totalReady < totalDevices && (
          <p className="mt-2 text-xs text-amber-300">
            Tip: you can start now — devices without mic enabled won&apos;t contribute audio. Wait until they&apos;re ready for a complete capture.
          </p>
        )}
      </div>

      {sessionFolder && !recording.active && (
        <div className="mt-4">
          <button
            type="button"
            onClick={downloadSessionJson}
            className="text-sm rounded-lg border border-neutral-700 hover:border-neutral-500 px-3 py-2"
          >
            Download Session JSON
          </button>
          <span className="ml-3 text-xs text-neutral-500 font-mono">{sessionFolder}</span>
        </div>
      )}

      <section className="mt-6 grid gap-4 md:grid-cols-[1fr_minmax(0,16rem)]">
        <MeshCanvas devices={sortedDevices} locked={recording.active} />
        <DoaReadout />
      </section>

      <section className="mt-6 grid grid-cols-1 md:grid-cols-2 gap-4">
        {sortedDevices.map((d) => (
          <DeviceCard
            key={d.id}
            device={d}
            isMe={d.id === myDeviceId}
            onRename={(label) => rename(d.id, label)}
            onDownload={downloadWav}
          />
        ))}
        {sortedDevices.length === 0 && (
          <p className="text-neutral-500 text-sm">No devices connected yet. Open the URL on more phones to join.</p>
        )}
      </section>
    </main>
  );
}

function formatElapsed(ms: number): string {
  const total = Math.floor(ms / 1000);
  const m = Math.floor(total / 60).toString().padStart(2, "0");
  const s = (total % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

function Check({ ok, label, warn = false }: { ok: boolean; label: string; warn?: boolean }) {
  const tone = ok
    ? "border-emerald-700 bg-emerald-950/50 text-emerald-200"
    : warn
      ? "border-amber-700 bg-amber-950/40 text-amber-200"
      : "border-neutral-700 bg-neutral-900 text-neutral-400";
  return (
    <li className={`rounded-lg border px-3 py-2 flex items-center gap-2 ${tone}`}>
      <span aria-hidden>{ok ? "✓" : warn ? "!" : "•"}</span>
      <span>{label}</span>
    </li>
  );
}
