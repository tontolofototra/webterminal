import "dotenv/config";
import { spawn } from "node:child_process";
import express from "express";
import Docker from "dockerode";
import { randomUUID } from "node:crypto";
import { appendFile, chmod, mkdir, readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { registerExtensions } from "./lib/extensions.js";
import multer from "multer";
import tar from "tar-fs";
import { WebSocketServer } from "ws";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 3000);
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
const localHost = `127.0.0.1:${port}`;
const localOrigin = `http://${localHost}`;
const feedbackUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_SCREENSHOT_SIZE, files: 1, fields: 3, fieldSize: 4096 }
});

function isTrustedLocalRequest(request) {
  const origin = request.headers.origin;
  return request.headers.host?.toLowerCase() === localHost &&
    (origin === undefined || origin === localOrigin);
}

app.use((request, response, next) => {
  if (mode === "local" && !isTrustedLocalRequest(request)) {
    response.status(403).json({ error: "Le mode local est réservé à l’accès depuis cette machine." });
    return;
  }
  if (mode === "local") {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("X-Frame-Options", "DENY");
    response.setHeader("Referrer-Policy", "no-referrer");
  }
  next();
});
const MAX_DOCKER_FRAME_SIZE = 16 * 1024 * 1024;
const MAX_COMMAND_OUTPUT = 512 * 1024;
const aiInstallations = new Map();
const terminalExecutions = new Map();
const MAX_TERMINAL_EXECUTIONS = 50;
const NODE_RUNTIME_SETUP = `set -e; node_major=$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0); if [ "$node_major" -lt 20 ] || ! command -v npm >/dev/null 2>&1; then apt-get update && apt-get install -y ca-certificates curl gnupg && install -d -m 755 /etc/apt/keyrings && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key -o /tmp/nodesource-repo.gpg.key && gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg /tmp/nodesource-repo.gpg.key && rm -f /tmp/nodesource-repo.gpg.key && printf '%s\\n' 'deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main' > /etc/apt/sources.list.d/nodesource.list && apt-get update && apt-get install -y nodejs; fi;`;
const AI_CLI_INSTALLERS = Object.freeze({
  claude: {
    command: `if ! command -v claude >/dev/null 2>&1 && [ ! -x /root/.local/bin/claude ]; then curl -fsSL https://claude.ai/install.sh -o /tmp/webterminal-claude-install.sh && bash /tmp/webterminal-claude-install.sh; result=$?; rm -f /tmp/webterminal-claude-install.sh; [ "$result" -eq 0 ] || exit "$result"; fi; export PATH="/root/.local/bin:$HOME/.local/bin:$PATH"; if [ -x /root/.local/bin/claude ]; then ln -sf /root/.local/bin/claude /usr/local/bin/claude; fi; claude --version`,
    launchCommand: "claude",
    statusCommand: `command -v claude >/dev/null 2>&1 || [ -x /root/.local/bin/claude ]`
  },
  codex: {
    command: `if ! command -v codex >/dev/null 2>&1 && [ ! -x /root/.local/bin/codex ]; then curl -fsSL https://chatgpt.com/codex/install.sh -o /tmp/webterminal-codex-install.sh && sh /tmp/webterminal-codex-install.sh; result=$?; rm -f /tmp/webterminal-codex-install.sh; [ "$result" -eq 0 ] || exit "$result"; fi; export PATH="/root/.local/bin:$HOME/.local/bin:$PATH"; if [ -x /root/.local/bin/codex ]; then ln -sf /root/.local/bin/codex /usr/local/bin/codex; fi; codex --version`,
    launchCommand: "codex",
    statusCommand: `command -v codex >/dev/null 2>&1 || [ -x /root/.local/bin/codex ]`
  },
  gemini: {
    command: `if ! command -v gemini >/dev/null 2>&1; then ${NODE_RUNTIME_SETUP} npm install -g @google/gemini-cli; else printf 'Gemini CLI is already installed.\\n'; fi; gemini --version`,
    launchCommand: "gemini",
    statusCommand: "command -v gemini >/dev/null 2>&1"
  },
  mistral: {
    command: `if ! command -v vibe >/dev/null 2>&1 && [ ! -x /root/.local/bin/vibe ]; then curl -fsSL https://mistral.ai/vibe/install.sh -o /tmp/webterminal-vibe-install.sh && bash /tmp/webterminal-vibe-install.sh; result=$?; rm -f /tmp/webterminal-vibe-install.sh; [ "$result" -eq 0 ] || exit "$result"; fi; export PATH="/root/.local/bin:$HOME/.local/bin:$PATH"; if [ -x /root/.local/bin/vibe ]; then ln -sf /root/.local/bin/vibe /usr/local/bin/vibe; fi; vibe --version`,
    launchCommand: "vibe",
    statusCommand: `command -v vibe >/dev/null 2>&1 || [ -x /root/.local/bin/vibe ]`
  }
});

