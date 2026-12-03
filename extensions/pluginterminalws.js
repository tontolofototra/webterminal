import { PlugTerminalWS } from "../src/pluginterminalws.js";

let plugin = null;
let connectionError = null;
let reconnectTimer = null;
let reconnectAttempt = 0;
let autoConnectEnabled = true;

function getConnectionOptions() {
  const relayHost = process.env.WEBSOCKETLINKER_HOST || "127.0.0.1";
  const relayPort = process.env.WEBSOCKETLINKER_PORT || "8080";
  const relayProtocol = (process.env.WEBSOCKETLINKER_PROTOCOL || "ws").replace(/:$/, "");
  const formattedRelayHost = relayHost.includes(":") && !relayHost.startsWith("[")
    ? `[${relayHost}]`
    : relayHost;
  const relayUrl = process.env.WEBSOCKETLINKER_URL ||
    new URL("/ws", `${relayProtocol}://${formattedRelayHost}:${relayPort}`).href;
  const relayAddress = new URL(relayUrl);
  const browserRelayPort = relayAddress.port || (relayAddress.protocol === "wss:" ? "443" : "80");
  const inputId = process.env.PLUGINTERMINALWS_INPUT_ID || "wswebterminal";
  const outputId = process.env.PLUGINTERMINALWS_OUTPUT_ID || "wswebterminal-output";
  const defaultTargetSessionKey = process.env.WEBTERMINAL_SESSION || "demo";
  return {
    relayUrl,
    relayAddress,
    browserRelayPort,
    inputId,
    outputId,
    defaultTargetSessionKey
  };
}

function getConnectionDetails(request) {
  const {
    relayUrl,
    relayAddress,
    browserRelayPort,
    inputId,
    outputId,
    defaultTargetSessionKey
  } = getConnectionOptions();
  const forwardedProtocol = request.get("x-forwarded-proto")?.split(",")[0];
  const pageAddress = request.get("origin") ||
    request.get("referer") ||
    `${forwardedProtocol || request.protocol}://${request.get("x-forwarded-host") || request.get("host")}`;
  const pageUrl = new URL(pageAddress);

  const isLoopbackRelay = ["localhost", "127.0.0.1", "::1"].includes(relayAddress.hostname);
  let browserRelayAddress;
  if (process.env.WEBSOCKETLINKER_PUBLIC_URL) {
    browserRelayAddress = new URL(process.env.WEBSOCKETLINKER_PUBLIC_URL);
  } else if (isLoopbackRelay) {
    if (/-\d+\.app\.github\.dev$/.test(pageUrl.hostname)) {
      pageUrl.hostname = pageUrl.hostname.replace(
        /-\d+(?=\.app\.github\.dev$)/,
        `-${browserRelayPort}`
      );
    } else {
      pageUrl.port = browserRelayPort;
    }
    pageUrl.pathname = relayAddress.pathname || "/ws";
    pageUrl.search = relayAddress.search;
    pageUrl.hash = "";
    browserRelayAddress = pageUrl;
  } else {
    browserRelayAddress = new URL(relayUrl);
  }

  if (pageUrl.protocol === "https:" && browserRelayAddress.protocol === "ws:") {
    browserRelayAddress.protocol = "wss:";
  } else if (isLoopbackRelay && !process.env.WEBSOCKETLINKER_PUBLIC_URL) {
    browserRelayAddress.protocol = pageUrl.protocol === "https:" ? "wss:" : "ws:";
  }
  browserRelayAddress.hash = "";
  const browserRelayUrl = browserRelayAddress.href;

  const configuredTestPageUrl = process.env.WEBSOCKETLINKER_TEST_URL;
  const testPageUrl = new URL(
    configuredTestPageUrl || browserRelayUrl.replace(/^ws(s?):/, "http$1:")
  );
  if (!configuredTestPageUrl) testPageUrl.pathname = "/test.html";
  testPageUrl.search = "";
  testPageUrl.hash = "";
  testPageUrl.searchParams.set("url", browserRelayUrl);
  testPageUrl.searchParams.set("subscribe", outputId);
  testPageUrl.searchParams.set("send", inputId);
  testPageUrl.searchParams.set("targetSessionKey", defaultTargetSessionKey);

  return {
    relayUrl,
    browserRelayUrl,
    testPageUrl: testPageUrl.href,
    inputId,
    outputId,
    defaultTargetSessionKey,
    routingMode: "per-message"
  };
}

function clearReconnectTimer() {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
}

function scheduleReconnect() {
  if (!autoConnectEnabled || reconnectTimer) return;
  reconnectAttempt += 1;
  const delay = Math.min(1000 * (2 ** (reconnectAttempt - 1)), 30000);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connectPlugin();
  }, delay);
  reconnectTimer.unref?.();
}

async function connectPlugin() {
  clearReconnectTimer();
  plugin?.close();
  const options = getConnectionOptions();
  const candidate = new PlugTerminalWS({
    url: options.relayUrl,
    inputId: options.inputId,
    outputId: options.outputId
  });
  plugin = candidate;
  connectionError = null;

  try {
    await candidate.connect();
    reconnectAttempt = 0;
    return true;
  } catch (error) {
    if (plugin !== candidate) return false;
    plugin = null;
    candidate.close();
    connectionError = error instanceof Error ? error.message : String(error);
    console.error("PlugTerminal WS connection failed:", connectionError);
    scheduleReconnect();
    return false;
  }
}

export default {
  manifest: {
    id: "pluginterminalws",
    name: "PlugTerminal WS",
    version: "1.1.0",
    description: "Relie automatiquement Webterminal au relais et route chaque commande vers sa session cible.",
    permissions: ["api:routes", "ui:panels"],
    panels: [{
      id: "relay",
      title: "Terminal distant",
      description: "Connexion automatique au relais. Chaque commande porte la session Webterminal cible; toute personne pouvant publier sur le relais peut exécuter des commandes.",
      actions: [
        { id: "status", label: "Voir l’état", method: "GET", route: "status" },
        { id: "connect", label: "Se connecter", method: "POST", route: "connect" },
        { id: "disconnect", label: "Se déconnecter", method: "POST", route: "disconnect" }
      ]
    }]
  },
  register({ registerRoute }) {
    registerRoute("get", "status", (request, response) => {
      const details = getConnectionDetails(request);
      response.json({
        connected: Boolean(plugin?.socket && plugin.socket.readyState === 1),
        connectionError,
        ...details,
        relayUrl: plugin?.url || details.relayUrl,
        inputId: plugin?.inputId || details.inputId,
        outputId: plugin?.outputId || details.outputId
      });
    });

    registerRoute("post", "connect", async (request, response) => {
      const details = getConnectionDetails(request);
      autoConnectEnabled = true;
      const connected = await connectPlugin();
      response.status(connected ? 200 : 503).json({
        connected,
        ...(connectionError ? { error: connectionError } : {}),
        ...details
      });
    });

    registerRoute("post", "disconnect", (_request, response) => {
      autoConnectEnabled = false;
      clearReconnectTimer();
      plugin?.close();
      plugin = null;
      connectionError = null;
      response.json({ connected: false });
    });

    autoConnectEnabled = process.env.PLUGINTERMINALWS_AUTO_CONNECT !== "false";
    if (autoConnectEnabled) setImmediate(() => void connectPlugin());
  }
};
