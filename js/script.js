(() => {
  "use strict";

  const CART_KEY = "pure-roots-cart";
  const WISHLIST_KEY = "pure-roots-wishlist";
  const FREE_SHIPPING_THRESHOLD = 999;
  const SHIPPING_CHARGE = 79;
  const accountApi = window.PureRootsAccountApi;
  const catalog = window.PURE_ROOTS_PRODUCTS || [];
  const products = new Map(catalog.map((product) => [product.id, product]));
  const productGrid = document.querySelector("#product-grid");
  const cartCount = document.querySelector(".cart-count");
  const wishlistCount = document.querySelector(".wishlist-count");
  const toast = document.querySelector(".toast");
  let toastTimer;
  let accountDataSynced = false;
  let cartRevision = 0;
  let wishlistRevision = 0;

  function readStorage(key, fallback) {
    try {
      const saved = localStorage.getItem(key);
      return saved ? JSON.parse(saved) : fallback;
    } catch (error) {
      console.warn(`Could not read ${key} from local storage.`, error);
      return fallback;
    }
  }

  function writeStorage(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      console.warn(`Could not save ${key} to local storage.`, error);
      showToast("Your browser could not save this change.");
    }
  }

  function loadCart() {
    const saved = readStorage(CART_KEY, {});
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
    return Object.fromEntries(
      Object.entries(saved).filter(
        ([id, quantity]) => products.has(id) && Number.isSafeInteger(quantity) && quantity > 0,
      ),
    );
  }

  function loadWishlist() {
    const saved = readStorage(WISHLIST_KEY, []);
    return Array.isArray(saved) ? [...new Set(saved.filter((id) => products.has(id)))] : [];
  }

  let cart = loadCart();
  let wishlist = loadWishlist();

  function formatPrice(price) {
    return `₹${price.toLocaleString("en-IN")}`;
  }

  function showToast(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("is-visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove("is-visible"), 2600);
  }

  function cartQuantity() {
    return Object.values(cart).reduce((sum, quantity) => sum + quantity, 0);
  }

  function cartSubtotal() {
    return Object.entries(cart).reduce(
      (sum, [id, quantity]) => sum + products.get(id).price * quantity,
      0,
    );
  }

  function updateHeaderCounts() {
    if (cartCount) cartCount.textContent = cartQuantity();
    if (wishlistCount) wishlistCount.textContent = wishlist.length;
  }

  function setAccountSyncBusy(isBusy) {
    document
      .querySelectorAll(".add-to-cart, .product-wishlist, .quantity-control button, .remove-item")
      .forEach((button) => {
        button.disabled = isBusy;
      });
  }

  function createProductCard(product) {
    const card = document.createElement("article");
    card.className = "product-card";
    card.dataset.productId = product.id;
    card.dataset.name = product.name;
    card.dataset.description = product.description;
    card.dataset.category = `${product.category} ${product.keywords}`;

    const imageWrap = document.createElement("div");
    imageWrap.className = "product-image-wrap";
    const image = document.createElement("img");
    image.src = product.image;
    image.alt = `${product.name} product`;
    image.loading = "lazy";
    imageWrap.append(image);

    if (product.label) {
      const label = document.createElement("span");
      label.className = "product-label";
      label.textContent = product.label;
      imageWrap.append(label);
    }

    const wishlistButton = document.createElement("button");
    wishlistButton.className = "product-wishlist";
    wishlistButton.type = "button";
    wishlistButton.dataset.action = "wishlist";
    wishlistButton.setAttribute("aria-pressed", "false");
    wishlistButton.setAttribute("aria-label", `Add ${product.name} to wishlist`);
    wishlistButton.textContent = "♡";
    imageWrap.append(wishlistButton);

    const info = document.createElement("div");
    info.className = "product-info";
    const titleRow = document.createElement("div");
    titleRow.className = "product-title-row";
    const title = document.createElement("h3");
    title.textContent = product.name;
    const price = document.createElement("span");
    price.className = "product-price";
    price.textContent = formatPrice(product.price);
    titleRow.append(title, price);

    const description = document.createElement("p");
    description.textContent = product.description;
    const size = document.createElement("small");
    size.className = "product-size";
    size.textContent = `${product.category} · ${product.size}`;
    const addButton = document.createElement("button");
    addButton.className = "add-to-cart";
    addButton.type = "button";
    addButton.dataset.action = "add";
    addButton.append(document.createTextNode("Add to Cart "));
    const plus = document.createElement("span");
    plus.setAttribute("aria-hidden", "true");
    plus.textContent = "+";
    addButton.append(plus);
    info.append(titleRow, description, size, addButton);
    card.append(imageWrap, info);
    return card;
  }

  function renderProducts() {
    if (!productGrid) return;
    productGrid.replaceChildren(...catalog.map(createProductCard));
  }

  function syncWishlistButtons() {
    document.querySelectorAll(".product-card").forEach((card) => {
      const button = card.querySelector(".product-wishlist");
      if (!button) return;
      const isSaved = wishlist.includes(card.dataset.productId);
      button.setAttribute("aria-pressed", String(isSaved));
      button.setAttribute(
        "aria-label",
        `${isSaved ? "Remove" : "Add"} ${card.dataset.name} ${isSaved ? "from" : "to"} wishlist`,
      );
      button.textContent = isSaved ? "♥" : "♡";
    });
  }

  const drawer = document.querySelector(".side-drawer");
  const backdrop = document.querySelector(".drawer-backdrop");
  const drawerTitle = document.querySelector("#drawer-title");
  const drawerContent = document.querySelector(".drawer-content");
  const drawerFooter = document.querySelector(".drawer-footer");
  const drawerSubtotalValue = document.querySelector(".cart-subtotal strong");
  const drawerItemCount = document.querySelector(".drawer-item-count");
  let activeDrawer = "cart";
  let lastFocusedElement;

  function renderDrawer() {
    if (!drawerContent || !drawerFooter) return;
    const isCart = activeDrawer === "cart";
    const ids = isCart ? Object.keys(cart) : wishlist;
    drawerTitle.firstChild.textContent = isCart ? "Your Bag " : "Your Wishlist ";
    drawerItemCount.textContent = isCart ? `(${cartQuantity()})` : `(${wishlist.length})`;
    drawerContent.replaceChildren();
    drawerFooter.hidden = !isCart;

    if (ids.length === 0) {
      if (isCart) drawerSubtotalValue.textContent = formatPrice(0);
      const empty = document.createElement("div");
      empty.className = "drawer-empty";
      const symbol = document.createElement("span");
      symbol.setAttribute("aria-hidden", "true");
      symbol.textContent = isCart ? "◌" : "♡";
      const title = document.createElement("p");
      title.textContent = isCart ? "Your bag is taking a breather." : "Nothing saved just yet.";
      const note = document.createElement("small");
      note.textContent = isCart
        ? "A little botanical care might be just the thing."
        : "Tap a heart on anything that catches your eye.";
      empty.append(symbol, title, note);
      drawerContent.append(empty);
      return;
    }

    let subtotal = 0;
    ids.forEach((id) => {
      const product = products.get(id);
      if (!product) return;
      const quantity = isCart ? cart[id] : 1;
      const lineSubtotal = product.price * quantity;
      subtotal += lineSubtotal;

      const row = document.createElement("article");
      row.className = "drawer-row";
      const image = document.createElement("img");
      image.src = product.image;
      image.alt = "";
      const details = document.createElement("div");
      const name = document.createElement("h3");
      name.textContent = product.name;
      const price = document.createElement("p");
      price.className = "row-price";
      price.textContent = formatPrice(product.price);
      details.append(name, price);

      if (isCart) {
        const quantityControl = document.createElement("div");
        quantityControl.className = "quantity-control";
        const decrease = createActionButton("decrease", id, `Decrease ${product.name} quantity`, "−");
        const currentQuantity = document.createElement("span");
        currentQuantity.textContent = quantity;
        const increase = createActionButton("increase", id, `Increase ${product.name} quantity`, "+");
        quantityControl.append(decrease, currentQuantity, increase);
        const lineTotal = document.createElement("p");
        lineTotal.className = "row-subtotal";
        lineTotal.textContent = `Subtotal: ${formatPrice(lineSubtotal)}`;
        details.append(quantityControl, lineTotal);
      }

      const remove = createActionButton(
        "remove",
        id,
        `Remove ${product.name} ${isCart ? "from bag" : "from wishlist"}`,
        "×",
      );
      remove.className = "remove-item";
      row.append(image, details, remove);
      drawerContent.append(row);
    });

    if (isCart) drawerSubtotalValue.textContent = formatPrice(subtotal);
  }

  function createActionButton(action, productId, label, text) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.action = action;
    button.dataset.productId = productId;
    button.setAttribute("aria-label", label);
    button.textContent = text;
    return button;
  }

  function openDrawer(type) {
    if (!drawer || !backdrop) return;
    activeDrawer = type;
    renderDrawer();
    lastFocusedElement = document.activeElement;
    backdrop.hidden = false;
    requestAnimationFrame(() => backdrop.classList.add("is-visible"));
    drawer.classList.add("is-open");
    drawer.setAttribute("aria-hidden", "false");
    document.body.classList.add("drawer-open");
    drawer.focus();
  }

  function closeDrawer() {
    if (!drawer || !backdrop) return;
    drawer.classList.remove("is-open");
    backdrop.classList.remove("is-visible");
    drawer.setAttribute("aria-hidden", "true");
    document.body.classList.remove("drawer-open");
    window.setTimeout(() => {
      if (!drawer.classList.contains("is-open")) backdrop.hidden = true;
    }, 250);
    if (lastFocusedElement instanceof HTMLElement) lastFocusedElement.focus();
  }

  function persistCart() {
    cartRevision += 1;
    writeStorage(CART_KEY, cart);
    updateHeaderCounts();
    renderDrawer();
    renderCartPage();
    renderCheckoutSummary();
    if (accountApi?.state.user && accountDataSynced) {
      accountApi.request("/api/cart", { method: "PUT", body: { items: cart } }).catch((error) => {
        showToast(`Cart saved on this device. Account sync failed: ${error.message}`);
      });
    }
  }

  function persistWishlist() {
    wishlistRevision += 1;
    writeStorage(WISHLIST_KEY, wishlist);
    updateHeaderCounts();
    syncWishlistButtons();
    if (drawer?.classList.contains("is-open") && activeDrawer === "wishlist") renderDrawer();
    if (accountApi?.state.user && accountDataSynced) {
      accountApi.request("/api/wishlist", { method: "PUT", body: { productIds: wishlist } }).catch((error) => {
        showToast(`Wishlist saved on this device. Account sync failed: ${error.message}`);
      });
    }
  }

  function updateQuantity(productId, change) {
    if (!products.has(productId)) return;
    const nextQuantity = (cart[productId] || 0) + change;
    if (nextQuantity <= 0) delete cart[productId];
    else cart[productId] = nextQuantity;
    persistCart();
  }

  function removeCartItem(productId) {
    delete cart[productId];
    persistCart();
  }

  function renderCartPage() {
    const itemsContainer = document.querySelector(".cart-page-items");
    if (!itemsContainer) return;
    const emptyMessage = document.querySelector(".cart-empty");
    const subtotalElement = document.querySelector(".cart-page-subtotal");
    const shippingElement = document.querySelector(".cart-page-shipping");
    const totalElement = document.querySelector(".cart-page-total");
    const checkoutLink = document.querySelector(".cart-checkout");
    itemsContainer.replaceChildren();
    const ids = Object.keys(cart);

    if (emptyMessage) emptyMessage.hidden = ids.length > 0;
    if (checkoutLink) {
      checkoutLink.setAttribute("aria-disabled", String(ids.length === 0));
      checkoutLink.tabIndex = ids.length === 0 ? -1 : 0;
    }
    if (!ids.length) {
      if (subtotalElement) subtotalElement.textContent = formatPrice(0);
      if (shippingElement) shippingElement.textContent = formatPrice(0);
      if (totalElement) totalElement.textContent = formatPrice(0);
      return;
    }

    ids.forEach((id) => {
      const product = products.get(id);
      if (!product) return;
      const quantity = cart[id];
      const line = document.createElement("article");
      line.className = "cart-page-row";
      const image = document.createElement("img");
      image.src = product.image;
      image.alt = `${product.name} product`;
      const details = document.createElement("div");
      details.className = "cart-page-details";
      const category = document.createElement("p");
      category.className = "eyebrow";
      category.textContent = product.category;
      const title = document.createElement("h2");
      title.textContent = product.name;
      const size = document.createElement("p");
      size.className = "cart-page-size";
      size.textContent = product.size;
      const price = document.createElement("p");
      price.className = "row-price";
      price.textContent = `${formatPrice(product.price)} each`;
      const controls = document.createElement("div");
      controls.className = "quantity-control";
      controls.append(
        createActionButton("decrease", id, `Decrease ${product.name} quantity`, "−"),
      );
      const quantityText = document.createElement("span");
      quantityText.textContent = quantity;
      controls.append(quantityText);
      controls.append(
        createActionButton("increase", id, `Increase ${product.name} quantity`, "+"),
      );
      details.append(category, title, size, price, controls);
      const lineInfo = document.createElement("div");
      lineInfo.className = "cart-page-line-total";
      const lineSubtotal = document.createElement("strong");
      lineSubtotal.textContent = formatPrice(product.price * quantity);
      const remove = createActionButton(
        "remove",
        id,
        `Remove ${product.name} from cart`,
        "Remove",
      );
      remove.className = "remove-item";
      lineInfo.append(lineSubtotal, remove);
      line.append(image, details, lineInfo);
      itemsContainer.append(line);
    });

    const subtotal = cartSubtotal();
    const shipping = subtotal === 0 || subtotal > FREE_SHIPPING_THRESHOLD ? 0 : SHIPPING_CHARGE;
    if (subtotalElement) subtotalElement.textContent = formatPrice(subtotal);
    if (shippingElement) {
      shippingElement.textContent = shipping === 0 && subtotal > 0 ? "Free" : formatPrice(shipping);
    }
    if (totalElement) totalElement.textContent = formatPrice(subtotal + shipping);
  }

  function renderCheckoutSummary() {
    const summary = document.querySelector(".checkout-summary-items");
    if (!summary) return;
    summary.replaceChildren();
    Object.entries(cart).forEach(([id, quantity]) => {
      const product = products.get(id);
      if (!product) return;
      const row = document.createElement("div");
      row.className = "checkout-summary-row";
      const name = document.createElement("span");
      name.textContent = `${product.name} × ${quantity}`;
      const amount = document.createElement("strong");
      amount.textContent = formatPrice(product.price * quantity);
      row.append(name, amount);
      summary.append(row);
    });

    const subtotal = cartSubtotal();
    const shipping = subtotal === 0 || subtotal > FREE_SHIPPING_THRESHOLD ? 0 : SHIPPING_CHARGE;
    const subtotalElement = document.querySelector(".checkout-subtotal");
    const shippingElement = document.querySelector(".checkout-shipping");
    const totalElement = document.querySelector(".checkout-total");
    if (subtotalElement) subtotalElement.textContent = formatPrice(subtotal);
    if (shippingElement) {
      shippingElement.textContent = shipping === 0 && subtotal > 0 ? "Free" : formatPrice(shipping);
    }
    if (totalElement) totalElement.textContent = formatPrice(subtotal + shipping);
    const emptyMessage = document.querySelector(".checkout-empty");
    if (emptyMessage) emptyMessage.hidden = Object.keys(cart).length > 0;
    const placeOrderButton = document.querySelector(".place-order");
    if (placeOrderButton) placeOrderButton.disabled = Object.keys(cart).length === 0;
  }

  productGrid?.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    const card = button.closest(".product-card");
    const id = card?.dataset.productId;
    if (!products.has(id)) return;
    if (button.dataset.action === "add") {
      cart[id] = (cart[id] || 0) + 1;
      persistCart();
      showToast(`${products.get(id).name} added to your bag.`);
    }
    if (button.dataset.action === "wishlist") {
      wishlist = wishlist.includes(id) ? wishlist.filter((item) => item !== id) : [...wishlist, id];
      persistWishlist();
      showToast(wishlist.includes(id) ? "Saved to your wishlist." : "Removed from your wishlist.");
    }
  });

  drawerContent?.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    const { action, productId } = button.dataset;
    if (action === "increase") updateQuantity(productId, 1);
    if (action === "decrease") updateQuantity(productId, -1);
    if (action === "remove") {
      if (activeDrawer === "cart") removeCartItem(productId);
      else {
        wishlist = wishlist.filter((id) => id !== productId);
        persistWishlist();
      }
    }
  });

  document.querySelector(".cart-open")?.addEventListener("click", () => openDrawer("cart"));
  document.querySelector(".wishlist-open")?.addEventListener("click", () => openDrawer("wishlist"));
  document.querySelector(".drawer-close")?.addEventListener("click", closeDrawer);
  backdrop?.addEventListener("click", closeDrawer);

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      closeDrawer();
      searchPanel?.classList.remove("is-open");
      searchToggle?.setAttribute("aria-expanded", "false");
      primaryNavigation?.classList.remove("is-open");
      menuToggle?.setAttribute("aria-expanded", "false");
    }
    if (event.key === "Tab" && drawer?.classList.contains("is-open")) {
      const focusable = [...drawer.querySelectorAll("button:not([disabled]), a[href], input:not([disabled])")];
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  });

  const searchToggle = document.querySelector(".search-toggle");
  const searchPanel = document.querySelector(".search-panel");
  const searchInput = document.querySelector("#product-search");
  const noResults = document.querySelector(".no-results");

  function filterProducts(query) {
    const normalized = query.trim().toLowerCase();
    let visible = 0;
    document.querySelectorAll(".product-card").forEach((card) => {
      const content = `${card.dataset.name} ${card.dataset.description} ${card.dataset.category}`.toLowerCase();
      const matches = !normalized || content.includes(normalized);
      card.hidden = !matches;
      if (matches) visible += 1;
    });
    if (noResults) noResults.hidden = visible !== 0;
  }

  searchToggle?.addEventListener("click", () => {
    const opening = !searchPanel.classList.contains("is-open");
    searchPanel.classList.toggle("is-open", opening);
    searchToggle.setAttribute("aria-expanded", String(opening));
    if (opening) searchInput.focus();
  });
  searchInput?.addEventListener("input", () => filterProducts(searchInput.value));
  searchPanel?.addEventListener("submit", (event) => {
    event.preventDefault();
    filterProducts(searchInput.value);
    document.querySelector("#bestsellers").scrollIntoView({ behavior: "smooth" });
    searchPanel.classList.remove("is-open");
    searchToggle.setAttribute("aria-expanded", "false");
  });
  document.querySelectorAll("[data-search-category]").forEach((link) => {
    link.addEventListener("click", () => {
      if (!searchInput) return;
      searchInput.value = link.dataset.searchCategory;
      filterProducts(searchInput.value);
    });
  });

  const menuToggle = document.querySelector(".menu-toggle");
  const primaryNavigation = document.querySelector(".primary-navigation");
  menuToggle?.addEventListener("click", () => {
    const opening = !primaryNavigation.classList.contains("is-open");
    primaryNavigation.classList.toggle("is-open", opening);
    menuToggle.setAttribute("aria-expanded", String(opening));
    menuToggle.setAttribute("aria-label", opening ? "Close navigation" : "Open navigation");
  });
  primaryNavigation?.querySelectorAll("a").forEach((link) => {
    link.addEventListener("click", () => {
      primaryNavigation.classList.remove("is-open");
      menuToggle.setAttribute("aria-expanded", "false");
      menuToggle.setAttribute("aria-label", "Open navigation");
    });
  });

  document.querySelector(".newsletter-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const email = form.querySelector('input[type="email"]');
    const message = form.querySelector(".form-message");
    message.classList.remove("is-error");
    if (!email.value.trim() || !email.validity.valid) {
      message.textContent = "Please enter a valid email address.";
      message.classList.add("is-error");
      email.focus();
      return;
    }
    message.textContent = "Thank you for joining us. This demo does not store or send your email.";
    form.reset();
  });

  document.querySelector(".checkout-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!event.currentTarget.reportValidity()) return;
    const message = document.querySelector(".checkout-message");
    const form = event.currentTarget;
    try {
      await accountApi?.ready;
      if (!accountApi?.state.user) {
        message.replaceChildren(document.createTextNode("Please sign in before saving an order. "));
        const signIn = document.createElement("a");
        signIn.href = "account.html";
        signIn.textContent = "Sign in to your account";
        message.append(signIn);
        return;
      }
      await accountApi.request("/api/cart/merge", { method: "POST", body: { items: cart } });
      const { order } = await accountApi.request("/api/orders", {
        method: "POST",
        body: {
          fullName: form.querySelector("#customer-name").value.trim(),
          phone: form.querySelector("#customer-phone").value.trim(),
          address: form.querySelector("#delivery-address").value.trim(),
        },
      });
      cart = {};
      persistCart();
      form.reset();
      message.textContent = `Demo order ${order.id} saved to your account. No payment was taken and nothing will be shipped.`;
    } catch (error) {
      message.textContent = error.message;
    }
  });

  document.querySelector(".cart-page-items")?.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    const { action, productId } = button.dataset;
    if (action === "increase") updateQuantity(productId, 1);
    if (action === "decrease") updateQuantity(productId, -1);
    if (action === "remove") removeCartItem(productId);
  });
  document.querySelector(".cart-checkout")?.addEventListener("click", (event) => {
    if (Object.keys(cart).length === 0) event.preventDefault();
  });

  window.addEventListener("storage", (event) => {
    if (event.key === CART_KEY) cart = loadCart();
    if (event.key === WISHLIST_KEY) wishlist = loadWishlist();
    updateHeaderCounts();
    syncWishlistButtons();
    renderDrawer();
    renderCartPage();
    renderCheckoutSummary();
    if (event.key === CART_KEY && accountApi?.state.user) persistCart();
    if (event.key === WISHLIST_KEY && accountApi?.state.user) persistWishlist();
  });

  renderProducts();
  updateHeaderCounts();
  syncWishlistButtons();
  renderDrawer();
  renderCartPage();
  renderCheckoutSummary();
  document.querySelector("#current-year")?.replaceChildren(String(new Date().getFullYear()));
  accountApi?.ready.then(async (state) => {
    if (!state.user) {
      accountDataSynced = true;
      return;
    }
    setAccountSyncBusy(true);
    try {
      const startingCartRevision = cartRevision;
      const startingWishlistRevision = wishlistRevision;
      let [cartResponse, wishlistResponse] = await Promise.all([
        accountApi.request("/api/cart/merge", { method: "POST", body: { items: cart } }),
        accountApi.request("/api/wishlist/merge", { method: "POST", body: { productIds: wishlist } }),
      ]);
      if (cartRevision !== startingCartRevision || wishlistRevision !== startingWishlistRevision) {
        [cartResponse, wishlistResponse] = await Promise.all([
          accountApi.request("/api/cart/merge", { method: "POST", body: { items: cart } }),
          accountApi.request("/api/wishlist/merge", { method: "POST", body: { productIds: wishlist } }),
        ]);
      }
      cart = cartResponse.items;
      wishlist = wishlistResponse.productIds;
      accountDataSynced = true;
      writeStorage(CART_KEY, cart);
      writeStorage(WISHLIST_KEY, wishlist);
      updateHeaderCounts();
      syncWishlistButtons();
      renderDrawer();
      renderCartPage();
      renderCheckoutSummary();
    } catch (error) {
      showToast(`Your local cart is unchanged. Account sync failed: ${error.message}`);
    } finally {
      setAccountSyncBusy(false);
    }
  });
})();
