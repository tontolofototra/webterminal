import { spawn } from "node:child_process";
import express from "express";
import Docker from "dockerode";
import { randomUUID } from "node:crypto";
import { appendFile, chmod, mkdir, readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import multer from "multer";
import tar from "tar-fs";
import { WebSocketServer } from "ws";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const docker = new Docker();
const sessions = new Map();
const LOCAL_TMUX_SOCKET = "webterminal";
const LOCAL_BRIDGE = path.join(__dirname, "pty-bridge.py");
let mode = "auto";
const MAX_QUEUED_OUTPUT = 2 * 1024 * 1024;
const MAX_SOCKET_BUFFER = 256 * 1024;
const RESUME_STREAM_AT = 128 * 1024;
const OUTPUT_PACKET_SIZE = 16 * 1024;
const FEEDBACK_DIR = path.join(__dirname, "feedback-inbox");
const MAX_SCREENSHOT_SIZE = 5 * 1024 * 1024;
const MAX_FEEDBACK_STORAGE = 50 * 1024 * 1024;
const MAX_FEEDBACK_ITEMS = 20;
let feedbackStorageQueue = Promise.resolve();
let hostAuthorizedKeysQueue = Promise.resolve();
const feedbackUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_SCREENSHOT_SIZE, files: 1, fields: 3, fieldSize: 4096 }
});
const MAX_DOCKER_FRAME_SIZE = 16 * 1024 * 1024;
const MAX_COMMAND_OUTPUT = 512 * 1024;

function readDockerFrames(state, chunk) {
  state.buffer = Buffer.concat([state.buffer, chunk]);
  const frames = [];
  while (state.buffer.length >= 8) {
    const streamType = state.buffer[0];
    const frameLength = state.buffer.readUInt32BE(4);
    if ((streamType !== 1 && streamType !== 2) || frameLength > MAX_DOCKER_FRAME_SIZE) {
      throw new Error("Flux de terminal Docker invalide");
    }
    if (state.buffer.length < frameLength + 8) break;
    frames.push(state.buffer.subarray(8, frameLength + 8));
    state.buffer = state.buffer.subarray(frameLength + 8);
  }
  return frames;
}

async function runContainerCommand(container, command) {
  const exec = await container.exec({
    Cmd: ["sh", "-lc", command],
    AttachStdout: true,
    AttachStderr: true,
    Tty: true,
    Env: ["TERM=xterm-256color"]
  });
  const stream = await exec.start({ hijack: true, stdin: false });
  const frameState = { buffer: Buffer.alloc(0) };
  const output = [];
  let outputBytes = 0;
  for await (const chunk of stream) {
    for (const frame of readDockerFrames(frameState, chunk)) {
      if (outputBytes < MAX_COMMAND_OUTPUT) {
        const captured = frame.subarray(0, MAX_COMMAND_OUTPUT - outputBytes);
        output.push(captured);
        outputBytes += captured.length;
      }
    }
  }
  if (frameState.buffer.length) throw new Error("Sortie Docker incomplète pendant l’initialisation.");
  const result = await exec.inspect();
  if (result.ExitCode !== 0) {
    const details = Buffer.concat(output).toString("utf8").trim();
    throw new Error(details || `Initialisation du terminal échouée (code ${result.ExitCode}).`);
  }
  return Buffer.concat(output).toString("utf8");
}

async function ensureHostSshAccess(container) {
  let details = await container.inspect();
  if (details.NetworkSettings.Networks.none) {
    await docker.getNetwork("none").disconnect({ Container: container.id, Force: true });
    details = await container.inspect();
  }
  if (!details.NetworkSettings.Networks.bridge) {
    await docker.getNetwork("bridge").connect({ Container: container.id });
    details = await container.inspect();
  }

  const gateway = details.NetworkSettings.Networks.bridge.Gateway;
  if (!gateway) throw new Error("Impossible de trouver la passerelle réseau de l’hôte.");
  await runContainerCommand(
    container,
    `grep -q ' host.docker.internal$' /etc/hosts || printf '%s host.docker.internal\\n' '${gateway}' >> /etc/hosts; command -v ssh >/dev/null 2>&1 || (apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y openssh-client)`
  );

  const identityPath = "/root/.ssh/webterminal_host_ed25519";
  const publicKey = await runContainerCommand(
    container,
    `set -e; install -d -m 700 /root/.ssh; if [ ! -s '${identityPath}' ]; then ssh-keygen -q -t ed25519 -N '' -C 'webterminal-${container.id.slice(0, 12)}' -f '${identityPath}'; fi; if [ ! -s '${identityPath}.pub' ]; then ssh-keygen -y -f '${identityPath}' > '${identityPath}.pub'; fi; chmod 600 '${identityPath}'; cat '${identityPath}.pub'`
  );
  await authorizeHostSshKey(publicKey.trim());
}

