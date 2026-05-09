// Browser-side WebSocket wrapper with auto-reconnect.
// Connects to wss://<host>/ws and exchanges JSON ClientMessage/ServerMessage
// envelopes. Binary frames are sent for audio.
import type { ClientMessage, Role, ServerMessage } from "./protocol";

const ADMIN_TOKEN_KEY = "dronelisten.adminToken";

type Handler = (msg: ServerMessage) => void;

export class DroneSocket {
  private ws: WebSocket | null = null;
  private url: string;
  private requestedRole: Role | undefined;
  private handlers = new Set<Handler>();
  private statusHandlers = new Set<(state: "connecting" | "open" | "closed") => void>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private backoffMs = 500;
  private intentionalClose = false;

  constructor(opts?: { url?: string; requestedRole?: Role }) {
    this.requestedRole = opts?.requestedRole;
    if (opts?.url) {
      this.url = opts.url;
    } else {
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      this.url = `${proto}//${location.host}/ws`;
    }
  }

  connect(): void {
    this.intentionalClose = false;
    this.notifyStatus("connecting");
    const ws = new WebSocket(this.url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    ws.addEventListener("open", () => {
      this.backoffMs = 500;
      this.notifyStatus("open");
      const adminToken = localStorage.getItem(ADMIN_TOKEN_KEY) ?? undefined;
      this.send({
        type: "hello",
        adminToken,
        userAgent: navigator.userAgent,
        requestedRole: this.requestedRole,
      });
    });

    ws.addEventListener("message", (ev) => {
      if (typeof ev.data !== "string") return; // server only sends text to client
      try {
        const msg = JSON.parse(ev.data) as ServerMessage;
        if (msg.type === "welcome" && msg.role === "admin") {
          localStorage.setItem(ADMIN_TOKEN_KEY, msg.adminToken);
        }
        for (const h of this.handlers) h(msg);
      } catch {
        /* ignore */
      }
    });

    ws.addEventListener("close", () => {
      this.notifyStatus("closed");
      this.ws = null;
      if (!this.intentionalClose) this.scheduleReconnect();
    });

    ws.addEventListener("error", () => {
      // Browsers don't surface useful error info; rely on close handler for retry.
    });
  }

  close(): void {
    this.intentionalClose = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
  }

  send(msg: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  sendBinary(buf: ArrayBuffer): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(buf);
    }
  }

  on(handler: Handler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  onStatus(handler: (s: "connecting" | "open" | "closed") => void): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    const delay = Math.min(this.backoffMs, 5000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    this.backoffMs = Math.min(this.backoffMs * 2, 5000);
  }

  private notifyStatus(s: "connecting" | "open" | "closed"): void {
    for (const h of this.statusHandlers) h(s);
  }
}
