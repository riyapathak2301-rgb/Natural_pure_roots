"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const clientSource = fs.readFileSync(path.resolve(__dirname, "../js/account-api.js"), "utf8");

async function createClient(location, configuredUrl = "") {
  const calls = [];
  const window = {
    location,
    PURE_ROOTS_API_BASE_URL: configuredUrl,
  };
  const fetch = async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({ user: null, csrfToken: "test-csrf-token" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  vm.runInNewContext(clientSource, { window, fetch, Headers, URL, Response });
  await window.PureRootsAccountApi.ready;
  return { api: window.PureRootsAccountApi, calls };
}

test("account API selects the backend port for local and Codespaces frontends", async () => {
  const local = await createClient({
    hostname: "localhost",
    origin: "http://localhost:8000",
    port: "8000",
    protocol: "http:",
    href: "http://localhost:8000/account.html",
  });
  assert.equal(local.calls[0].url, "http://localhost:3000/api/session");
  assert.equal(local.calls[0].options.credentials, "include");

  const codespaces = await createClient({
    hostname: "curious-codespace-8000.app.github.dev",
    origin: "https://curious-codespace-8000.app.github.dev",
    port: "",
    protocol: "https:",
    href: "https://curious-codespace-8000.app.github.dev/account.html",
  });
  assert.equal(codespaces.calls[0].url, "https://curious-codespace-3000.app.github.dev/api/session");
});

test("account API honors an explicitly configured origin and includes cookies", async () => {
  const configured = await createClient(
    {
      hostname: "store.example.test",
      origin: "https://store.example.test",
      port: "",
      protocol: "https:",
      href: "https://store.example.test/account.html",
    },
    "https://api.example.test",
  );
  assert.equal(configured.calls[0].url, "https://api.example.test/api/session");
  await configured.api.request("/api/profile");
  assert.equal(configured.calls[1].url, "https://api.example.test/api/profile");
  assert.equal(configured.calls[1].options.credentials, "include");
});
