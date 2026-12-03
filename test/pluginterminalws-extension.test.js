import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import { WebSocketServer } from "ws";
import extension from "../extensions/pluginterminalws.js";
import packagedExtension from "../pluginterminalws/extensions/pluginterminalws.js";
import { PlugTerminalWS } from "../src/pluginterminalws.js";

test("relay status derives the forwarded URL and test page channels from the request origin", async (t) => {
  const environmentKeys = [
    "WEBSOCKETLINKER_URL",
    "WEBSOCKETLINKER_HOST",
    "WEBSOCKETLINKER_PORT",
    "WEBSOCKETLINKER_PROTOCOL",
    "WEBSOCKETLINKER_PUBLIC_URL",
    "WEBSOCKETLINKER_TEST_URL",
    "PLUGINTERMINALWS_INPUT_ID",
    "PLUGINTERMINALWS_OUTPUT_ID",
    "WEBTERMINAL_SESSION",
    "PLUGINTERMINALWS_AUTO_CONNECT"
  ];
  const previousEnvironment = new Map(environmentKeys.map((key) => [key, process.env[key]]));
  for (const key of environmentKeys) delete process.env[key];
  process.env.PLUGINTERMINALWS_AUTO_CONNECT = "false";
  t.after(() => {
    for (const [key, value] of previousEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const request = {
    protocol: "https",
    get(name) {
      return name === "origin" ? "https://glowing-succotash-4q9qqp5gwvqxc79vq-3000.app.github.dev" : undefined;
    }
  };

  for (const candidate of [extension, packagedExtension]) {
    const routes = new Map();
    await candidate.register({
      registerRoute(method, route, handler) {
        routes.set(`${method} ${route}`, handler);
      }
    });

    const response = {
      json(value) {
        this.body = value;
      }
    };
    routes.get("get status")(request, response);

    const details = response.body;
    assert.equal(details.relayUrl, "ws://127.0.0.1:8080/ws");
    assert.equal(details.browserRelayUrl, "wss://glowing-succotash-4q9qqp5gwvqxc79vq-8080.app.github.dev/ws");
    assert.equal(details.inputId, "wswebterminal");
    assert.equal(details.outputId, "wswebterminal-output");
    assert.equal(details.defaultTargetSessionKey, "demo");
    assert.equal(details.routingMode, "per-message");
    const testPageUrl = new URL(details.testPageUrl);
    assert.equal(testPageUrl.origin, "https://glowing-succotash-4q9qqp5gwvqxc79vq-8080.app.github.dev");
    assert.equal(testPageUrl.pathname, "/test.html");
    assert.equal(testPageUrl.searchParams.get("url"), details.browserRelayUrl);
    assert.equal(testPageUrl.searchParams.get("send"), details.inputId);
    assert.equal(testPageUrl.searchParams.get("subscribe"), details.outputId);
    assert.equal(testPageUrl.searchParams.get("targetSessionKey"), details.defaultTargetSessionKey);
  }
});

test("relay status uses configured public relay and test-page URLs", async (t) => {
  const environmentKeys = [
    "WEBSOCKETLINKER_URL",
    "WEBSOCKETLINKER_HOST",
    "WEBSOCKETLINKER_PORT",
    "WEBSOCKETLINKER_PROTOCOL",
    "WEBSOCKETLINKER_PUBLIC_URL",
    "WEBSOCKETLINKER_TEST_URL",
    "PLUGINTERMINALWS_AUTO_CONNECT"
  ];
  const previousEnvironment = new Map(environmentKeys.map((key) => [key, process.env[key]]));
  Object.assign(process.env, {
    WEBSOCKETLINKER_URL: "ws://127.0.0.1:9876/custom-ws",
    WEBSOCKETLINKER_PUBLIC_URL: "wss://relay.example.test:9443/relay",
    WEBSOCKETLINKER_TEST_URL: "https://test.example.test/tools/relay",
    PLUGINTERMINALWS_AUTO_CONNECT: "false"
  });
  t.after(() => {
    for (const [key, value] of previousEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  for (const candidate of [extension, packagedExtension]) {
    const routes = new Map();
    await candidate.register({
      registerRoute(method, route, handler) {
        routes.set(`${method} ${route}`, handler);
      }
    });
    const response = { json(value) { this.body = value; } };
    routes.get("get status")({
      protocol: "https",
      get(name) {
        return name === "origin" ? "https://webterminal.example.test" : undefined;
      }
    }, response);

    assert.equal(response.body.relayUrl, "ws://127.0.0.1:9876/custom-ws");
    assert.equal(response.body.browserRelayUrl, "wss://relay.example.test:9443/relay");
    const testPageUrl = new URL(response.body.testPageUrl);
    assert.equal(testPageUrl.origin, "https://test.example.test");
    assert.equal(testPageUrl.pathname, "/tools/relay");
    assert.equal(testPageUrl.searchParams.get("url"), response.body.browserRelayUrl);
  }
});

test("relay host, protocol, and port build consistent internal and browser URLs", async (t) => {
  const environmentKeys = [
    "WEBSOCKETLINKER_URL",
    "WEBSOCKETLINKER_HOST",
    "WEBSOCKETLINKER_PORT",
    "WEBSOCKETLINKER_PROTOCOL",
    "WEBSOCKETLINKER_PUBLIC_URL",
    "WEBSOCKETLINKER_TEST_URL",
    "PLUGINTERMINALWS_AUTO_CONNECT"
  ];
  const previousEnvironment = new Map(environmentKeys.map((key) => [key, process.env[key]]));
  delete process.env.WEBSOCKETLINKER_URL;
  delete process.env.WEBSOCKETLINKER_PUBLIC_URL;
  delete process.env.WEBSOCKETLINKER_TEST_URL;
  Object.assign(process.env, {
    WEBSOCKETLINKER_HOST: "relay.example.test",
    WEBSOCKETLINKER_PORT: "9443",
    WEBSOCKETLINKER_PROTOCOL: "wss",
    PLUGINTERMINALWS_AUTO_CONNECT: "false"
  });
  t.after(() => {
    for (const [key, value] of previousEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const routes = new Map();
  await extension.register({
    registerRoute(method, route, handler) {
      routes.set(`${method} ${route}`, handler);
    }
  });
  const response = { json(value) { this.body = value; } };
  routes.get("get status")({
    protocol: "https",
    get(name) {
      return name === "origin" ? "https://webterminal.example.test" : undefined;
    }
  }, response);

  assert.equal(response.body.relayUrl, "wss://relay.example.test:9443/ws");
  assert.equal(response.body.browserRelayUrl, response.body.relayUrl);
  assert.equal(new URL(response.body.testPageUrl).origin, "https://relay.example.test:9443");
});

test("plugin resolves the Webterminal endpoint from environment configuration", (t) => {
  const environmentKeys = [
    "WEBTERMINAL_URL",
    "WEBTERMINAL_PROTOCOL",
    "WEBTERMINAL_HOST",
    "WEBTERMINAL_PORT",
    "PORT"
  ];
  const previousEnvironment = new Map(environmentKeys.map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of previousEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  delete process.env.WEBTERMINAL_URL;
  delete process.env.PORT;
  process.env.WEBTERMINAL_PROTOCOL = "https";
  process.env.WEBTERMINAL_HOST = "terminal.example.test";
  process.env.WEBTERMINAL_PORT = "9443";
  const configuredPlugin = new PlugTerminalWS({ url: "ws://relay.example.test/ws" });
  assert.equal(configuredPlugin.webterminalUrl, "https://terminal.example.test:9443");
  configuredPlugin.close();

  process.env.WEBTERMINAL_URL = "https://override.example.test/base/";
  const overriddenPlugin = new PlugTerminalWS({ url: "ws://relay.example.test/ws" });
  assert.equal(overriddenPlugin.webterminalUrl, "https://override.example.test/base");
  overriddenPlugin.close();
});

test("extension connects automatically and subscribes once to the global command channel", async (t) => {
  const environmentKeys = [
    "WEBSOCKETLINKER_URL",
    "WEBSOCKETLINKER_HOST",
    "WEBSOCKETLINKER_PORT",
    "WEBSOCKETLINKER_PROTOCOL",
    "WEBSOCKETLINKER_PUBLIC_URL",
    "WEBSOCKETLINKER_TEST_URL",
    "WEBTERMINAL_URL",
    "PLUGINTERMINALWS_AUTO_CONNECT"
  ];
  const previousEnvironment = new Map(environmentKeys.map((key) => [key, process.env[key]]));
  const relayHttp = http.createServer();
  const relay = new WebSocketServer({ noServer: true });
  let disconnect;

  relayHttp.on("upgrade", (request, socket, head) => {
    relay.handleUpgrade(request, socket, head, (webSocket) => relay.emit("connection", webSocket));
  });
  relayHttp.listen(0, "127.0.0.1");
  await once(relayHttp, "listening");

  const subscription = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for automatic relay subscription.")), 3000);
    relay.on("connection", (socket) => {
      socket.on("message", (raw) => {
        const message = JSON.parse(raw.toString());
        if (message.action !== "subscribe") return;
        clearTimeout(timer);
        socket.send(JSON.stringify({ action: "subscribed", id: message.id }));
        resolve(message);
      });
    });
  });

  process.env.WEBSOCKETLINKER_URL = `ws://127.0.0.1:${relayHttp.address().port}/ws`;
  process.env.PLUGINTERMINALWS_AUTO_CONNECT = "true";
  delete process.env.WEBTERMINAL_URL;

  t.after(async () => {
    disconnect?.(null, { json() {} });
    for (const [key, value] of previousEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await new Promise((resolve) => relay.close(resolve));
    await new Promise((resolve) => relayHttp.close(resolve));
  });

  const routes = new Map();
  await extension.register({
    registerRoute(method, route, handler) {
      routes.set(`${method} ${route}`, handler);
    }
  });
  disconnect = routes.get("post disconnect");

  assert.deepEqual(await subscription, { action: "subscribe", id: "wswebterminal" });
});
