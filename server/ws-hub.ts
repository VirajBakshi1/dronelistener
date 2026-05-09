// Routes WebSocket messages between connected devices and the session state.
// Binary frames (audio) are forwarded to the recorder; JSON messages are
// dispatched here.
import { promises as fs } from "node:fs";
import path from "node:path";
import type { WebSocket, WebSocketServer } from "ws";
import { AUDIO_HEADER_BYTES, AUDIO_MAGIC } from "../lib/protocol";
import type { AnalysisResult, ClientMessage, ServerMessage } from "../lib/protocol";
import { session } from "./session";
import { recorder } from "./recorder";
import { analyzeWav } from "./analysis";
import { computeDoa, type DoaInput } from "./doa";
import { clearAllLiveSpectrum, clearLiveSpectrum, pushPcmAndMaybeEmit } from "./live-spectrum";

type Conn = WebSocket & { deviceId?: string };

const conns = new Map<string, Conn>();

export function attachWsHub(wss: WebSocketServer): void {
  // Run adaptive frequency tuning + write session.json once recorder finalizes.
  recorder.onSessionFinalized(async (folder, sessionId, files) => {
    const results: AnalysisResult[] = [];
    for (const f of files) {
      try {
        const out = await analyzeWav(f.filePath);
        if (!out) continue;
        const result: AnalysisResult = {
          deviceId: f.deviceId,
          centerHz: out.centerHz,
          bandwidthHz: out.bandwidthHz,
          score: out.score,
          paprDb: out.paprDb,
          flatness: out.flatness,
          wavPath: f.filePath,
        };
        results.push(result);
        broadcastJson({ type: "analysis", result });
      } catch (err) {
        console.error("analysis failed for", f.filePath, err);
      }
    }
    // Detection gate: structural drone classifier (cepstrum + HPS + temporal
    // persistence — see server/classifier.ts). A device passes only if its
    // recording showed an evenly-spaced harmonic comb that persisted across
    // frames, which discriminates rotor sound from generic tonal noise.
    const detected = new Set(
      results.filter((r) => r.isDroneCandidate === true).map((r) => r.deviceId),
    );

    // Aggregate analyzer band: median centerHz / bandwidthHz across detected
    // devices. The analyzer chooses per-device because mic placement varies,
    // but for GCC-PHAT we need a single band common to all.
    const detectedAnalyses = results.filter((r) => detected.has(r.deviceId));
    const aggBand = aggregateBand(detectedAnalyses);

    let doaResult = null as Awaited<ReturnType<typeof computeDoa>>;
    const positioned: DoaInput[] = files
      .filter((f) => session.positions[f.deviceId] && detected.has(f.deviceId))
      .map((f) => ({
        deviceId: f.deviceId,
        wavPath: f.filePath,
        position: session.positions[f.deviceId],
      }));
    if (positioned.length >= 2) {
      try {
        doaResult = await computeDoa(positioned, aggBand);
      } catch (err) {
        console.error("computeDoa failed", err);
      }
    } else {
      doaResult = {
        mode: "no-detection",
        confidence: 0,
        pairCount: 0,
        detectedDevices: [...detected],
        bandHz: aggBand.centerHz
          ? { low: Math.max(50, aggBand.centerHz - (aggBand.bandwidthHz ?? 0)), high: aggBand.centerHz + (aggBand.bandwidthHz ?? 0) }
          : { low: 100, high: 8000 },
        spatialNyquistHz: Infinity,
        aliasingWarning: false,
        reason:
          detected.size < 2
            ? "fewer than 2 devices passed the detection gate"
            : "fewer than 2 detected devices have positions set",
      };
    }
    broadcastJson({ type: "doa", result: doaResult });

    const summary = {
      sessionId,
      folder,
      generatedAt: new Date().toISOString(),
      devices: files.map((f) => ({
        deviceId: f.deviceId,
        label: f.label,
        wavPath: f.filePath,
        position: session.positions[f.deviceId] ?? null,
      })),
      results,
      doa: doaResult,
    };
    try {
      await fs.writeFile(path.join(folder, "session.json"), JSON.stringify(summary, null, 2));
    } catch (err) {
      console.error("failed to write session.json", err);
    }
    broadcastJson({ type: "session-summary", sessionId, folder, results });
  });

  wss.on("connection", (rawSocket) => {
    const sock = rawSocket as Conn;
    // The `ws` server delivers binary frames as Node Buffer by default. Don't
    // override binaryType here — doing so would yield ArrayBuffer and break
    // our Buffer-based handleBinary parsing.

    sock.on("message", (raw, isBinary) => {
      if (isBinary) {
        // Defensive: handle Buffer | ArrayBuffer | Buffer[] uniformly.
        let buf: Buffer;
        if (Buffer.isBuffer(raw)) buf = raw;
        else if (Array.isArray(raw)) buf = Buffer.concat(raw as Buffer[]);
        else buf = Buffer.from(raw as ArrayBuffer);
        handleBinary(sock, buf);
        return;
      }
      try {
        const text = typeof raw === "string"
          ? raw
          : Buffer.isBuffer(raw)
            ? raw.toString("utf8")
            : Buffer.from(raw as ArrayBuffer).toString("utf8");
        const msg = JSON.parse(text) as ClientMessage;
        handleJson(sock, msg);
      } catch {
        sendJson(sock, { type: "error", message: "invalid JSON" });
      }
    });

    sock.on("close", () => {
      const id = sock.deviceId;
      if (!id) return;
      conns.delete(id);
      clearLiveSpectrum(id);
      // No auto-promotion: when admin disconnects and grace expires, the
      // session simply has no admin until someone visits / and picks admin.
      session.removeDevice(id, () => {
        broadcastDeviceList();
      });
      broadcastDeviceList();
    });
  });
}

