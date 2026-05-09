// In-memory session state. Single-process: this app is meant to run on one
// Mac host, so a module-level singleton is appropriate.
import { randomUUID } from "node:crypto";
import type { DeviceInfo, RecordingState } from "../lib/protocol";

export type DeviceConn = DeviceInfo & {
  // Connection-level extras held only on the server. Not exposed via DeviceInfo.
  adminToken: string;
};

const ADMIN_GRACE_MS = 30_000;

class SessionState {
  devices = new Map<string, DeviceConn>();
  adminId: string | null = null;
  // When the admin disconnects we hold their slot for ADMIN_GRACE_MS and only
  // promote a new admin once the timer expires.
  adminGraceUntil = 0;
  pendingAdminTimer: NodeJS.Timeout | null = null;
  // Token of the most recently disconnected admin, kept across the grace
  // window so a reload/reconnect from the same browser can reclaim admin.
  lastAdminToken: string | null = null;
  recording: RecordingState = {
    active: false,
    sessionId: null,
    startedAt: null,
    targetStartMs: null,
  };

  // Used by recorder.ts to look up live writers.
  recordingFolder: string | null = null;

  // Admin-supplied 2D positions for each device (meters), used by DOA.
  positions: Record<string, { x: number; y: number }> = {};

  listSerializable(): DeviceInfo[] {
    return [...this.devices.values()].map(({ adminToken, ...rest }) => rest);
  }

  registerDevice(opts: { existingToken?: string; userAgent?: string; requestedRole?: "admin" | "listener" }): DeviceConn {
    const id = randomUUID();
    const label = autoLabel(opts.userAgent);
    const isReturningAdmin =
      !!opts.existingToken &&
      this.adminId === null &&
      (this.adminTokenMatches(opts.existingToken) || opts.existingToken === this.lastAdminToken);

    // The page intent (?role=admin) is the primary signal. We only assign
    // admin if the slot is open AND either the user asked for it or they're
    // a returning admin reclaiming through grace.
    const wantsAdmin =
      this.adminId === null &&
      (opts.requestedRole === "admin" || isReturningAdmin) &&
      (this.adminGraceUntil === 0 || isReturningAdmin);

    const role = wantsAdmin ? "admin" : "listener";
    // Keep the prior token for a returning admin so localStorage stays valid;
    // otherwise mint a fresh one (listeners get a token they never use).
    const adminToken = isReturningAdmin && opts.existingToken ? opts.existingToken : randomUUID();

    const dev: DeviceConn = {
      id,
      label,
      role,
      connected: true,
      lastSeen: Date.now(),
      adminToken,
    };
    this.devices.set(id, dev);

    if (role === "admin") {
      this.adminId = id;
      this.clearAdminGrace();
      this.lastAdminToken = adminToken;
    }
    return dev;
  }

  removeDevice(id: string, onAdminGraceExpired: () => void): void {
    const dev = this.devices.get(id);
    if (!dev) return;
    this.devices.delete(id);
    if (this.adminId === id) {
      this.adminId = null;
      this.adminGraceUntil = Date.now() + ADMIN_GRACE_MS;
      // Stash the token so a reload from the same browser can reclaim admin.
      this.lastAdminToken = dev.adminToken;
      // After grace, promote oldest listener (if any) by surfacing a callback;
      // server.ts will issue a fresh welcome to that connection.
      if (this.pendingAdminTimer) clearTimeout(this.pendingAdminTimer);
      this.pendingAdminTimer = setTimeout(() => {
        this.adminGraceUntil = 0;
        this.pendingAdminTimer = null;
        this.lastAdminToken = null;
        onAdminGraceExpired();
      }, ADMIN_GRACE_MS);
    }
  }

  promoteOldestListener(): DeviceConn | null {
    if (this.adminId !== null) return null;
    const listeners = [...this.devices.values()].filter((d) => d.role === "listener");
    if (listeners.length === 0) return null;
    listeners.sort((a, b) => a.lastSeen - b.lastSeen);
    const next = listeners[0];
    next.role = "admin";
    this.adminId = next.id;
    this.clearAdminGrace();
    this.lastAdminToken = next.adminToken;
    return next;
  }

  setLabel(id: string, label: string): boolean {
    const dev = this.devices.get(id);
    if (!dev) return false;
    dev.label = label.slice(0, 64);
    return true;
  }

  setPositions(map: Record<string, { x: number; y: number }>): void {
    // Replace wholesale — admin client always sends the full layout.
    this.positions = {};
    for (const [id, p] of Object.entries(map)) {
      if (typeof p?.x === "number" && typeof p?.y === "number") {
        this.positions[id] = { x: p.x, y: p.y };
      }
    }
  }

  startRecording(): { sessionId: string; targetStartMs: number; folder: string } {
    const targetStartMs = Date.now() + 500;
    const sessionId = sessionTimestamp();
    const folder = `recordings/session_${sessionId}`;
    this.recording = { active: true, sessionId, startedAt: targetStartMs, targetStartMs };
    this.recordingFolder = folder;
    return { sessionId, targetStartMs, folder };
  }

  stopRecording(): { sessionId: string | null; folder: string | null } {
    const out = { sessionId: this.recording.sessionId, folder: this.recordingFolder };
    this.recording = { active: false, sessionId: null, startedAt: null, targetStartMs: null };
    this.recordingFolder = null;
    return out;
  }

  private adminTokenMatches(token: string): boolean {
    // We do not persist tokens across server restarts; a returning admin from
    // before a restart simply gets a fresh token and listener role.
    for (const dev of this.devices.values()) {
      if (dev.adminToken === token) return true;
    }
    return false;
  }

  private clearAdminGrace(): void {
    this.adminGraceUntil = 0;
    if (this.pendingAdminTimer) {
      clearTimeout(this.pendingAdminTimer);
      this.pendingAdminTimer = null;
    }
  }
}

function autoLabel(userAgent?: string): string {
  const ua = (userAgent ?? "").toLowerCase();
  let prefix = "Device";
  if (ua.includes("iphone")) prefix = "iPhone";
  else if (ua.includes("ipad")) prefix = "iPad";
  else if (ua.includes("android")) prefix = "Android";
  else if (ua.includes("mac")) prefix = "Mac";
  else if (ua.includes("windows")) prefix = "PC";
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${prefix}-${suffix}`;
}

function sessionTimestamp(): string {
  const d = new Date();
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

// We pin the singleton on globalThis so both server.ts (which imports this
// directly) and Next route handlers (which may load a separately-bundled
// copy of this module) end up reading the same in-memory state.
declare global {
  // eslint-disable-next-line no-var
  var __droneListenSession: SessionState | undefined;
}

export const session: SessionState =
  globalThis.__droneListenSession ?? (globalThis.__droneListenSession = new SessionState());
