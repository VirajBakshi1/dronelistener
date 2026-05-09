// Custom Next.js server with HTTPS (required for getUserMedia on mobile)
// and a WebSocket endpoint at /ws.
//
// Run with: npm run dev (calls `tsx watch server.ts`)
import { createServer as createHttpsServer } from "node:https";
import { readFileSync, existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { parse } from "node:url";
import next from "next";
import { WebSocketServer } from "ws";
import { attachWsHub } from "./server/ws-hub";

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "0.0.0.0";
const dev = process.env.NODE_ENV !== "production";

const certDir = path.join(process.cwd(), "certs");
const keyPath = path.join(certDir, "key.pem");
const certPath = path.join(certDir, "cert.pem");

if (!existsSync(keyPath) || !existsSync(certPath)) {
  console.error("Missing TLS cert. Run: bash scripts/gen-cert.sh");
  process.exit(1);
}

const httpsOpts = {
  key: readFileSync(keyPath),
  cert: readFileSync(certPath),
};

function detectLanIp(): string | null {
  const ifaces = networkInterfaces();
  for (const list of Object.values(ifaces)) {
    if (!list) continue;
    for (const i of list) {
      if (i.family === "IPv4" && !i.internal) return i.address;
    }
  }
  return null;
}

async function main() {
  const app = next({ dev, hostname: HOST, port: PORT });
  await app.prepare();
  const handle = app.getRequestHandler();
  // In dev, Next.js owns its own /_next/webpack-hmr WebSocket. We must let it
  // handle those upgrades or HMR (and hydration) will hang.
  const nextUpgrade = app.getUpgradeHandler();

  const server = createHttpsServer(httpsOpts, (req, res) => {
    const url = req.url ?? "/";
    if (url.startsWith("/ws")) {
      // ws upgrade handled below; reject plain HTTP requests to /ws
      res.statusCode = 426;
      res.end("upgrade required");
      return;
    }
    handle(req, res, parse(url, true));
  });

  const wss = new WebSocketServer({ noServer: true });
  attachWsHub(wss);

  server.on("upgrade", (req, socket, head) => {
    const url = req.url ?? "";
    if (url.startsWith("/ws")) {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req);
      });
      return;
    }
    // Everything else (notably /_next/webpack-hmr in dev) belongs to Next.
    nextUpgrade(req, socket, head);
  });

  server.listen(PORT, HOST, () => {
    const lan = detectLanIp();
    const lines = [
      "",
      "  DroneListen ready",
      `    local:    https://localhost:${PORT}`,
      lan ? `    network:  https://${lan}:${PORT}` : "",
      "",
      "  Phones must trust the self-signed cert (see README).",
      "",
    ].filter(Boolean);
    console.log(lines.join("\n"));
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