function handleJson(sock: Conn, msg: ClientMessage): void {
  switch (msg.type) {
    case "hello": {
      const dev = session.registerDevice({
        existingToken: msg.adminToken,
        userAgent: msg.userAgent,
        requestedRole: msg.requestedRole,
      });
      sock.deviceId = dev.id;
      conns.set(dev.id, sock);
      sendJson(sock, {
        type: "welcome",
        deviceId: dev.id,
        role: dev.role,
        label: dev.label,
        adminToken: dev.adminToken,
      });
      // Send current recording state immediately so a freshly joining device
      // catches up to an in-flight session.
      sendJson(sock, { type: "recording-state", state: session.recording });
      broadcastDeviceList();
      break;
    }
    case "rename": {
      if (!sock.deviceId || sock.deviceId !== session.adminId) return; // only admin can rename
      if (session.setLabel(msg.deviceId, msg.label)) broadcastDeviceList();
      break;
    }
    case "start-request": {
      if (!sock.deviceId || sock.deviceId !== session.adminId) return;
      if (session.recording.active) return;
      const { sessionId, targetStartMs, folder } = session.startRecording();
      recorder.openSession(folder);
      broadcastJson({ type: "start", sessionId, targetStartMs });
      broadcastJson({ type: "recording-state", state: session.recording });
      break;
    }
    case "stop-request": {
      if (!sock.deviceId || sock.deviceId !== session.adminId) return;
      if (!session.recording.active) return;
      const { sessionId, folder } = session.stopRecording();
      clearAllLiveSpectrum();
      broadcastJson({ type: "recording-state", state: session.recording });
      if (sessionId && folder) {
        // Give devices a moment to flush their last frames, then finalize.
        setTimeout(() => {
          recorder.closeSession(folder, sessionId).catch((err) => {
            console.error("recorder.closeSession failed", err);
          });
        }, 1000);
        broadcastJson({ type: "stop", sessionId });
      }
      break;
    }
    case "set-positions": {
      if (!sock.deviceId || sock.deviceId !== session.adminId) return;
      session.setPositions(msg.positions);
      break;
    }
    case "level": {
      if (!sock.deviceId) return;
      // Only the admin needs other devices' levels; everyone else only needs
      // their own (computed locally). So forward to admin only.
      const admin = session.adminId ? conns.get(session.adminId) : null;
      if (admin) {
        sendJson(admin, {
          type: "level",
          deviceId: sock.deviceId,
          rms: msg.rms,
          peak: msg.peak,
          ts: msg.ts,
        });
      }
      break;
    }
  }
}

function handleBinary(sock: Conn, buf: Buffer): void {
  if (!sock.deviceId) return;
  if (buf.byteLength < AUDIO_HEADER_BYTES) return;
  const magic = buf.readUInt32LE(0);
  if (magic !== AUDIO_MAGIC) return;
  const seq = buf.readUInt32LE(4);
  const captureTs = buf.readDoubleLE(8);
  const pcm = buf.subarray(AUDIO_HEADER_BYTES);
  recorder.appendFrame(sock.deviceId, seq, captureTs, pcm);

  // Push to the rolling FFT buffer; if it's time to emit, send to admin only.
  const spec = pushPcmAndMaybeEmit(sock.deviceId, pcm);
  if (spec) {
    sendToAdmin({ type: "spectrum", deviceId: sock.deviceId, bins: spec.bins, ts: spec.ts });
  }
}

export function broadcastDeviceList(): void {
  broadcastJson({ type: "device-list", devices: session.listSerializable() });
}

export function sendToAdmin(msg: ServerMessage): void {
  if (!session.adminId) return;
  const sock = conns.get(session.adminId);
  if (sock) sendJson(sock, msg);
}

function broadcastJson(msg: ServerMessage): void {
  const text = JSON.stringify(msg);
  for (const sock of conns.values()) {
    if (sock.readyState === 1 /* OPEN */) sock.send(text);
  }
}

function sendJson(sock: Conn, msg: ServerMessage): void {
  if (sock.readyState !== 1) return;
  sock.send(JSON.stringify(msg));
}

function aggregateBand(
  analyses: AnalysisResult[],
): { centerHz?: number; bandwidthHz?: number } {
  if (analyses.length === 0) return {};
  const centers = analyses.map((a) => a.centerHz).sort((a, b) => a - b);
  const bws = analyses.map((a) => a.bandwidthHz).sort((a, b) => a - b);
  const mid = (xs: number[]) => xs[Math.floor(xs.length / 2)];
  return { centerHz: mid(centers), bandwidthHz: mid(bws) };
}
