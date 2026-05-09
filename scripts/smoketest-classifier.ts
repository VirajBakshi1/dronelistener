// Sanity-check the algorithmic drone classifier against existing recordings.
// These are room-ambience captures (no actual drone), so we expect
// `isDroneCandidate` to be false everywhere. A pass means: no false positives.
import { promises as fs } from "node:fs";
import path from "node:path";
import { analyzeWav } from "../server/analysis";

async function main() {
  const root = "recordings";
  const sessions = await fs.readdir(root);
  for (const s of sessions) {
    const dir = path.join(root, s);
    const stat = await fs.stat(dir).catch(() => null);
    if (!stat?.isDirectory()) continue;
    const files = (await fs.readdir(dir)).filter((f) => f.endsWith(".wav"));
    if (files.length === 0) continue;
    console.log(`\n=== ${s} ===`);
    for (const f of files) {
      const out = await analyzeWav(path.join(dir, f));
      if (!out) {
        console.log(`  ${f}: <too short>`);
        continue;
      }
      console.log(
        `  ${f}: drone=${out.isDroneCandidate} bpf=${out.bpfHz?.toFixed(0)}Hz ` +
        `harmonics=${out.harmonicCount} persistence=${(out.persistenceFraction! * 100).toFixed(0)}% ` +
        `cepstrum=${out.cepstrumPeak?.toFixed(2)} ` +
        `score=${out.score.toFixed(2)} papr=${out.paprDb.toFixed(1)}dB`,
      );
    }
  }
}

main().catch((e) => {
  console.error("FAIL:", e);
  process.exit(1);
});
