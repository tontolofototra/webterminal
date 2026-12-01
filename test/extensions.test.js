import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { registerExtensions } from "../lib/extensions.js";

async function createFixture(t, config, plugin = `export default {
  manifest: {
    id: "sample",
    name: "Sample",
    version: "1.0.0",
    description: "Test extension",
    permissions: ["api:routes", "ui:panels", "ui:themes"],
    themes: [{ id: "dark", name: "Dark", colors: { background: "#000000" } }],
    panels: [{ id: "panel", title: "Panel", description: "", actions: [
      { id: "status", label: "Status", method: "GET", route: "status" }
    ] }]
  },
  register({ registerRoute }) {
    registerRoute("get", "status", (_request, response) => response.json({ ok: true }));
  }
};`) {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), "webterminal-extensions-"));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  await mkdir(path.join(rootDir, "extensions"));
  await writeFile(path.join(rootDir, "webterminal.extensions.json"), JSON.stringify(config));
  await writeFile(path.join(rootDir, "extensions", "sample.js"), plugin);
  return rootDir;
}

function createAppStub() {
  const routes = new Map();
  return {
    routes,
    get(route, handler) {
      routes.set(`GET ${route}`, handler);
    },
    post(route, handler) {
      routes.set(`POST ${route}`, handler);
    },
    put(route, handler) {
      routes.set(`PUT ${route}`, handler);
    },
    patch(route, handler) {
      routes.set(`PATCH ${route}`, handler);
    },
    delete(route, handler) {
      routes.set(`DELETE ${route}`, handler);
    }
  };
}

test("disabled extensions expose no routes or UI metadata", async (t) => {
  const rootDir = await createFixture(t, { extensions: [] });
  const app = createAppStub();

  await registerExtensions(app, {}, { rootDir });

  assert.deepEqual([...app.routes.keys()], ["GET /api/extensions"]);
  const response = { json(value) { this.body = value; } };
  app.routes.get("GET /api/extensions")({}, response);
  assert.deepEqual(response.body, { extensions: [] });
});

test("granted extensions register namespaced routes and publish only granted UI", async (t) => {
  const rootDir = await createFixture(t, {
    extensions: [{ id: "sample", permissions: ["api:routes", "ui:panels"] }]
  });
  const app = createAppStub();

  await registerExtensions(app, {}, { rootDir });

  assert.ok(app.routes.has("GET /api/extensions/sample/status"));
  const response = { json(value) { this.body = value; } };
  app.routes.get("GET /api/extensions")({}, response);
  assert.equal(response.body.extensions[0].themes.length, 0);
  assert.equal(response.body.extensions[0].panels.length, 1);
  const routeResponse = { json(value) { this.body = value; } };
  app.routes.get("GET /api/extensions/sample/status")({}, routeResponse);
  assert.deepEqual(routeResponse.body, { ok: true });
});

test("extension route registration fails without the API permission", async (t) => {
  const plugin = `export default {
    manifest: {
      id: "sample", name: "Sample", version: "1.0.0", description: "Test",
      permissions: ["api:routes"]
    },
    register({ registerRoute }) {
      registerRoute("get", "status", () => {});
    }
  };`;
  const rootDir = await createFixture(t, {
    extensions: [{ id: "sample", permissions: [] }]
  }, plugin);

  await assert.rejects(registerExtensions(createAppStub(), {}, { rootDir }), /api:routes permission/);
});

test("theme metadata rejects values that could inject CSS", async (t) => {
  const plugin = `export default {
    manifest: {
      id: "sample", name: "Sample", version: "1.0.0", description: "Test",
      permissions: ["ui:themes"],
      themes: [{ id: "bad", name: "Bad", colors: { background: "url(https://example.test)" } }]
    },
    register() {}
  };`;
  const rootDir = await createFixture(t, {
    extensions: [{ id: "sample", permissions: ["ui:themes"] }]
  }, plugin);

  await assert.rejects(registerExtensions(createAppStub(), {}, { rootDir }), /invalid theme color/);
});