async function authorizeHostSshKey(publicKey) {
  const [keyType, keyData] = publicKey.split(/\s+/);
  if (keyType !== "ssh-ed25519" || !/^[A-Za-z0-9+/]+={0,2}$/.test(keyData || "")) {
    throw new Error("La clé SSH générée dans le conteneur est invalide.");
  }
  const home = process.env.HOME;
  if (!home) throw new Error("Impossible de déterminer le dossier SSH de l’hôte.");
  const sshDirectory = path.join(home, ".ssh");
  const authorizedKeysPath = path.join(sshDirectory, "authorized_keys");
  const previous = hostAuthorizedKeysQueue;
  let release;
  hostAuthorizedKeysQueue = new Promise((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    await mkdir(sshDirectory, { recursive: true, mode: 0o700 });
    await chmod(sshDirectory, 0o700);
    let authorizedKeys = "";
    try {
      authorizedKeys = await readFile(authorizedKeysPath, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const alreadyAuthorized = authorizedKeys.split(/\r?\n/).some((line) => line.split(/\s+/).includes(keyData));
    if (!alreadyAuthorized) {
      const entry = `no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-user-rc ${publicKey}`;
      const separator = authorizedKeys && !authorizedKeys.endsWith("\n") ? "\n" : "";
      await appendFile(authorizedKeysPath, `${separator}${entry}\n`, { mode: 0o600 });
    }
    await chmod(authorizedKeysPath, 0o600);
  } finally {
    release();
  }
}

async function withFeedbackStorageLock(action) {
  const previous = feedbackStorageQueue;
  let release;
  feedbackStorageQueue = new Promise((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await action();
  } finally {
    release();
  }
}

app.use(express.static(path.join(__dirname, "public")));
app.use("/vendor/xterm", express.static(path.join(__dirname, "node_modules/@xterm/xterm")));
app.use("/vendor/fit-addon", express.static(path.join(__dirname, "node_modules/@xterm/addon-fit")));

app.post("/api/feedback", (req, res, next) => {
  feedbackUpload.single("screenshot")(req, res, (error) => {
    if (error) {
      if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
        res.status(413).json({ error: "La capture doit faire 5 Mo maximum." });
      } else if (error instanceof multer.MulterError) {
        res.status(400).json({ error: "Formulaire invalide. Envoie une seule image." });
      } else {
        next(error);
      }
      return;
    }
    next();
  });
}, async (req, res) => {
  const screenshot = req.file;
  if (!screenshot) {
    res.status(400).json({ error: "Choisis une capture d’écran avant l’envoi." });
    return;
  }

  const signatures = [
    { type: "image/png", extension: "png", matches: (buffer) => buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) },
    { type: "image/jpeg", extension: "jpg", matches: (buffer) => buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff },
    { type: "image/webp", extension: "webp", matches: (buffer) => buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP" }
  ];
  const format = signatures.find(({ type, matches }) => screenshot.mimetype === type && matches(screenshot.buffer));
  if (!format) {
    res.status(415).json({ error: "Format non pris en charge. Utilise PNG, JPG ou WebP." });
    return;
  }

  const id = randomUUID();
  const imageName = `feedback-${id}.${format.extension}`;
  const details = {
    id,
    createdAt: new Date().toISOString(),
    description: typeof req.body.description === "string" ? req.body.description.slice(0, 2000) : "",
    session: typeof req.body.session === "string" ? req.body.session.slice(0, 128) : "",
    page: typeof req.body.page === "string" ? req.body.page.slice(0, 500) : "",
    userAgent: req.get("user-agent")?.slice(0, 500) || "",
    screenshot: imageName
  };

  const saved = await withFeedbackStorageLock(async () => {
    const storedFiles = await readdir(FEEDBACK_DIR);
    const storedImages = storedFiles.filter((file) => file.startsWith("feedback-") && /\.(png|jpg|webp)$/.test(file));
    if (storedImages.length >= MAX_FEEDBACK_ITEMS) return "item-limit";
    const storedBytes = await Promise.all(storedImages.map(async (file) => (await stat(path.join(FEEDBACK_DIR, file))).size));
    if (storedBytes.reduce((total, size) => total + size, 0) + screenshot.size > MAX_FEEDBACK_STORAGE) return "storage-limit";

    await writeFile(path.join(FEEDBACK_DIR, imageName), screenshot.buffer, { flag: "wx" });
    try {
      await writeFile(path.join(FEEDBACK_DIR, `feedback-${id}.json`), JSON.stringify(details, null, 2), { flag: "wx" });
    } catch (error) {
      await unlink(path.join(FEEDBACK_DIR, imageName));
      throw error;
    }
    return "saved";
  });
  if (saved === "item-limit") {
    res.status(507).json({ error: "La boîte de feedback est pleine. Demande à l’assistant de la vider." });
    return;
  }
  if (saved === "storage-limit") {
    res.status(507).json({ error: "La boîte de feedback a atteint sa limite de stockage." });
    return;
  }
  res.status(201).json({ id, message: "Feedback reçu. Préviens l’assistant dans le chat pour qu’il examine la capture." });
});

function sanitizeSessionKey(key) {
  return key.replace(/[^a-zA-Z0-9_.-]/g, "-").slice(0, 64) || "session";
}

function tmux(args) {
  return new Promise((resolve) => {
    const child = spawn("tmux", ["-L", LOCAL_TMUX_SOCKET, ...args], {
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.on("error", (error) => resolve({ code: 1, stdout, stderr: error.message }));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

async function ensureLocalSession(key) {
  const name = sanitizeSessionKey(key);
  const existing = await tmux(["has-session", "-t", name]);
  if (existing.code !== 0) {
    const created = await tmux(["new-session", "-d", "-s", name, "bash --login -i"]);
    if (created.code !== 0) {
      throw new Error(created.stderr.trim() || "Impossible de creer la session tmux.");
    }
  }
  await tmux(["set-option", "-t", name, "status", "off"]);
  await tmux(["set-option", "-g", "status", "off"]);
  return name;
}

async function detectMode() {
  const requested = (process.env.WEBTERMINAL_MODE || "auto").toLowerCase();
  if (requested === "local") return "local";
  if (requested === "docker") return "docker";
  try {
    await docker.ping();
    return "docker";
  } catch {
    return "local";
  }
}

app.post("/api/session/:key", async (req, res) => {
  const key = req.params.key.trim();
  if (!key || key.length > 128) {
    res.status(400).json({ error: "Invalid session key" });
    return;
  }

  if (mode === "local") {
    try {
      const name = await ensureLocalSession(key);
      res.json({ key, exists: true, session: name, mode: "local" });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
    return;
  }

  try {
    let container = sessions.get(key);
    if (!container) {
      const containers = await docker.listContainers({
        all: true,
        filters: { label: [`webterminal.session=${key}`] }
      });

      if (containers.length) {
        container = docker.getContainer(containers[0].Id);
        if (containers[0].State !== "running") await container.start();
        await ensureHostSshAccess(container);
      } else {
        container = await docker.createContainer({
          Image: "webterminal-ubuntu:24.04",
          Cmd: ["tail", "-f", "/dev/null"],
          name: `webterminal-${key.replace(/[^a-zA-Z0-9_.-]/g, "-")}-${Date.now()}`,
          Tty: true,
          OpenStdin: true,
          Labels: {
            "webterminal.session": key,
            "webterminal.managed": "true"
          },
          HostConfig: {
            RestartPolicy: { Name: "unless-stopped" },
            Memory: 512 * 1024 * 1024,
            NanoCpus: 1000000000,
            NetworkMode: "bridge",
            ExtraHosts: ["host.docker.internal:host-gateway"]
          }
        });
        await container.start();
        await ensureHostSshAccess(container);
      }
      sessions.set(key, container);
    }

    res.json({ key, exists: true });
  } catch (error) {
    if (error.statusCode === 404) {
      res.status(503).json({ error: "Ubuntu image is not built" });
    } else {
      res.status(500).json({ error: error.message });
    }
  }
});

async function buildImage() {
  const stream = await docker.buildImage(
    tar.pack(__dirname, { entries: ["Dockerfile"] }),
    { t: "webterminal-ubuntu:24.04" }
  );
  await new Promise((resolve, reject) => {
    docker.modem.followProgress(stream, (error) => error ? reject(error) : resolve());
  });
}

async function ensureImage() {
  try {
    await docker.getImage("webterminal-ubuntu:24.04").inspect();
  } catch {
    await buildImage();
  }
}

function attachLocalSession(socket, connectionUrl, key) {
  const requestedCols = Number(connectionUrl.searchParams.get("cols"));
  const requestedRows = Number(connectionUrl.searchParams.get("rows"));
  const cols = Number.isInteger(requestedCols) ? Math.max(20, Math.min(requestedCols, 500)) : 120;
  const rows = Number.isInteger(requestedRows) ? Math.max(5, Math.min(requestedRows, 200)) : 30;
  const name = sanitizeSessionKey(key);

  const child = spawn("python3", [LOCAL_BRIDGE, name, String(cols), String(rows)], {
    stdio: ["pipe", "pipe", "pipe", "pipe"]
  });

  const sendControl = (message) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  };

  let readySent = false;
  let streamPaused = false;

  child.stdout.on("data", (chunk) => {
    if (socket.readyState !== socket.OPEN) return;
    if (!readySent) {
      readySent = true;
      sendControl({ type: "ready" });
    }
    socket.send(chunk, { binary: true }, (error) => {
      if (error) socket.close(1011, "Terminal output could not be sent");
    });
  });

  child.stderr.on("data", (chunk) => {
    const text = chunk.toString().trim();
    if (text) sendControl({ type: "error", message: text });
  });

  child.on("error", (error) => {
    sendControl({ type: "error", message: error.message });
    socket.close(1011, "Terminal unavailable");
  });

  child.on("exit", (code) => {
    if (socket.readyState === socket.OPEN) {
      socket.close(1000, "Session terminee (" + (code ?? 0) + ")");
    }
  });

  socket.on("message", (data, isBinary) => {
    if (isBinary) {
      if (child.stdin.writable) child.stdin.write(data);
      return;
    }
    try {
      const message = JSON.parse(data.toString());
      if (message.type === "resize") {
        const nextCols = Number(message.cols);
        const nextRows = Number(message.rows);
        if (!Number.isInteger(nextCols) || !Number.isInteger(nextRows)) return;
        const payload = JSON.stringify({
          type: "resize",
          cols: Math.max(20, Math.min(nextCols, 500)),
          rows: Math.max(5, Math.min(nextRows, 200))
        }) + "\n";
        if (child.stdio[3] && child.stdio[3].writable) child.stdio[3].write(payload);
      } else if (message.type === "flow") {
        if (message.paused && !streamPaused) {
          streamPaused = true;
          child.stdout.pause();
        } else if (!message.paused && streamPaused) {
          streamPaused = false;
          child.stdout.resume();
        }
      }
    } catch {
      sendControl({ type: "error", message: "Message de controle invalide" });
    }
  });

  socket.on("close", () => {
    if (!child.killed) child.kill("SIGKILL");
  });
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });

wss.on("connection", async (socket, request) => {
  const connectionUrl = new URL(request.url, "http://localhost");
  const key = connectionUrl.searchParams.get("session");
  if (!key) {
    socket.close(1008, "Missing session");
    return;
  }

  if (mode === "local") {
    attachLocalSession(socket, connectionUrl, key);
    return;
  }

  try {
    const container = sessions.get(key);
    if (!container) {
      socket.close(1008, "Session not initialized");
      return;
    }

    await runContainerCommand(
      container,
      "set -e; printf '%s\\n' 'set -g status off' 'set-hook -g session-created \"set-option -g status off\"' 'set-hook -g client-attached \"set-option -g status off\"' >/root/.tmux.conf; printf '%s\\n' 'export PS1=\"\\\\[\\\\e[1;32m\\\\]\\\\u@\\\\h:\\\\w\\\\$\\\\[\\\\e[0m\\\\] \"' 'export TERM=xterm-256color' 'stty sane 2>/dev/null || true' >/root/.bashrc; if ! tmux -f /root/.tmux.conf has-session -t main 2>/dev/null; then tmux -f /root/.tmux.conf new-session -d -s main 'bash --login -i'; fi; tmux set-option -t main status off"
    );

    const exec = await container.exec({
      Cmd: ["tmux", "attach-session", "-d", "-t", "main"],
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      Tty: true,
      Env: ["TERM=xterm-256color"]
    });

    const stream = await exec.start({ hijack: true, stdin: true });
    const output = [];
    const frameState = { buffer: Buffer.alloc(0) };
    let queuedBytes = 0;
    let streamPaused = false;
    let outputDropped = false;
    let readySent = false;
    let readyInitializationStarted = false;

    const sendControl = (message) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
    };

    const pumpOutput = () => {
      while (
        readySent &&
        output.length &&
        socket.readyState === socket.OPEN &&
        socket.bufferedAmount < MAX_SOCKET_BUFFER
      ) {
        const packet = output.shift();
        queuedBytes -= packet.length;
        socket.send(packet, { binary: true }, (error) => {
          if (error) {
            socket.close(1011, "Terminal output could not be sent");
            return;
          }
          pumpOutput();
        });
      }

      const bufferedOutput = queuedBytes + socket.bufferedAmount;
      if (streamPaused && bufferedOutput < RESUME_STREAM_AT) {
        streamPaused = false;
        stream.resume();
      } else if (!streamPaused && bufferedOutput >= MAX_SOCKET_BUFFER * 2) {
        streamPaused = true;
        stream.pause();
      }
    };

    stream.on("data", (data) => {
      let frames;
      try {
        frames = readDockerFrames(frameState, data);
      } catch (error) {
        sendControl({ type: "error", message: error.message });
        socket.close(1011, "Invalid Docker terminal stream");
        return;
      }
      for (const frame of frames) {
        if (frame.length && !readyInitializationStarted) {
          readyInitializationStarted = true;
          void (async () => {
            const cols = Number(connectionUrl.searchParams.get("cols"));
            const rows = Number(connectionUrl.searchParams.get("rows"));
            if (Number.isInteger(cols) && Number.isInteger(rows)) {
              await resizeTerminal(cols, rows);
            }
            const screen = await runContainerCommand(container, "tmux capture-pane -e -p -t main:0.0");
            const cursor = await runContainerCommand(
              container,
              "tmux display-message -p -t main:0.0 '#{cursor_x},#{cursor_y}'"
            );
            const position = /^(\d+),(\d+)$/.exec(cursor.trim());
            if (!screen || !position) throw new Error("Impossible de restaurer l’écran du terminal.");
            const terminalText = screen.replace(/\r?\n$/, "").replace(/\r?\n/g, "\r\n");
            const cursorX = Number(position[1]) + 1;
            const cursorY = Number(position[2]) + 1;
            const snapshot = Buffer.from(`\u001b[H\u001b[2J${terminalText}\u001b[${cursorY};${cursorX}H\u001b[?25h`);
            output.length = 0;
            queuedBytes = 0;
            outputDropped = false;
            if (socket.readyState !== socket.OPEN) return;
            socket.send(snapshot, { binary: true });
            readySent = true;
            sendControl({ type: "ready" });
            pumpOutput();
          })().catch((error) => {
            sendControl({ type: "error", message: error.message });
            socket.close(1011, "Terminal screen could not be restored");
          });
        }
        for (let offset = 0; offset < frame.length; offset += OUTPUT_PACKET_SIZE) {
          const packet = frame.subarray(offset, Math.min(offset + OUTPUT_PACKET_SIZE, frame.length));
          output.push(packet);
          queuedBytes += packet.length;
        }
      }
      while (queuedBytes > MAX_QUEUED_OUTPUT && output.length > 1) {
        queuedBytes -= output.shift().length;
        outputDropped = true;
      }
      if (outputDropped) {
        sendControl({ type: "truncated" });
        outputDropped = false;
      }
      pumpOutput();
    });
    stream.on("end", () => socket.close());

    const resizeTerminal = async (cols, rows) => {
      if (!Number.isInteger(cols) || !Number.isInteger(rows)) return;
      await exec.resize({ w: Math.max(20, Math.min(cols, 500)), h: Math.max(5, Math.min(rows, 200)) });
    };

    socket.on("message", (data, isBinary) => {
      if (isBinary) {
        stream.write(data);
        return;
      }
      try {
        const message = JSON.parse(data.toString());
        if (message.type === "flow") {
          if (message.paused && !streamPaused) {
            streamPaused = true;
            stream.pause();
          } else if (!message.paused && streamPaused) {
            streamPaused = false;
            stream.resume();
            pumpOutput();
          }
        } else if (message.type === "resize") {
          void resizeTerminal(message.cols, message.rows).catch(() => {
            sendControl({ type: "error", message: "Impossible de redimensionner le terminal" });
          });
        }
      } catch {
        sendControl({ type: "error", message: "Message de contrôle invalide" });
      }
    });
    const outputInterval = setInterval(pumpOutput, 50);
    socket.on("close", () => {
      clearInterval(outputInterval);
      if (!stream.destroyed) stream.end();
    });
  } catch (error) {
    if (socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify({ type: "error", message: error.message }));
      socket.close(1011, "Terminal unavailable");
    }
  }
});

await mkdir(FEEDBACK_DIR, { recursive: true });
mode = await detectMode();
if (mode === "docker") {
  await ensureImage();
} else {
  console.log("Mode local : Docker indisponible, le shell est servi par tmux en natif.");
}
const port = Number(process.env.PORT || 3000);
server.listen(port, "0.0.0.0", () => {
  console.log(`Web terminal listening on port ${port} (mode: ${mode})`);
});
