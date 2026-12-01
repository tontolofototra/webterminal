import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const availablePermissions = new Set(["api:routes", "ui:panels", "ui:themes"]);
const allowedMethods = new Set(["get", "post", "put", "patch", "delete"]);
const themeProperties = new Set(["background", "foreground", "accent", "muted", "line"]);
const colorPattern = /^#[\da-f]{3}(?:[\da-f]{3}|[\da-f]{5})?$/i;

function assertString(value, label, pattern = /^.+$/) {
  if (typeof value !== "string" || value.length > 200 || !pattern.test(value)) {
    throw new Error(`Invalid extension ${label}.`);
  }
}

function validateManifest(manifest, extensionId) {
  if (!manifest || manifest.id !== extensionId) {
    throw new Error(`Extension ${extensionId} must export a matching manifest id.`);
  }
  assertString(manifest.name, "name");
  assertString(manifest.version, "version", /^\d+\.\d+\.\d+(?:-[\da-z.-]+)?$/i);
  if (typeof manifest.description !== "string" || manifest.description.length > 1000) {
    throw new Error(`Extension ${extensionId} must export a short description.`);
  }
  if (!Array.isArray(manifest.permissions) ||
      manifest.permissions.some((permission) => !availablePermissions.has(permission)) ||
      new Set(manifest.permissions).size !== manifest.permissions.length) {
    throw new Error(`Extension ${extensionId} declares invalid permissions.`);
  }
  if ((manifest.themes !== undefined && !Array.isArray(manifest.themes)) ||
      (manifest.panels !== undefined && !Array.isArray(manifest.panels))) {
    throw new Error(`Extension ${extensionId} has invalid UI metadata.`);
  }

  for (const theme of manifest.themes || []) {
    assertString(theme.id, "theme id", /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assertString(theme.name, "theme name");
    if (!theme.colors || typeof theme.colors !== "object" || Array.isArray(theme.colors)) {
      throw new Error(`Extension ${extensionId} has an invalid theme.`);
    }
    for (const [property, value] of Object.entries(theme.colors)) {
      if (!themeProperties.has(property) || typeof value !== "string" || !colorPattern.test(value)) {
        throw new Error(`Extension ${extensionId} has an invalid theme color.`);
      }
    }
  }

  for (const panel of manifest.panels || []) {
    assertString(panel.id, "panel id", /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assertString(panel.title, "panel title");
    if (typeof panel.description !== "string" || panel.description.length > 1000 ||
        !Array.isArray(panel.actions)) {
      throw new Error(`Extension ${extensionId} has an invalid panel.`);
    }
    for (const action of panel.actions) {
      assertString(action.id, "action id", /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      assertString(action.label, "action label");
      assertString(action.method, "action method", /^(GET|POST|PUT|PATCH|DELETE)$/);
      assertString(action.route, "action route", /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*$/);
    }
  }
}

export async function registerExtensions(app, express, {
  rootDir,
  configPath = process.env.WEBTERMINAL_EXTENSIONS_CONFIG ||
    path.join(rootDir, "webterminal.extensions.json")
}) {
  const config = JSON.parse(await readFile(configPath, "utf8"));
  if (!config || !Array.isArray(config.extensions)) {
    throw new Error("webterminal.extensions.json must contain an extensions array.");
  }

  const ids = new Set();
  const publicExtensions = [];

  for (const entry of config.extensions) {
    if (!entry || typeof entry.id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.id) ||
        ids.has(entry.id)) {
      throw new Error("Extension configuration contains an invalid or duplicate id.");
    }
    ids.add(entry.id);
    if (!Array.isArray(entry.permissions) ||
        entry.permissions.some((permission) => !availablePermissions.has(permission)) ||
        new Set(entry.permissions).size !== entry.permissions.length) {
      throw new Error(`Extension ${entry.id} has invalid permission grants.`);
    }

    const extensionPath = path.join(rootDir, "extensions", `${entry.id}.js`);
    const loaded = await import(pathToFileURL(extensionPath).href);
    const extension = loaded.default;
    const manifest = extension?.manifest;
    validateManifest(manifest, entry.id);
    if (typeof extension.register !== "function") {
      throw new Error(`Extension ${entry.id} must export a register function.`);
    }
    if (entry.permissions.some((permission) => !manifest.permissions.includes(permission))) {
      throw new Error(`Extension ${entry.id} was granted a permission it does not declare.`);
    }

    const grants = new Set(entry.permissions);
    const registerRoute = (method, route, handler) => {
      if (!grants.has("api:routes")) {
        throw new Error(`Extension ${entry.id} needs the api:routes permission.`);
      }
      if (!allowedMethods.has(method) ||
          typeof route !== "string" ||
          !/^[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*$/.test(route) ||
          typeof handler !== "function") {
        throw new Error(`Extension ${entry.id} registered an invalid API route.`);
      }
      app[method](`/api/extensions/${entry.id}/${route}`, handler);
    };

    await extension.register({
      express,
      registerRoute,
      permissions: new Set(entry.permissions)
    });

    publicExtensions.push({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      permissions: entry.permissions,
      themes: grants.has("ui:themes") ? (manifest.themes || []) : [],
      panels: grants.has("ui:panels") ? (manifest.panels || []) : []
    });
  }

  app.get("/api/extensions", (_request, response) => {
    response.json({ extensions: publicExtensions });
  });

  return publicExtensions;
}
