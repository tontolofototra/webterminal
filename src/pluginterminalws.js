import WebSocket from "ws";

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function getDefaultWebterminalUrl() {
  if (process.env.WEBTERMINAL_URL) return process.env.WEBTERMINAL_URL;
  const protocol = (process.env.WEBTERMINAL_PROTOCOL || "http").replace(/:$/, "");
  const host = process.env.WEBTERMINAL_HOST || "127.0.0.1";
  const port = process.env.WEBTERMINAL_PORT || process.env.PORT || "3000";
  const formattedHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return new URL("/", `${protocol}://${formattedHost}:${port}`).origin;
}

export class PlugTerminalWS {
  constructor({
    url,
    webterminalUrl = getDefaultWebterminalUrl(),
    inputId = "wswebterminal",
    outputId = "wswebterminal-output",
    reconnect = true,
    reconnectDelay = 500,
    fetchImpl = globalThis.fetch,
  }) {
    if (!url) throw new Error("A WebSocketLinker url is required.");
    this.url = url;
    this.webterminalUrl = webterminalUrl.replace(/\/$/, "");
    this.inputId = inputId;
    this.outputId = outputId;
    this.reconnect = reconnect;
    this.reconnectDelay = reconnectDelay;
    this.fetchImpl = fetchImpl;
    this.socket = null;
    this.closed = false;
    this.attempt = 0;
    this.sessionInitializations = new Map();
  }

  async connect() {
    this.closed = false;
    await this.openSocket();
  }

  async ensureTargetSession(sessionKey) {
    let initialization = this.sessionInitializations.get(sessionKey);
    if (!initialization) {
      initialization = (async () => {
        const response = await this.fetchImpl(
          `${this.webterminalUrl}/api/session/${encodeURIComponent(sessionKey)}`,
          { method: "POST" },
        );
        const result = await response.json();
        if (!response.ok) {
          throw new Error(result.error || `Could not initialize Webterminal session (${response.status}).`);
        }
      })();
      this.sessionInitializations.set(sessionKey, initialization);
    }
    try {
      await initialization;
    } finally {
      if (this.sessionInitializations.get(sessionKey) === initialization) {
        this.sessionInitializations.delete(sessionKey);
      }
    }
  }

  openSocket() {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(this.url);
      this.socket = socket;
      let settled = false;

      socket.once("open", () => {
        this.attempt = 0;
        socket.send(JSON.stringify({ action: "subscribe", id: this.inputId }));
        this.onceSubscribed(socket).then(() => {
          if (!settled) {
            settled = true;
            resolve();
          }
        }).catch(reject);
      });

      socket.once("error", (error) => {
        if (!settled) {
          settled = true;
          reject(error);
        }
      });

      socket.on("message", (raw) => {
        let message;
        try {
          message = JSON.parse(raw.toString());
        } catch {
          void this.sendOutput({ type: "protocol-error", error: "Invalid relay JSON." });
          return;
        }
        if (message.action === "subscribed" && message.id === this.inputId) return;
        if (message.action === "message" && message.id === this.inputId) {
          void this.handleCommand(message.data);
        }
      });

      socket.once("close", () => {
        if (!this.closed && this.reconnect) void this.reconnectSocket();
      });
    });
  }

  onceSubscribed(socket) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Subscription acknowledgement timed out.")), 10000);
      const handler = (raw) => {
        try {
          const message = JSON.parse(raw.toString());
          if (message.action === "subscribed" && message.id === this.inputId) {
            clearTimeout(timeout);
            socket.off("message", handler);
            resolve();
          } else if (message.action === "error") {
            clearTimeout(timeout);
            socket.off("message", handler);
            reject(new Error(message.error || "Relay rejected the subscription."));
          }
        } catch {
          // The relay message handler reports malformed relay responses.
        }
      };
      socket.on("message", handler);
    });
  }

  async reconnectSocket() {
    this.attempt += 1;
    const delay = Math.min(this.reconnectDelay * (2 ** (this.attempt - 1)), 30000);
    await sleep(delay);
    if (this.closed) return;
    try {
      await this.openSocket();
    } catch {
      if (!this.closed && this.reconnect) void this.reconnectSocket();
    }
  }

  close() {
    this.closed = true;
    this.socket?.close();
  }

  async handleCommand(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload) || typeof payload.command !== "string") {
      await this.sendOutput({ type: "error", error: "Expected an object with a command string." });
      return;
    }
    const targetSessionKey = typeof payload.targetSessionKey === "string"
      ? payload.targetSessionKey.trim()
      : "";
    if (!targetSessionKey || targetSessionKey.length > 128) {
      await this.sendOutput({
        type: "error",
        id: typeof payload.id === "string" ? payload.id : undefined,
        requestedTargetSessionKey: payload.targetSessionKey,
        error: "A valid targetSessionKey is required."
      });
      return;
    }
    const id = typeof payload.id === "string" && payload.id
      ? payload.id
      : `relay-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    try {
      await this.ensureTargetSession(targetSessionKey);
      const response = await this.fetchImpl(
        `${this.webterminalUrl}/api/session/${encodeURIComponent(targetSessionKey)}/execute`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id, command: payload.command }),
        },
      );
      const job = await response.json();
      await this.sendOutput({
        type: "accepted",
        id,
        state: job.state,
        httpStatus: response.status,
        command: payload.command,
      }, targetSessionKey);
      if (!response.ok) return;

      await this.waitAndPublish(id, targetSessionKey);
    } catch (error) {
      await this.sendOutput({
        type: "error",
        id,
        error: error instanceof Error ? error.message : String(error),
      }, targetSessionKey);
    }
  }

  async waitAndPublish(id, targetSessionKey) {
    let previousOutput = "";
    for (;;) {
      const response = await this.fetchImpl(
        `${this.webterminalUrl}/api/session/${encodeURIComponent(targetSessionKey)}/executions/${encodeURIComponent(id)}`,
      );
      if (!response.ok) {
        await this.sendOutput({
          type: "error",
          id,
          httpStatus: response.status,
          error: "Could not read the Webterminal execution.",
        }, targetSessionKey);
        return;
      }
      const job = await response.json();
      const addedOutput = typeof job.output === "string"
        ? job.output.slice(previousOutput.length)
        : "";
      if (addedOutput) await this.sendOutput({ type: "output", id, data: addedOutput }, targetSessionKey);
      previousOutput = typeof job.output === "string" ? job.output : "";

      if (job.state !== "running") {
        await this.sendOutput({
          type: "completed",
          id,
          state: job.state,
          exitCode: job.exitCode,
          output: job.output,
        }, targetSessionKey);
        return;
      }
      await sleep(250);
    }
  }

  sendOutput(data, targetSessionKey) {
    if (this.socket?.readyState !== WebSocket.OPEN) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.socket.send(JSON.stringify({
        action: "send",
        id: this.outputId,
        data: {
          ...data,
          ...(targetSessionKey ? { targetSessionKey } : {})
        }
      }), (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }
}
