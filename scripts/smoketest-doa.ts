// Smoke test for the new DoA pipeline. Loads an existing 3-device session
// and exercises both the fix path and the bearing-only fallback.
import { computeDoa } from "../server/doa";

const SESSION = "recordings/session_20260508_215800";
const DEVICES = [
  // Realistic phone-mesh: ~30 cm spacing (Nyquist ~570 Hz), so the drone BPF
  // band sits in the unaliased region.
  { deviceId: "android-xzyw", wavPath: `${SESSION}/device_Android-XZYW.wav`, position: { x: -0.15, y: 0 } },
  { deviceId: "android-0j41", wavPath: `${SESSION}/device_Android-0J41.wav`, position: { x: 0.15, y: 0 } },
  { deviceId: "mac-8n4s", wavPath: `${SESSION}/device_Mac-8N4S.wav`, position: { x: 0, y: 0.25 } },
];

async function main() {
  console.log("=== fix mode (3 devices, no analyzer hint) ===");
  const r1 = await computeDoa(DEVICES);
  console.log(JSON.stringify(r1, null, 2));

  console.log("\n=== fix mode (3 devices, with analyzer band hint) ===");
  const r2 = await computeDoa(DEVICES, { centerHz: 600, bandwidthHz: 400 });
  console.log(JSON.stringify(r2, (k, v) => (k === "track" && Array.isArray(v) ? `[${v.length} pts]` : v), 2));

  console.log("\n=== bearing mode (2 devices) ===");
  const r3 = await computeDoa(DEVICES.slice(0, 2), { centerHz: 600, bandwidthHz: 400 });
  console.log(JSON.stringify(r3, null, 2));
}

main().catch((e) => {
  console.error("smoke FAIL:", e);
  process.exit(1);
});
