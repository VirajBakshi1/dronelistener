"use client";
import { useEffect } from "react";
import { useStore } from "@/lib/store";
import { useDroneSocket } from "@/lib/use-drone-socket";
import { useMic } from "@/lib/use-mic";
import { LevelMeter } from "@/components/level-meter";

export default function ListenPage() {
  const { socketRef } = useDroneSocket({ requestedRole: "listener" });
  const { phase, requestPermission } = useMic(socketRef);
  const myLabel = useStore((s) => s.myLabel);
  const myRole = useStore((s) => s.myRole);
  const recording = useStore((s) => s.recording);
  const status = useStore((s) => s.connectionStatus);

  // If the server promotes us to admin (e.g. previous admin disconnected and
  // grace expired), navigate there.
  useEffect(() => {
    if (myRole === "admin") location.replace("/admin");
  }, [myRole]);

  const stateText = (() => {
    if (status !== "open") return "Reconnecting…";
    if (recording.active) return "Recording";
    return "Waiting";
  })();

  return (
    <main className="flex-1 flex flex-col items-center justify-center px-6 py-10 text-center">
      <div className="text-xs uppercase tracking-widest text-neutral-500">DroneListen</div>
      <h1 className="mt-2 text-2xl sm:text-3xl font-semibold">
        {myLabel ? <>Connected as <span className="text-neutral-300">{myLabel}</span></> : "Connecting…"}
      </h1>

      <div className="mt-10 w-full max-w-sm">
        {phase.kind === "idle" && (
          <button
            type="button"
            onClick={requestPermission}
            className="w-full rounded-2xl bg-white text-black font-semibold py-4 text-lg active:bg-neutral-200"
          >
            Enable Microphone
          </button>
        )}
        {phase.kind === "checking" && <p className="text-neutral-300">Requesting microphone…</p>}
        {phase.kind === "needs-permission" && (
          <p className="text-amber-400">Allow microphone access to continue.</p>
        )}
        {phase.kind === "unsupported" && (
          <div className="rounded-xl border border-amber-700/40 bg-amber-950/40 p-4 text-amber-200 text-sm">
            <div className="font-semibold mb-1">Unsupported browser</div>
            {phase.reason}
          </div>
        )}
        {phase.kind === "error" && (
          <div className="rounded-xl border border-red-700/50 bg-red-950/40 p-4 text-red-200 text-sm">
            <div className="font-semibold mb-1">Microphone error</div>
            {phase.message}
            <button
              type="button"
              onClick={requestPermission}
              className="mt-3 rounded-lg bg-red-700 px-3 py-2 text-white text-sm"
            >
              Retry
            </button>
          </div>
        )}
        {phase.kind === "ready" && (
          <div className="space-y-4">
            <LevelMeter rms={phase.rms} peak={phase.peak} />
            <div className="flex items-center justify-center gap-2">
              <span
                className={`h-2.5 w-2.5 rounded-full ${
                  recording.active ? "bg-red-500 animate-pulse" : "bg-neutral-500"
                }`}
              />
              <span className="text-lg">{stateText}</span>
            </div>
          </div>
        )}
      </div>

      <p className="mt-12 text-xs text-neutral-500 max-w-sm">
        Keep this tab open and your screen on. The admin device controls when recording starts.
      </p>
    </main>
  );
}
