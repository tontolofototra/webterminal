import "dotenv/config";
import express from "express";
import { readFile } from "node:fs/promises";
import { spawn as spawnPty } from "node-pty";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { registerExtensions } from "./lib/extensions.js";
import { WebSocketServer, WebSocket } from "ws";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, "public");
const port = Number(process.env.WEBTERMINAL_NATIVE_PORT || 3001);
const allowedHost = `127.0.0.1:${port}`;
const allowedOrigin = `http://${allowedHost}`;
const maxSessions = 10;
const replayLimit = 128 * 1024;
const clientQueueLimit = 2 * 1024 * 1024;
const clientBufferLimit = 1024 * 1024;
const sessions = new Map();

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("WEBTERMINAL_NATIVE_PORT must be an integer between 1 and 65535.");
}

function isTrustedRequest(request) {
  const origin = request.headers.origin;
  return request.headers.host?.toLowerCase() === allowedHost &&
    (origin === undefined || origin === allowedOrigin);
}

function isValidSessionKey(key) {
  return typeof key === "string" &&
    key.trim().length > 0 &&
    key.length <= 128 &&
    !/[\u0000-\u001f\u007f]/.test(key);
}

function sendControl(socket, message) {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}

function sendClientOutput(socket, client, data) {
  if (socket.readyState !== WebSocket.OPEN) return;
  if (client.paused || socket.bufferedAmount >= clientBufferLimit) {
    client.paused = true;
    client.queue.push(data);
    client.queuedBytes += data.length;
    while (client.queuedBytes > clientQueueLimit && client.queue.length) {
      client.queuedBytes -= client.queue.shift().length;
      client.truncated = true;
    }
    return;
  }
  socket.send(data, { binary: true });
}

function flushClientOutput(socket, client) {
  if (client.truncated) {
    sendControl(socket, { type: "truncated" });
    client.truncated = false;
  }
  while (client.queue.length && socket.readyState === WebSocket.OPEN) {
    if (socket.bufferedAmount >= clientBufferLimit) {
      client.paused = true;
      return;
    }
    const data = client.queue.shift();
    client.queuedBytes -= data.length;
    socket.send(data, { binary: true });
  }
}

function createSession(key) {
  const shell = process.env.SHELL ||
    (process.platform === "win32" ? process.env.ComSpec || "powershell.exe" : "/bin/bash");
  const shellArgs = process.platform === "win32" && !process.env.SHELL ? [] : ["-l"];
  const env = Object.fromEntries(
    Object.entries(process.env).filter((entry) => typeof entry[1] === "string")
  );
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";

  const session = {
    pty: spawnPty(shell, shellArgs, {
      name: "xterm-256color",
      cols: 80,
      rows: 24,
      cwd: os.homedir(),
      env
    }),
    history: Buffer.alloc(0),
    clients: new Map()
  };
  sessions.set(key, session);

  session.pty.onData((data) => {
    const output = Buffer.from(data);
    session.history = Buffer.concat([session.history, output]);
    if (session.history.length > replayLimit) {
      session.history = session.history.subarray(-replayLimit);
    }
    for (const [socket, client] of session.clients) {
      sendClientOutput(socket, client, output);
    }
  });

  session.pty.onExit(({ exitCode }) => {
    session.pty = undefined;
    if (sessions.get(key) === session) sessions.delete(key);
    for (const socket of session.clients.keys()) {
      sendControl(socket, { type: "exit", exitCode });
      socket.close(1000, "Shell exited");
    }
    session.clients.clear();
  });

  return session;
}

function getOrCreateSession(key) {
  let session = sessions.get(key);
  if (session?.pty) return session;
  if (!session && sessions.size >= maxSessions) {
    const error = new Error(`Native mode supports up to ${maxSessions} active sessions.`);
    error.status = 429;
    throw error;
  }
  session = createSession(key);
  return session;
}

const app = express();
app.disable("x-powered-by");
app.use((request, response, next) => {
  if (!isTrustedRequest(request)) {
    response.status(403).json({ error: "Requests must use the local Webterminal address." });
    return;
  }
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  next();
});

app.get("/", async (_request, response, next) => {
  try {
    const html = await readFile(path.join(publicDir, "index.html"), "utf8");
    response.type("html").send(html.replace("<body>", '<body data-runtime="native">'));
  } catch (error) {
    next(error);
  }
});

app.post("/api/session/:key", (request, response) => {
  const { key } = request.params;
  if (!isValidSessionKey(key)) {
    response.status(400).json({ error: "Session key must contain 1 to 128 printable characters." });
    return;
  }
  try {
    getOrCreateSession(key);
    response.json({ ok: true, mode: "native" });
  } catch (error) {
    response.status(error.status || 500).json({ error: error.message });
  }
});

app.use(express.json({ limit: "128kb" }));
await registerExtensions(app, express, { rootDir: __dirname });
app.use(express.static(publicDir));
app.use("/vendor/xterm", express.static(path.join(__dirname, "node_modules/@xterm/xterm")));
app.use("/vendor/fit-addon", express.static(path.join(__dirname, "node_modules/@xterm/addon-fit")));

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

server.on("upgrade", (request, socket, head) => {
  const url = new URL(request.url || "/", allowedOrigin);
  if (!isTrustedRequest(request) || url.pathname !== "/ws") {
    socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  wss.handleUpgrade(request, socket, head, (webSocket) => {
    wss.emit("connection", webSocket, request);
  });
});

wss.on("connection", (socket, request) => {
  const url = new URL(request.url || "/", allowedOrigin);
  const key = url.searchParams.get("session");
  if (!isValidSessionKey(key)) {
    sendControl(socket, { type: "error", message: "Invalid session key." });
    socket.close(1008, "Invalid session key");
    return;
  }

  let session;
  try {
    session = getOrCreateSession(key);
    const cols = Number(url.searchParams.get("cols"));
    const rows = Number(url.searchParams.get("rows"));
    if (Number.isInteger(cols) && Number.isInteger(rows) && cols > 0 && rows > 0) {
      session.pty.resize(Math.min(cols, 500), Math.min(rows, 200));
    }
  } catch (error) {
    sendControl(socket, { type: "error", message: error.message });
    socket.close(1011, "Terminal unavailable");
    return;
  }

  const client = { paused: false, queue: [], queuedBytes: 0, truncated: false };
  session.clients.set(socket, client);
  if (session.history.length) socket.send(session.history, { binary: true });
  sendControl(socket, { type: "ready" });

  socket.on("message", (data, isBinary) => {
    if (isBinary) {
      if (session.pty) session.pty.write(data.toString("utf8"));
      return;
    }
    try {
      const message = JSON.parse(data.toString());
      if (message.type === "resize") {
        const cols = Number(message.cols);
        const rows = Number(message.rows);
        if (Number.isInteger(cols) && Number.isInteger(rows) && cols > 0 && rows > 0) {
          session.pty?.resize(Math.min(cols, 500), Math.min(rows, 200));
        }
      } else if (message.type === "flow" && typeof message.paused === "boolean") {
        client.paused = message.paused;
        if (!client.paused) flushClientOutput(socket, client);
      }
    } catch {
      sendControl(socket, { type: "error", message: "Invalid terminal control message." });
    }
  });

  socket.on("close", () => {
    session.clients.delete(socket);
  });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Webterminal native mode listening at ${allowedOrigin}`);
});

function shutdown() {
  for (const session of sessions.values()) {
    session.pty?.kill();
    for (const socket of session.clients.keys()) socket.terminate();
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
