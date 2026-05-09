"use client";
// Role chooser. Users explicitly pick whether they're the admin or a
// listener. The server is still single-admin: if you pick admin while one is
// already connected, the admin page will see role=listener on its welcome
// and bounce you to /listen.
import { useEffect, useState } from "react";

type Probe = {
  hasAdmin: boolean;
  deviceCount: number;
  recording: { active: boolean };
};

export default function HomePage() {
  const [probe, setProbe] = useState<Probe | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function tick() {
      try {
        const res = await fetch("/api/session", { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as Probe;
        if (!cancelled) {
          setProbe(data);
          setError(null);
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    }
    tick();
    const id = setInterval(tick, 2000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  const adminTaken = probe?.hasAdmin === true;

  return (
    <main className="flex-1 flex flex-col items-center justify-center px-6 py-10 text-center">
      <h1 className="text-3xl sm:text-5xl font-semibold tracking-tight">DroneListen</h1>
      <p className="mt-3 text-sm sm:text-base text-neutral-400 max-w-md">
        Synchronized acoustic surveillance across multiple devices.
      </p>

      <div className="mt-10 w-full max-w-sm space-y-3">
        <a
          href="/admin"
          aria-disabled={adminTaken ? "true" : undefined}
          className={
            "block w-full rounded-2xl px-4 py-4 text-lg font-semibold transition-colors " +
            (adminTaken
              ? "bg-neutral-800 text-neutral-500 cursor-not-allowed"
              : "bg-white text-black active:bg-neutral-200")
          }
          onClick={(e) => {
            if (adminTaken) e.preventDefault();
          }}
        >
          I&apos;m the admin
          {adminTaken && (
            <span className="ml-2 text-xs font-normal opacity-80">(taken)</span>
          )}
        </a>
        <a
          href="/listen"
          className="block w-full rounded-2xl border border-neutral-700 px-4 py-4 text-lg font-semibold active:bg-neutral-900"
        >
          I&apos;m a listener
        </a>
      </div>

      <p className="mt-8 text-xs text-neutral-500">
        {probe
          ? `${probe.deviceCount} device${probe.deviceCount === 1 ? "" : "s"} connected${probe.recording.active ? " · recording" : ""}`
          : "checking server…"}
      </p>
      {error && <p className="mt-2 text-xs text-red-400 font-mono">{error}</p>}

      <p className="mt-10 text-xs text-neutral-500 max-w-sm">
        Tip: open this URL on every device that should join. The host Mac
        printed the LAN address when the server started.
      </p>
    </main>
  );
}
