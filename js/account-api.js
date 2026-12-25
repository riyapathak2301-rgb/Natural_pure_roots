(() => {
  "use strict";

  function resolveApiBaseUrl() {
    const configured = window.PURE_ROOTS_API_BASE_URL?.trim();
    if (configured) {
      const url = new URL(configured, window.location.href);
      if (!["http:", "https:"].includes(url.protocol)) {
        throw new Error("PURE_ROOTS_API_BASE_URL must use HTTP or HTTPS.");
      }
      return url.origin;
    }

    const { hostname, origin, port, protocol } = window.location;
    if ((hostname === "localhost" || hostname === "127.0.0.1") && port === "8000") {
      return `${protocol}//${hostname}:3000`;
    }

    const codespacesHost = hostname.replace(/-8000(?=\.|$)/, "-3000");
    if (codespacesHost !== hostname) return `${protocol}//${codespacesHost}`;
    return origin;
  }

  const apiBaseUrl = resolveApiBaseUrl().replace(/\/+$/, "");
  const apiUrl = (route) => `${apiBaseUrl}${route.startsWith("/") ? route : `/${route}`}`;
  const state = { user: null, csrfToken: "", available: false, error: null, apiBaseUrl };
  const ready = fetch(apiUrl("/api/session"), { credentials: "include" })
    .then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Account service is unavailable.");
      state.user = data.user;
      state.csrfToken = data.csrfToken;
      state.available = true;
      return state;
    })
    .catch((error) => {
      state.error = error;
      return state;
    });

  async function request(url, options = {}) {
    await ready;
    if (!state.available) {
      throw new Error("The customer account service is unavailable. Start the PURE ROOTS server and try again.");
    }

    const method = options.method || "GET";
    const headers = new Headers(options.headers || {});
    if (options.body !== undefined) headers.set("Content-Type", "application/json");
    if (method !== "GET" && method !== "HEAD") headers.set("X-CSRF-Token", state.csrfToken);

    const response = await fetch(apiUrl(url), {
      ...options,
      method,
      headers,
      credentials: "include",
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const data = response.status === 204 ? {} : await response.json();
    if (!response.ok) {
      if (response.status === 401) state.user = null;
      throw new Error(data.error || "The request could not be completed.");
    }
    return data;
  }

  function setSession(data) {
    state.user = data.user;
    state.csrfToken = data.csrfToken;
    state.available = true;
    state.error = null;
  }

  async function clearSession() {
    state.user = null;
    state.csrfToken = "";
    const response = await fetch(apiUrl("/api/session"), { credentials: "include" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not refresh the account session.");
    state.csrfToken = data.csrfToken;
    state.available = true;
  }

  window.PureRootsAccountApi = { state, ready, request, setSession, clearSession };
})();