async function launchAiAgent(container, agent) {
  const command = `set -e; window_index=$(tmux new-window -d -P -F '#{window_index}' -t main -n "webterminal-${agent.launchCommand}-$(date +%s)" -c /root ${agent.launchCommand}); tmux select-window -t "main:$window_index"`;
  await runContainerCommand(container, command);
}

function aiInstallationKey(sessionKey, agentName) {
  return JSON.stringify([sessionKey, agentName]);
}

function updateAiInstallationProgress(job, chunk) {
  const text = `${job.pendingOutput}${chunk.toString("utf8")}`.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
  const lines = text.split(/[\r\n]/);
  job.pendingOutput = lines.pop().slice(-512);
  const recentLines = [...lines, job.pendingOutput].filter(Boolean);

  for (const line of recentLines) {
    const percentage = line.match(/\b(\d{1,3})\s*%/);
    if (percentage) {
      job.progress = Math.max(job.progress ?? 0, Math.min(99, Number(percentage[1])));
      job.message = `Progression détectée : ${job.progress}%`;
      job.updatedAt = new Date().toISOString();
      continue;
    }

    if (/\b(download|downloading|fetch|retriev|pull)\b/i.test(line)) {
      job.message = "Téléchargement des fichiers…";
    } else if (/\b(unpack|extract|building|compile|compil)\b/i.test(line)) {
      job.message = "Préparation des fichiers…";
    } else if (/\b(install|installing|installation|added|reify|linking)\b/i.test(line)) {
      job.message = "Installation des paquets…";
    } else if (/\b(verify|verifying|checking|setup|configur)\b/i.test(line)) {
      job.message = "Configuration et vérification…";
    } else {
      continue;
    }
    job.updatedAt = new Date().toISOString();
  }
}

function getAiInstallationSnapshot(sessionKey) {
  return Object.fromEntries(Object.keys(AI_CLI_INSTALLERS).map((name) => {
    const job = aiInstallations.get(aiInstallationKey(sessionKey, name));
    return [name, job
      ? {
          state: job.state,
          progress: job.progress,
          message: job.message,
          startedAt: job.startedAt,
          updatedAt: job.updatedAt,
          error: job.error
        }
      : { state: "idle", progress: null, message: "", error: null }];
  }));
}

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

