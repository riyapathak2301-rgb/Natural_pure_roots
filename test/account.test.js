"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const projectRoot = path.resolve(__dirname, "..");

function availablePort() {
  return new Promise((resolve, reject) => {
    const listener = net.createServer();
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => {
      const { port } = listener.address();
      listener.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function waitForServer(processHandle, getLogs, baseUrl) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Server did not start: ${getLogs()}`)), 10_000);
    const poll = async () => {
      if (processHandle.exitCode !== null) {
        clearTimeout(timeout);
        reject(new Error(`Server exited: ${getLogs()}`));
        return;
      }
      try {
        const response = await fetch(`${baseUrl}/api/session`);
        if (response.ok) {
          clearTimeout(timeout);
          resolve();
          return;
        }
      } catch {
        // The listener has not started yet.
      }
      setTimeout(poll, 50);
    };
    poll();
  });
}

test("customer account APIs protect data and manage OTP, profile, addresses, wishlist, cart, and orders", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pure-roots-account-"));
  const resendMockPath = path.join(directory, "resend-mock.cjs");
  const sentEmailsPath = path.join(directory, "sent-emails.jsonl");
  const failedDeliveryPath = path.join(directory, "fail-delivery");
  fs.writeFileSync(
    resendMockPath,
    `
      const fs = require("node:fs");
      const Module = require("node:module");
      const originalLoad = Module._load;
      Module._load = function (request, parent, isMain) {
        if (request === "resend") {
          return {
            Resend: class {
              constructor(apiKey) {
                if (!apiKey) throw new Error("Missing test API key");
                this.emails = {
                  send: async (message) => {
                    if (fs.existsSync(process.env.TEST_RESEND_FAILURE_FILE)) {
                      return { data: null, error: { message: "simulated provider failure" } };
                    }
                    fs.appendFileSync(process.env.TEST_RESEND_CAPTURE_FILE, JSON.stringify(message) + "\\n");
                    return { data: { id: "test-email-id" }, error: null };
                  },
                };
              }
            },
          };
        }
        return originalLoad.call(this, request, parent, isMain);
      };
    `,
  );
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let logs = "";
  const server = spawn(process.execPath, ["server.js"], {
    cwd: projectRoot,
    env: {
      ...process.env,
      NODE_ENV: "test",
      PORT: String(port),
      SESSION_SECRET: "test-only-session-secret-that-is-long-enough",
      DATABASE_PATH: path.join(directory, "test.sqlite"),
      RESEND_API_KEY: "re_test_key",
      RESEND_FROM: "PURE ROOTS <no-reply@example.test>",
      TEST_RESEND_CAPTURE_FILE: sentEmailsPath,
      TEST_RESEND_FAILURE_FILE: failedDeliveryPath,
      NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require=${resendMockPath}`].filter(Boolean).join(" "),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.setEncoding("utf8").on("data", (chunk) => {
    logs += chunk;
  });
  server.stderr.setEncoding("utf8").on("data", (chunk) => {
    logs += chunk;
  });
  t.after(async () => {
    if (server.exitCode === null) {
      server.kill("SIGTERM");
      await new Promise((resolve) => server.once("exit", resolve));
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });
  await waitForServer(server, () => logs, baseUrl);
  assert.equal((await fetch(`${baseUrl}/account.html`)).status, 200);
  assert.equal((await fetch(`${baseUrl}/js/account.js`)).status, 200);
  const health = await fetch(`${baseUrl}/api/health`, { headers: { Origin: "http://localhost:8000" } });
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("access-control-allow-origin"), "http://localhost:8000");
  assert.equal(health.headers.get("access-control-allow-credentials"), "true");
  assert.equal(typeof (await health.json()).emailDeliveryConfigured, "boolean");
  const preflight = await fetch(`${baseUrl}/api/auth/request-otp`, {
    method: "OPTIONS",
    headers: {
      Origin: "http://localhost:8000",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type,x-csrf-token",
    },
  });
  assert.equal(preflight.status, 204);
  const rejectedOrigin = await fetch(`${baseUrl}/api/auth/request-otp`, {
    method: "OPTIONS",
    headers: { Origin: "https://not-allowed.example", "Access-Control-Request-Method": "POST" },
  });
  assert.equal(rejectedOrigin.status, 403);

  async function createClient(email) {
    const client = { cookie: "", csrfToken: "", email };
    const response = await fetch(`${baseUrl}/api/session`);
    client.cookie = response.headers.get("set-cookie").split(";")[0];
    client.csrfToken = (await response.json()).csrfToken;
    return client;
  }

  async function call(client, route, { method = "GET", body, csrf = true } = {}) {
    const headers = { Cookie: client.cookie };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (method !== "GET" && csrf) headers["X-CSRF-Token"] = client.csrfToken;
    const response = await fetch(`${baseUrl}${route}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await response.json();
    const cookie = response.headers.get("set-cookie");
    if (cookie) client.cookie = cookie.split(";")[0];
    return { response, payload };
  }

  async function signIn(client) {
    const requested = await call(client, "/api/auth/request-otp", {
      method: "POST",
      body: { email: client.email },
    });
    assert.equal(requested.response.status, 200);
    const sentEmail = fs
      .readFileSync(sentEmailsPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .findLast((message) => message.to.includes(client.email));
    assert.ok(sentEmail, "Resend should receive the sign-in email");
    assert.equal(sentEmail.from, "PURE ROOTS <no-reply@example.test>");
    const code = sentEmail.text.match(/sign-in code is (\d{6})/)?.[1];
    assert.ok(code, "the email should include a six-digit code");
    assert.equal(logs.includes(code), false, "OTP codes should not appear in server logs");
    const resend = await call(client, "/api/auth/request-otp", {
      method: "POST",
      body: { email: client.email },
    });
    assert.equal(resend.response.status, 429);

    const wrongCode = String((Number(code) + 1) % 1_000_000).padStart(6, "0");
    const rejected = await call(client, "/api/auth/verify-otp", {
      method: "POST",
      body: { email: client.email, code: wrongCode },
    });
    assert.equal(rejected.response.status, 400);
    const verified = await call(client, "/api/auth/verify-otp", {
      method: "POST",
      body: { email: client.email, code },
    });
    assert.equal(verified.response.status, 200);
    assert.ok(verified.payload.user.id);
    client.csrfToken = verified.payload.csrfToken;
    return verified.payload.user;
  }

  const first = await createClient("one@example.test");
  assert.equal((await call(first, "/api/profile")).response.status, 401);
  fs.writeFileSync(failedDeliveryPath, "");
  const failedDelivery = await call(first, "/api/auth/request-otp", {
    method: "POST",
    body: { email: first.email },
  });
  assert.equal(failedDelivery.response.status, 503);
  assert.match(failedDelivery.payload.error, /Email delivery/);
  fs.rmSync(failedDeliveryPath);
  const user = await signIn(first);

  const csrfFailure = await call(first, "/api/profile", {
    method: "PUT",
    body: { fullName: "Not allowed" },
    csrf: false,
  });
  assert.equal(csrfFailure.response.status, 403);

  const profile = await call(first, "/api/profile", {
    method: "PUT",
    body: { fullName: "Riya Pathak", phone: "+91 98765 43210" },
  });
  assert.equal(profile.response.status, 200);
  assert.equal(profile.payload.user.fullName, "Riya Pathak");
  assert.equal(profile.payload.user.email, "one@example.test");

  const invalidAddress = await call(first, "/api/addresses", {
    method: "POST",
    body: {
      fullName: "Riya Pathak",
      phone: "9876543210",
      houseNumber: "12A",
      street: "Garden Road",
      city: "Pune",
      state: "Maharashtra",
      pinCode: "123",
      addressType: "Home",
    },
  });
  assert.equal(invalidAddress.response.status, 400);

  const address = await call(first, "/api/addresses", {
    method: "POST",
    body: {
      fullName: "Riya Pathak",
      phone: "9876543210",
      houseNumber: "12A",
      street: "Garden Road",
      landmark: "Near the park",
      city: "Pune",
      state: "Maharashtra",
      pinCode: "411001",
      addressType: "Home",
    },
  });
  assert.equal(address.response.status, 201);
  assert.equal(address.payload.address.isDefault, true);

  const secondAddress = await call(first, "/api/addresses", {
    method: "POST",
    body: {
      fullName: "Riya Pathak",
      phone: "9876543210",
      houseNumber: "Office 4",
      street: "Market Road",
      city: "Pune",
      state: "Maharashtra",
      pinCode: "411002",
      addressType: "Work",
    },
  });
  const defaultAddress = await call(first, `/api/addresses/${secondAddress.payload.address.id}/default`, {
    method: "POST",
    body: {},
  });
  assert.equal(defaultAddress.payload.addresses.find((item) => item.isDefault).addressType, "Work");
  const editedAddress = await call(first, `/api/addresses/${address.payload.address.id}`, {
    method: "PUT",
    body: {
      fullName: "Riya Pathak",
      phone: "9876543210",
      houseNumber: "12A",
      street: "Updated Garden Road",
      city: "Pune",
      state: "Maharashtra",
      pinCode: "411001",
      addressType: "Home",
    },
  });
  assert.equal(editedAddress.payload.address.street, "Updated Garden Road");
  assert.equal((await call(first, `/api/addresses/${address.payload.address.id}`, { method: "DELETE" })).response.status, 200);

  const addWishlist = await call(first, "/api/wishlist", {
    method: "POST",
    body: { productId: "aloe-cleanser" },
  });
  assert.deepEqual(addWishlist.payload.productIds, ["aloe-cleanser"]);
  const mergeWishlist = await call(first, "/api/wishlist/merge", {
    method: "POST",
    body: { productIds: ["botanical-glow"] },
  });
  assert.equal(mergeWishlist.payload.productIds.length, 2);
  const removeWishlist = await call(first, "/api/wishlist/aloe-cleanser", { method: "DELETE" });
  assert.deepEqual(removeWishlist.payload.productIds, ["botanical-glow"]);

  const mergedCart = await call(first, "/api/cart/merge", {
    method: "POST",
    body: { items: { "aloe-cleanser": 2 } },
  });
  assert.equal(mergedCart.payload.items["aloe-cleanser"], 2);
  await call(first, "/api/cart", {
    method: "PUT",
    body: { items: { "aloe-cleanser": 1 } },
  });
  assert.deepEqual((await call(first, "/api/cart")).payload.items, { "aloe-cleanser": 1 });

  const order = await call(first, "/api/orders", {
    method: "POST",
    body: {
      fullName: "Riya Pathak",
      phone: "9876543210",
      address: "12A Garden Road, Pune, Maharashtra 411001",
    },
  });
  assert.equal(order.response.status, 201);
  assert.equal(order.payload.order.isDemo, true);
  assert.equal(order.payload.order.paymentStatus, "Not processed (demo)");
  assert.equal(order.payload.order.total, 428);
  assert.deepEqual((await call(first, "/api/cart")).payload.items, {});
  assert.equal((await call(first, `/api/orders/${order.payload.order.id}`)).payload.order.id, order.payload.order.id);
  assert.equal((await call(first, "/api/orders")).payload.orders.length, 1);
  await call(first, "/api/cart", {
    method: "PUT",
    body: { items: { "botanical-glow": 2 } },
  });

  const second = await createClient("two@example.test");
  const secondUser = await signIn(second);
  assert.notEqual(secondUser.id, user.id);
  assert.equal((await call(second, `/api/orders/${order.payload.order.id}`)).response.status, 404);
  assert.equal((await call(second, `/api/addresses/${secondAddress.payload.address.id}`, { method: "DELETE" })).response.status, 404);

  assert.equal((await call(first, "/api/auth/logout", { method: "POST", body: {} })).response.status, 200);
  assert.equal((await call(first, "/api/profile")).response.status, 401);
  const returningCustomer = await createClient("one@example.test");
  assert.equal((await signIn(returningCustomer)).id, user.id);
  assert.deepEqual((await call(returningCustomer, "/api/cart")).payload.items, { "botanical-glow": 2 });
  assert.equal((await call(returningCustomer, "/api/auth/logout", { method: "POST", body: {} })).response.status, 200);
  assert.equal((await call(second, "/api/account", { method: "DELETE" })).response.status, 200);
  assert.equal((await call(second, "/api/profile")).response.status, 401);
});
