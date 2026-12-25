(() => {
  "use strict";

  const api = window.PureRootsAccountApi;
  const CART_KEY = "pure-roots-cart";
  const WISHLIST_KEY = "pure-roots-wishlist";
  const loginPanel = document.querySelector("#account-login");
  const dashboard = document.querySelector("#account-dashboard");
  const loginMessage = document.querySelector("#login-message");
  const dashboardMessage = document.querySelector("#dashboard-message");
  const otpEmailForm = document.querySelector("#otp-email-form");
  const otpCodeForm = document.querySelector("#otp-code-form");
  const resendButton = document.querySelector("#resend-code");
  let loginEmail = "";
  let resendTimer;
  let resendInterval;
  let currentUser = null;
  let addresses = [];

  function showMessage(element, message, isError = false) {
    element.textContent = message;
    element.classList.toggle("is-error", isError);
  }

  function readLocal(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || "null");
      return value ?? fallback;
    } catch (error) {
      console.warn(`Could not read ${key} from local storage.`, error);
      return fallback;
    }
  }

  function writeLocal(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      console.warn(`Could not save ${key} to local storage.`, error);
      showMessage(dashboardMessage, "Your browser could not save local cart details.", true);
    }
  }

  function updateCartCount() {
    const cart = readLocal(CART_KEY, {});
    const count = Object.values(cart).reduce((sum, quantity) => sum + (Number(quantity) || 0), 0);
    document.querySelector(".cart-count").textContent = count;
    document.querySelector(".account-cart-count").textContent = count ? `(${count})` : "";
  }

  function startResendCooldown(seconds) {
    window.clearInterval(resendInterval);
    resendTimer = Math.max(0, Math.ceil(seconds));
    resendButton.disabled = resendTimer > 0;
    const update = () => {
      resendButton.textContent = resendTimer > 0 ? `Resend code in ${resendTimer}s` : "Resend code";
      resendButton.disabled = resendTimer > 0;
      if (resendTimer <= 0) window.clearInterval(resendInterval);
      resendTimer -= 1;
    };
    update();
    if (resendTimer > 0) resendInterval = window.setInterval(update, 1000);
  }

  function showLogin() {
    loginPanel.hidden = false;
    dashboard.hidden = true;
    document.title = "Sign In — PURE ROOTS";
  }

  function showDashboard() {
    loginPanel.hidden = true;
    dashboard.hidden = false;
    document.title = "My Account — PURE ROOTS";
  }

  function setIdentity(user) {
    currentUser = user;
    const name = user.fullName || "Your account";
    document.querySelector("#account-welcome").textContent = user.fullName
      ? `Welcome, ${user.fullName.split(/\s+/)[0]}.`
      : "Welcome to your account.";
    document.querySelector("#account-email-heading").textContent = user.email;
    document.querySelector("#account-sidebar-name").textContent = name;
    document.querySelector("#account-sidebar-email").textContent = user.email;
    document.querySelector("#account-avatar").textContent = user.fullName
      ? user.fullName.trim().charAt(0).toUpperCase()
      : user.email.charAt(0).toUpperCase();
    document.querySelector("#profile-full-name").value = user.fullName || "";
    document.querySelector("#profile-email").value = user.email;
    document.querySelector("#profile-phone").value = user.phone || "";
    document.querySelector("#settings-email").textContent = user.email;
    document.querySelector("#settings-phone").textContent = user.phone || "Not added yet";
  }

  function createEmptyState(title, message, href, linkLabel) {
    const empty = document.createElement("div");
    empty.className = "account-empty-state";
    const icon = document.createElement("span");
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "◌";
    const heading = document.createElement("h3");
    heading.textContent = title;
    const description = document.createElement("p");
    description.textContent = message;
    empty.append(icon, heading, description);
    if (href && linkLabel) {
      const link = document.createElement("a");
      link.className = "text-link dark-link";
      link.href = href;
      link.textContent = linkLabel;
      empty.append(link);
    }
    return empty;
  }

  function renderOrders(orders) {
    const list = document.querySelector("#orders-list");
    list.replaceChildren();
    if (!orders.length) {
      list.append(
        createEmptyState(
          "No orders just yet.",
          "Your account will show order history when you place a demonstration order or a real order through a configured store.",
          "index.html#bestsellers",
          "Explore the collection →",
        ),
      );
      return;
    }

    orders.forEach((order) => {
      const card = document.createElement("article");
      card.className = "order-card";
      const heading = document.createElement("div");
      heading.className = "order-card-heading";
      const headingText = document.createElement("div");
      const id = document.createElement("h3");
      id.textContent = order.id;
      const date = document.createElement("p");
      date.textContent = new Date(order.date).toLocaleDateString("en-IN", {
        year: "numeric",
        month: "long",
        day: "numeric",
      });
      headingText.append(id, date);
      const status = document.createElement("span");
      status.className = `order-status status-${order.status.toLowerCase().replaceAll(" ", "-")}`;
      status.textContent = order.status;
      heading.append(headingText, status);
      if (order.isDemo) {
        const demo = document.createElement("p");
        demo.className = "demo-order-label";
        demo.textContent = "DEMO · No payment taken; this order will not be fulfilled.";
        card.append(heading, demo);
      } else {
        card.append(heading);
      }

      const productsRow = document.createElement("div");
      productsRow.className = "order-product-row";
      order.items.forEach((item) => {
        const product = document.createElement("div");
        product.className = "order-product";
        const image = document.createElement("img");
        image.src = item.image;
        image.alt = "";
        const text = document.createElement("span");
        text.textContent = `${item.productName} × ${item.quantity}`;
        product.append(image, text);
        productsRow.append(product);
      });
      const footer = document.createElement("div");
      footer.className = "order-card-footer";
      const total = document.createElement("strong");
      total.textContent = `Total · ₹${order.total.toLocaleString("en-IN")}`;
      const payment = document.createElement("span");
      payment.textContent = `Payment · ${order.paymentStatus}`;
      const details = document.createElement("button");
      details.type = "button";
      details.className = "text-button";
      details.dataset.orderId = order.id;
      details.textContent = "View details →";
      footer.append(total, payment, details);
      card.append(productsRow, footer);
      list.append(card);
    });
  }

  function renderAddresses() {
    const list = document.querySelector("#addresses-list");
    list.replaceChildren();
    if (!addresses.length) {
      list.append(
        createEmptyState(
          "No saved addresses.",
          "Add a delivery address to make your next visit a little simpler.",
        ),
      );
      return;
    }

    addresses.forEach((address) => {
      const card = document.createElement("article");
      card.className = "address-card";
      const heading = document.createElement("div");
      heading.className = "address-card-heading";
      const type = document.createElement("h3");
      type.textContent = address.addressType;
      heading.append(type);
      if (address.isDefault) {
        const badge = document.createElement("span");
        badge.className = "default-address-badge";
        badge.textContent = "DEFAULT";
        heading.append(badge);
      }
      const name = document.createElement("p");
      name.className = "address-name";
      name.textContent = address.fullName;
      const contact = document.createElement("p");
      contact.textContent = address.phone;
      const addressText = document.createElement("p");
      addressText.textContent = [
        address.houseNumber,
        address.street,
        address.landmark,
        address.city,
        address.state,
        address.pinCode,
      ]
        .filter(Boolean)
        .join(", ");
      const actions = document.createElement("div");
      actions.className = "address-actions";
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "text-button";
      edit.dataset.addressAction = "edit";
      edit.dataset.addressId = address.id;
      edit.textContent = "Edit";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "text-button";
      remove.dataset.addressAction = "delete";
      remove.dataset.addressId = address.id;
      remove.textContent = "Delete";
      actions.append(edit, remove);
      if (!address.isDefault) {
        const makeDefault = document.createElement("button");
        makeDefault.type = "button";
        makeDefault.className = "text-button";
        makeDefault.dataset.addressAction = "default";
        makeDefault.dataset.addressId = address.id;
        makeDefault.textContent = "Set as default";
        actions.append(makeDefault);
      }
      card.append(heading, name, contact, addressText, actions);
      list.append(card);
    });
  }

  function renderWishlist(productIds) {
    const grid = document.querySelector("#account-wishlist");
    grid.replaceChildren();
    const products = window.PURE_ROOTS_PRODUCTS || [];
    const savedProducts = productIds.map((id) => products.find((product) => product.id === id)).filter(Boolean);
    if (!savedProducts.length) {
      grid.append(
        createEmptyState(
          "Nothing saved just yet.",
          "Tap the heart on a product you love and it will be waiting here.",
          "index.html#bestsellers",
          "Browse skincare →",
        ),
      );
      return;
    }

    savedProducts.forEach((product) => {
      const card = document.createElement("article");
      card.className = "account-wishlist-card";
      const image = document.createElement("img");
      image.src = product.image;
      image.alt = `${product.name} product`;
      image.loading = "lazy";
      const name = document.createElement("h3");
      name.textContent = product.name;
      const price = document.createElement("p");
      price.textContent = `₹${product.price.toLocaleString("en-IN")} · ${product.size}`;
      const actions = document.createElement("div");
      actions.className = "wishlist-card-actions";
      const add = document.createElement("button");
      add.type = "button";
      add.className = "button button-dark";
      add.dataset.wishlistAction = "add";
      add.dataset.productId = product.id;
      add.textContent = "Move to Cart";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "text-button";
      remove.dataset.wishlistAction = "remove";
      remove.dataset.productId = product.id;
      remove.textContent = "Remove";
      actions.append(add, remove);
      card.append(image, name, price, actions);
      grid.append(card);
    });
  }

  function switchView(name) {
    document.querySelectorAll("[data-account-panel]").forEach((panel) => {
      panel.hidden = panel.dataset.accountPanel !== name;
    });
    document.querySelectorAll("[data-account-view]").forEach((button) => {
      if (button.dataset.accountView === name) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    showMessage(dashboardMessage, "");
  }

  async function loadDashboard() {
    if (!currentUser) return;
    showDashboard();
    setIdentity(currentUser);
    updateCartCount();
    try {
      const [profile, addressData, wishlistData, orderData] = await Promise.all([
        api.request("/api/profile"),
        api.request("/api/addresses"),
        api.request("/api/wishlist"),
        api.request("/api/orders"),
      ]);
      currentUser = profile.user;
      setIdentity(currentUser);
      addresses = addressData.addresses;
      renderAddresses();
      renderWishlist(wishlistData.productIds);
      renderOrders(orderData.orders);
      switchView("overview");
    } catch (error) {
      showMessage(dashboardMessage, error.message, true);
    }
  }

  async function mergeLocalData() {
    const localCart = readLocal(CART_KEY, {});
    const localWishlist = readLocal(WISHLIST_KEY, []);
    const [cart, wishlist] = await Promise.all([
      api.request("/api/cart/merge", { method: "POST", body: { items: localCart } }),
      api.request("/api/wishlist/merge", { method: "POST", body: { productIds: localWishlist } }),
    ]);
    writeLocal(CART_KEY, cart.items);
    writeLocal(WISHLIST_KEY, wishlist.productIds);
    updateCartCount();
  }

  async function requestOtp() {
    const email = document.querySelector("#login-email").value.trim().toLowerCase();
    showMessage(loginMessage, "");
    try {
      const result = await api.request("/api/auth/request-otp", {
        method: "POST",
        body: { email },
      });
      loginEmail = email;
      document.querySelector("#otp-sent-note").textContent = `Enter the code sent to ${email}. It expires in five minutes.`;
      otpEmailForm.hidden = true;
      otpCodeForm.hidden = false;
      document.querySelector("#login-code").focus();
      startResendCooldown(result.resendAfterSeconds || 60);
      showMessage(loginMessage, result.message);
    } catch (error) {
      showMessage(loginMessage, error.message, true);
    }
  }

  otpEmailForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (otpEmailForm.reportValidity()) requestOtp();
  });

  otpCodeForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!otpCodeForm.reportValidity()) return;
    try {
      const result = await api.request("/api/auth/verify-otp", {
        method: "POST",
        body: { email: loginEmail, code: document.querySelector("#login-code").value.trim() },
      });
      api.setSession(result);
      currentUser = result.user;
      let syncError = "";
      try {
        await mergeLocalData();
      } catch (error) {
        syncError = `Signed in successfully, but cart and wishlist sync failed: ${error.message}`;
      }
      await loadDashboard();
      if (syncError) showMessage(dashboardMessage, syncError, true);
    } catch (error) {
      showMessage(loginMessage, error.message, true);
    }
  });

  resendButton.addEventListener("click", requestOtp);
  document.querySelector("#change-email").addEventListener("click", () => {
    window.clearInterval(resendInterval);
    otpCodeForm.hidden = true;
    otpEmailForm.hidden = false;
    showMessage(loginMessage, "");
    document.querySelector("#login-email").focus();
  });

  document.querySelectorAll("[data-account-view]").forEach((button) => {
    button.addEventListener("click", () => switchView(button.dataset.accountView));
  });
  document.querySelectorAll("[data-open-view]").forEach((button) => {
    button.addEventListener("click", () => switchView(button.dataset.openView));
  });

  document.querySelector("#profile-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.reportValidity()) return;
    try {
      const result = await api.request("/api/profile", {
        method: "PUT",
        body: {
          fullName: form.elements.fullName.value.trim(),
          phone: form.elements.phone.value.trim(),
        },
      });
      currentUser = result.user;
      setIdentity(currentUser);
      form.elements.fullName.disabled = true;
      form.elements.phone.disabled = true;
      form.querySelector('button[type="submit"]').disabled = true;
      document.querySelector("#edit-profile-button").textContent = "Edit Profile";
      showMessage(dashboardMessage, "Your profile has been updated.");
    } catch (error) {
      showMessage(dashboardMessage, error.message, true);
    }
  });
  document.querySelector("#edit-profile-button").addEventListener("click", () => {
    const form = document.querySelector("#profile-form");
    form.elements.fullName.disabled = false;
    form.elements.phone.disabled = false;
    form.querySelector('button[type="submit"]').disabled = false;
    document.querySelector("#edit-profile-button").textContent = "Editing Profile";
    form.elements.fullName.focus();
  });

  const addressForm = document.querySelector("#address-form");
  function resetAddressForm() {
    addressForm.reset();
    addressForm.elements.addressId.value = "";
    document.querySelector("#address-form-title").textContent = "Add a new address";
    addressForm.hidden = true;
  }
  document.querySelector("#add-address-button").addEventListener("click", () => {
    addressForm.reset();
    addressForm.elements.addressId.value = "";
    document.querySelector("#address-form-title").textContent = "Add a new address";
    addressForm.hidden = false;
    addressForm.elements.fullName.focus();
  });
  document.querySelector("#cancel-address-button").addEventListener("click", resetAddressForm);
  addressForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!addressForm.reportValidity()) return;
    const form = addressForm;
    const body = {
      fullName: form.elements.fullName.value.trim(),
      phone: form.elements.phone.value.trim(),
      houseNumber: form.elements.houseNumber.value.trim(),
      street: form.elements.street.value.trim(),
      landmark: form.elements.landmark.value.trim(),
      city: form.elements.city.value.trim(),
      state: form.elements.state.value.trim(),
      pinCode: form.elements.pinCode.value.trim(),
      addressType: form.elements.addressType.value,
      isDefault: form.elements.isDefault.checked,
    };
    const id = form.elements.addressId.value;
    try {
      const result = await api.request(id ? `/api/addresses/${encodeURIComponent(id)}` : "/api/addresses", {
        method: id ? "PUT" : "POST",
        body,
      });
      addresses = id
        ? addresses.map((address) => {
            if (address.id === id) return result.address;
            return result.address.isDefault ? { ...address, isDefault: false } : address;
          })
        : [
            result.address,
            ...addresses.map((address) => ({
              ...address,
              isDefault: result.address.isDefault ? false : address.isDefault,
            })),
          ];
      resetAddressForm();
      renderAddresses();
      showMessage(dashboardMessage, id ? "Your address has been updated." : "Your address has been saved.");
    } catch (error) {
      showMessage(dashboardMessage, error.message, true);
    }
  });

  document.querySelector("#addresses-list").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-address-action]");
    if (!button) return;
    const address = addresses.find((item) => item.id === button.dataset.addressId);
    if (!address) return;
    try {
      if (button.dataset.addressAction === "edit") {
        addressForm.hidden = false;
        document.querySelector("#address-form-title").textContent = "Edit address";
        addressForm.elements.addressId.value = address.id;
        for (const field of ["fullName", "phone", "houseNumber", "street", "landmark", "city", "state", "pinCode", "addressType"]) {
          addressForm.elements[field].value = address[field];
        }
        addressForm.elements.isDefault.checked = address.isDefault;
        addressForm.elements.fullName.focus();
        return;
      }
      if (button.dataset.addressAction === "delete") {
        const result = await api.request(`/api/addresses/${encodeURIComponent(address.id)}`, { method: "DELETE" });
        addresses = result.addresses;
        showMessage(dashboardMessage, "The address has been removed.");
      } else {
        const result = await api.request(`/api/addresses/${encodeURIComponent(address.id)}/default`, {
          method: "POST",
          body: {},
        });
        addresses = result.addresses;
        showMessage(dashboardMessage, "Your default address has been updated.");
      }
      renderAddresses();
    } catch (error) {
      showMessage(dashboardMessage, error.message, true);
    }
  });

  document.querySelector("#account-wishlist").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-wishlist-action]");
    if (!button) return;
    const productId = button.dataset.productId;
    const product = (window.PURE_ROOTS_PRODUCTS || []).find((item) => item.id === productId);
    if (!product) return;
    try {
      let productIds;
      if (button.dataset.wishlistAction === "remove") {
        productIds = (await api.request(`/api/wishlist/${encodeURIComponent(productId)}`, { method: "DELETE" })).productIds;
      } else {
        const cart = readLocal(CART_KEY, {});
        cart[productId] = (cart[productId] || 0) + 1;
        const cartResult = await api.request("/api/cart/merge", { method: "POST", body: { items: cart } });
        writeLocal(CART_KEY, cartResult.items);
        productIds = (await api.request(`/api/wishlist/${encodeURIComponent(productId)}`, { method: "DELETE" })).productIds;
        showMessage(dashboardMessage, `${product.name} moved to your cart.`);
      }
      writeLocal(WISHLIST_KEY, productIds);
      renderWishlist(productIds);
      updateCartCount();
    } catch (error) {
      showMessage(dashboardMessage, error.message, true);
    }
  });

  document.querySelector("#orders-list").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-order-id]");
    if (!button) return;
    try {
      const { order } = await api.request(`/api/orders/${encodeURIComponent(button.dataset.orderId)}`);
      const dialog = document.querySelector("#order-detail-dialog");
      const content = document.querySelector("#order-detail-content");
      content.replaceChildren();
      const status = document.createElement("p");
      status.className = "order-detail-status";
      status.textContent = `${order.status} · ${order.paymentStatus}`;
      const date = document.createElement("p");
      date.textContent = new Date(order.date).toLocaleString("en-IN");
      const delivery = document.createElement("p");
      delivery.textContent = `Delivery for ${order.delivery.fullName} · ${order.delivery.phone} · ${order.delivery.address}`;
      content.append(status, date, delivery);
      if (order.isDemo) {
        const demo = document.createElement("p");
        demo.className = "demo-order-label";
        demo.textContent = "Demonstration record only. No payment was taken and no items will be shipped.";
        content.append(demo);
      }
      order.items.forEach((item) => {
        const row = document.createElement("div");
        row.className = "order-detail-product";
        const image = document.createElement("img");
        image.src = item.image;
        image.alt = "";
        const name = document.createElement("span");
        name.textContent = `${item.productName} × ${item.quantity}`;
        const amount = document.createElement("strong");
        amount.textContent = `₹${(item.unitPrice * item.quantity).toLocaleString("en-IN")}`;
        row.append(image, name, amount);
        content.append(row);
      });
      const total = document.createElement("p");
      total.className = "order-detail-total";
      total.textContent = `Order total · ₹${order.total.toLocaleString("en-IN")}`;
      content.append(total);
      dialog.showModal();
    } catch (error) {
      showMessage(dashboardMessage, error.message, true);
    }
  });

  document.querySelector("#close-order-dialog").addEventListener("click", () => {
    document.querySelector("#order-detail-dialog").close();
  });

  document.querySelector("#logout-button").addEventListener("click", async () => {
    try {
      await api.request("/api/auth/logout", { method: "POST", body: {} });
      await api.clearSession();
      currentUser = null;
      showLogin();
      showMessage(loginMessage, "You have been signed out. Your cart remains saved on this device.");
    } catch (error) {
      showMessage(dashboardMessage, error.message, true);
    }
  });

  document.querySelector("#delete-account-button").addEventListener("click", async () => {
    if (!window.confirm("Permanently delete your account, saved addresses, wishlist, and account order history? This cannot be undone.")) {
      return;
    }
    try {
      await api.request("/api/account", { method: "DELETE" });
      await api.clearSession();
      currentUser = null;
      showLogin();
      showMessage(loginMessage, "Your account has been deleted. Your local cart remains on this device.");
    } catch (error) {
      showMessage(dashboardMessage, error.message, true);
    }
  });

  updateCartCount();
  api.ready.then(async (state) => {
    if (!state.available) {
      showLogin();
      const note = document.querySelector("#account-service-note");
      note.hidden = false;
      note.textContent = `Could not connect to the account API at ${state.apiBaseUrl}. Check that the backend is listening on port 3000, that the port is forwarded in Codespaces, and that this frontend origin is allowed.`;
      showMessage(loginMessage, "The customer account service could not be reached. Check the backend port and frontend API settings.", true);
      return;
    }
    if (!state.user) {
      showLogin();
      return;
    }
    try {
      currentUser = state.user;
      await mergeLocalData();
      await loadDashboard();
    } catch (error) {
      showDashboard();
      showMessage(dashboardMessage, error.message, true);
    }
  });
})();