async function runContainerCommand(container, command, onOutput) {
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
      if (onOutput) onOutput(frame);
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

async function ensureContainerTerminal(container) {
  await runContainerCommand(
    container,
    "set -e; printf '%s\\n' 'set -g status off' 'set-hook -g session-created \"set-option -g status off\"' 'set-hook -g client-attached \"set-option -g status off\"' >/root/.tmux.conf; printf '%s\\n' 'export PS1=\"\\\\[\\\\e[1;32m\\\\]\\\\u@\\\\h:\\\\w\\\\$\\\\[\\\\e[0m\\\\] \"' 'export TERM=xterm-256color' 'stty sane 2>/dev/null || true' >/root/.bashrc; if ! tmux -f /root/.tmux.conf has-session -t main 2>/dev/null; then tmux -f /root/.tmux.conf new-session -d -s main 'bash --login -i'; fi; tmux set-option -t main status off"
  );
}

async function executeContainerCommand(container, command) {
  const exec = await container.exec({
    Cmd: ["sh", "-lc", command],
    AttachStdout: true,
    AttachStderr: true,
    Tty: false,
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
  if (frameState.buffer.length) throw new Error("Sortie Docker incomplète pendant l’exécution.");
  const result = await exec.inspect();
  return {
    exitCode: Number.isInteger(result.ExitCode) ? result.ExitCode : 1,
    output: Buffer.concat(output).toString("utf8").slice(0, MAX_COMMAND_OUTPUT)
  };
}

async function executeTerminalCommand(container, id, command, job) {
  const safeId = id.replace(/[^A-Za-z0-9_-]/g, "");
  const scriptPath = `/tmp/webterminal-api-${safeId}.sh`;
  const runnerPath = `/tmp/webterminal-api-run-${safeId}.sh`;
  const outputPath = `/tmp/webterminal-api-output-${safeId}.txt`;
  const statusPath = `/tmp/webterminal-api-status-${safeId}.txt`;
  const encodedCommand = Buffer.from(command, "utf8").toString("base64");
  const targetPane = (await runContainerCommand(
    container,
    "tmux display-message -p -t main '#{pane_id}'"
  )).trim();
  if (!/^%\d+$/.test(targetPane)) throw new Error("Impossible de trouver le panneau actif du terminal.");

  const runnerScript = [
    `cat -- '${scriptPath}'`,
    `printf '\\n'`,
    `script -q -e -c "bash '${scriptPath}'" '${outputPath}'`,
    `__wt_status=$?`,
    `printf '%s' "$__wt_status" > '${statusPath}'`,
    `rm -f '${scriptPath}' '${runnerPath}'`
  ].join("; ");
  const encodedRunner = Buffer.from(runnerScript, "utf8").toString("base64");
  await executeContainerCommand(
    container,
    `rm -f '${outputPath}' '${statusPath}' && printf '%s' '${encodedCommand}' | base64 -d > '${scriptPath}' && chmod 700 '${scriptPath}' && printf '%s' '${encodedRunner}' | base64 -d > '${runnerPath}' && chmod 700 '${runnerPath}'`
  );
  await runContainerCommand(
    container,
    `tmux send-keys -t '${targetPane}' -l 'bash ${runnerPath}'; tmux send-keys -t '${targetPane}' Enter`
  );
  broadcastExecutionStatus(job);

  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    const statusResult = await executeContainerCommand(
      container,
      `if [ -f '${statusPath}' ]; then cat -- '${statusPath}'; else printf running; fi`
    );
    const exitCodeText = statusResult.output.trim();
    if (exitCodeText !== "running") {
      if (!/^(0|[1-9]\d{0,2})$/.test(exitCodeText) || Number(exitCodeText) > 255) {
        throw new Error("Code de sortie invalide reçu pour la commande.");
      }
      const captured = await executeContainerCommand(container, `cat -- '${outputPath}'`);
      const cleanup = await executeContainerCommand(
        container,
        `rm -f '${scriptPath}' '${runnerPath}' '${outputPath}' '${statusPath}'`
      );
      if (cleanup.exitCode !== 0) throw new Error("Impossible de nettoyer les fichiers temporaires de l’exécution.");
      const outputLines = captured.output
        .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
        .replace(/\r\n?/g, "\n")
        .split("\n");
      if (outputLines[0]?.startsWith("Script started on ")) outputLines.shift();
      while (outputLines.at(-1) === "") outputLines.pop();
      if (outputLines.at(-1)?.startsWith("Script done on ")) outputLines.pop();
      const output = outputLines.join("\n").trimEnd();
      const completedAt = new Date().toISOString();
      job.state = "completed";
      job.exitCode = Number(exitCodeText);
      job.output = output;
      job.completedAt = completedAt;
      job.log.push({
        at: completedAt,
        type: job.exitCode === 0 ? "stdout" : "stderr",
        text: output
      });
      broadcastExecutionStatus(job);
      return job;
    }
  }
  throw new Error("La commande a été injectée dans tmux, mais aucune fin n’a été détectée après 30 secondes.");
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
app.use(express.json({ limit: "128kb" }));
await registerExtensions(app, express, { rootDir: __dirname });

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

function isUnrecoverableContainerError(error) {
  return typeof error?.message === "string" && /unexpectedly nil/i.test(error.message);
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
    let recovered = false;
    if (!container) {
      const containers = await docker.listContainers({
        all: true,
        filters: { label: [`webterminal.session=${key}`] }
      });
      containers.sort((left, right) =>
        Number(right.State === "running") - Number(left.State === "running") ||
        right.Created - left.Created
      );

      if (containers.length) {
        container = docker.getContainer(containers[0].Id);
        if (containers[0].State !== "running") {
          try {
            await container.start();
          } catch (error) {
            if (!isUnrecoverableContainerError(error)) throw error;
            console.warn(`Session ${key} container ${containers[0].Id} cannot be resumed: ${error.message}`);
            container = undefined;
            recovered = true;
          }
        }
        if (container) await ensureHostSshAccess(container);
      }

      if (!container) {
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

    await ensureContainerTerminal(container);
    res.json({ key, exists: true, ...(recovered ? { recovered: true } : {}) });
  } catch (error) {
    if (error.statusCode === 404) {
      res.status(503).json({ error: "Ubuntu image is not built" });
    } else {
      res.status(500).json({ error: error.message });
    }
  }
});

app.post("/api/session/:key/execute", async (req, res) => {
  const key = req.params.key.trim();
  const container = sessions.get(key);
  if (!container) {
    res.status(404).json({ error: "Connecte d’abord la session terminal." });
    return;
  }

  const command = typeof req.body?.command === "string" ? req.body.command : "";
  if (!command.trim()) {
    res.status(400).json({ error: "Le champ command est requis." });
    return;
  }
  if (command.length > 65536) {
    res.status(413).json({ error: "La commande dépasse la limite de 65536 caractères." });
    return;
  }

  const requestedId = typeof req.body?.id === "string" ? req.body.id.trim() : "";
  const id = requestedId
    ? requestedId
    : randomUUID();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    res.status(400).json({ error: "Le champ id doit contenir 1 à 128 caractères alphanumériques, tirets ou underscores." });
    return;
  }

  let executions = terminalExecutions.get(key);
  if (!executions) {
    executions = new Map();
    terminalExecutions.set(key, executions);
  }
  const existing = executions.get(id);
  if (existing?.state === "running") {
    res.status(202).json(existing);
    return;
  }

  const startedAt = new Date().toISOString();
  const job = {
    id,
    key,
    state: "running",
    command,
    exitCode: null,
    output: "",
    log: [{
      at: startedAt,
      type: "command",
      text: command
    }],
    startedAt,
    completedAt: null
  };
  executions.set(id, job);
  while (executions.size > MAX_TERMINAL_EXECUTIONS) {
    const oldestKey = executions.keys().next().value;
    executions.delete(oldestKey);
  }

  res.status(202).json(job);
  void executeTerminalCommand(container, id, command, job).catch((error) => {
    const completedAt = new Date().toISOString();
    job.state = "failed";
    job.exitCode = 1;
    job.output = error.message;
    job.completedAt = completedAt;
    job.log.push({
      at: completedAt,
      type: "stderr",
      text: error.message
    });
    broadcastExecutionStatus(job);
  });
});

app.get("/api/session/:key/executions", (req, res) => {
  const key = req.params.key.trim();
  if (!terminalExecutions.has(key)) {
    res.json({ executions: [] });
    return;
  }
  const executions = [...terminalExecutions.get(key).values()].sort((left, right) =>
    right.startedAt.localeCompare(left.startedAt)
  );
  res.json({ executions });
});

app.get("/api/session/:key/executions/:id", (req, res) => {
  const key = req.params.key.trim();
  const id = req.params.id.trim();
  const job = terminalExecutions.get(key)?.get(id);
  if (!job) {
    res.status(404).json({ error: "Exécution introuvable." });
    return;
  }
  res.json(job);
});

app.get("/api/session/:key/executions/:id/events", (req, res) => {
  const key = req.params.key.trim();
  const id = req.params.id.trim();
  const job = terminalExecutions.get(key)?.get(id);
  if (!job) {
    res.status(404).json({ error: "Exécution introuvable." });
    return;
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
  res.write(`event: execution\ndata: ${JSON.stringify(job)}\n\n`);

  const interval = setInterval(() => {
    const current = terminalExecutions.get(key)?.get(id);
    if (!current) return;
    res.write(`event: execution\ndata: ${JSON.stringify(current)}\n\n`);
    if (current.state !== "running") {
      res.write("event: done\ndata: {}\n\n");
      clearInterval(interval);
      res.end();
    }
  }, 300);
  req.on("close", () => clearInterval(interval));
});

app.get("/api/session/:key/agents", async (req, res) => {
  const key = req.params.key.trim();
  const container = sessions.get(key);
  if (!container) {
    res.status(404).json({ error: "Connecte d’abord la session terminal." });
    return;
  }

  try {
    const agents = {};
    for (const [name, agent] of Object.entries(AI_CLI_INSTALLERS)) {
      const job = aiInstallations.get(aiInstallationKey(key, name));
      if (job?.state === "running") {
        agents[name] = false;
      } else {
        const output = await runContainerCommand(container, agent.statusCommand + " && printf installed || printf missing");
        agents[name] = output.trim() === "installed";
      }
    }
    res.json({ agents, installations: getAiInstallationSnapshot(key) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/session/:key/agents/installations", (req, res) => {
  const key = req.params.key.trim();
  if (!sessions.has(key)) {
    res.status(404).json({ error: "Connecte d’abord la session terminal." });
    return;
  }
  res.json({ installations: getAiInstallationSnapshot(key) });
});

app.post("/api/session/:key/agents/:name/install", async (req, res) => {
  const key = req.params.key.trim();
  const container = sessions.get(key);
  if (!container) {
    res.status(404).json({ error: "Connecte d’abord la session terminal." });
    return;
  }

  const agent = AI_CLI_INSTALLERS[req.params.name];
  if (!agent) {
    res.status(404).json({ error: "Outil IA non pris en charge." });
    return;
  }

  const installationKey = aiInstallationKey(key, req.params.name);
  const activeJob = aiInstallations.get(installationKey);
  if (activeJob?.state === "running") {
    res.status(202).json({ installation: getAiInstallationSnapshot(key)[req.params.name] });
    return;
  }

  const job = {
    state: "running",
    progress: null,
    message: "Vérification de l’installation…",
    pendingOutput: "",
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  aiInstallations.set(installationKey, job);

  void (async () => {
    const installed = await runContainerCommand(
      container,
      agent.statusCommand + " && printf installed || printf missing"
    );
    if (installed.trim() === "installed") {
      await launchAiAgent(container, agent);
      job.state = "completed";
      job.progress = 100;
      job.message = `Déjà installé et lancé dans le terminal (${agent.launchCommand}).`;
      job.updatedAt = new Date().toISOString();
      return;
    }

    job.message = "Démarrage de l’installateur…";
    job.updatedAt = new Date().toISOString();
    await runContainerCommand(container, agent.command, (chunk) => updateAiInstallationProgress(job, chunk));
    await launchAiAgent(container, agent);
    job.state = "completed";
    job.progress = 100;
    job.message = `Installé et lancé dans le terminal (${agent.launchCommand}).`;
    job.updatedAt = new Date().toISOString();
  })().catch((error) => {
    job.state = "failed";
    job.message = "Échec de l’installation.";
    job.error = error.message.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "").slice(0, 500);
    job.updatedAt = new Date().toISOString();
  });

  res.status(202).json({ installation: getAiInstallationSnapshot(key)[req.params.name] });
});

app.post("/api/session/:key/agents/:name/launch", async (req, res) => {
  const key = req.params.key.trim();
  const container = sessions.get(key);
  if (!container) {
    res.status(404).json({ error: "Connecte d’abord la session terminal." });
    return;
  }

  const agent = AI_CLI_INSTALLERS[req.params.name];
  if (!agent) {
    res.status(404).json({ error: "Outil IA non pris en charge." });
    return;
  }

  const activeJob = aiInstallations.get(aiInstallationKey(key, req.params.name));
  if (activeJob?.state === "running") {
    res.status(409).json({ error: "Attends la fin de l’installation avant de lancer cet agent." });
    return;
  }

  try {
    const installed = await runContainerCommand(
      container,
      agent.statusCommand + " && printf installed || printf missing"
    );
    if (installed.trim() !== "installed") {
      res.status(409).json({ error: `${agent.launchCommand} n’est pas installé.` });
      return;
    }
    await launchAiAgent(container, agent);
    res.json({ launched: true, command: agent.launchCommand });
  } catch (error) {
    res.status(500).json({ error: error.message });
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
const wss = new WebSocketServer({
  server,
  path: "/ws",
  verifyClient: (info, callback) => {
    if (mode !== "local" || isTrustedLocalRequest(info.req)) {
      callback(true);
    } else {
      callback(false, 403, "Local mode is restricted to this machine.");
    }
  }
});

function broadcastExecutionStatus(job) {
  if (!wss) return;
  for (const client of wss.clients) {
    if (
      client.readyState === client.OPEN &&
      client._webterminalSessionKey === job.key
    ) {
      client.send(JSON.stringify({ type: "execution", execution: job }));
    }
  }
}

wss.on("connection", async (socket, request) => {
  const connectionUrl = new URL(request.url, "http://localhost");
  const key = connectionUrl.searchParams.get("session");
  socket._webterminalSessionKey = key;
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

    await ensureContainerTerminal(container);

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
            const activePane = (await runContainerCommand(
              container,
              "tmux display-message -p -t main '#{pane_id}'"
            )).trim();
            if (!/^%\d+$/.test(activePane)) throw new Error("Impossible de trouver le panneau actif du terminal.");
            const screen = await runContainerCommand(container, `tmux capture-pane -e -p -t '${activePane}'`);
            const cursor = await runContainerCommand(
              container,
              `tmux display-message -p -t '${activePane}' '#{cursor_x},#{cursor_y}'`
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
const listenHost = mode === "local" ? "127.0.0.1" : "0.0.0.0";
server.listen(port, listenHost, () => {
  console.log(`Web terminal listening on port ${port} (mode: ${mode})`);
});
