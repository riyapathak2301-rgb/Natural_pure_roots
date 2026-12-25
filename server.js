"use strict";

require("dotenv").config();

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");
const express = require("express");
const session = require("express-session");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const { Resend } = require("resend");
const products = require("./js/products.js");

const app = express();
const port = Number(process.env.PORT) || 3000;
const sessionSecret = process.env.SESSION_SECRET;
const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;
const databasePath = path.resolve(process.env.DATABASE_PATH || "./data/pure-roots.sqlite");
const OTP_LIFETIME_MS = 5 * 60 * 1000;
const OTP_RESEND_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const productIds = new Set(products.map((product) => product.id));
const trustProxyHops = Number(process.env.TRUST_PROXY_HOPS || 0);

function addAllowedOrigin(origins, value) {
  const parsed = new URL(value);
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("FRONTEND_ORIGINS must contain only HTTP or HTTPS origins.");
  }
  origins.add(parsed.origin);
}

const allowedFrontendOrigins = new Set(["http://localhost:8000", "http://127.0.0.1:8000"]);
for (const origin of (process.env.FRONTEND_ORIGINS || "").split(",").map((value) => value.trim()).filter(Boolean)) {
  addAllowedOrigin(allowedFrontendOrigins, origin);
}
const codespaceName = process.env.CODESPACE_NAME;
const forwardingDomain = process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN;
if (codespaceName && forwardingDomain) {
  const domain = forwardingDomain.replace(/^\.+/, "");
  addAllowedOrigin(allowedFrontendOrigins, `https://${codespaceName}-8000.${domain}`);
}

if (!sessionSecret || sessionSecret.length < 32) {
  throw new Error("Set SESSION_SECRET to a random secret with at least 32 characters.");
}
if (!Number.isSafeInteger(trustProxyHops) || trustProxyHops < 0 || trustProxyHops > 5) {
  throw new Error("TRUST_PROXY_HOPS must be an integer between 0 and 5.");
}
fs.mkdirSync(path.dirname(databasePath), { recursive: true });
const db = new Database(databasePath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.exec(`
  CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS otp_challenges (
    email TEXT PRIMARY KEY,
    code_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    resend_after INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS addresses (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    full_name TEXT NOT NULL,
    phone TEXT NOT NULL,
    house_number TEXT NOT NULL,
    street TEXT NOT NULL,
    landmark TEXT NOT NULL DEFAULT '',
    city TEXT NOT NULL,
    state TEXT NOT NULL,
    pin_code TEXT NOT NULL,
    address_type TEXT NOT NULL CHECK (address_type IN ('Home', 'Work')),
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS addresses_customer_idx ON addresses(customer_id);
  CREATE TABLE IF NOT EXISTS wishlist_items (
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (customer_id, product_id)
  );
  CREATE TABLE IF NOT EXISTS cart_items (
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99),
    PRIMARY KEY (customer_id, product_id)
  );
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    status TEXT NOT NULL,
    payment_status TEXT NOT NULL,
    is_demo INTEGER NOT NULL DEFAULT 1,
    total INTEGER NOT NULL,
    delivery_name TEXT NOT NULL,
    delivery_phone TEXT NOT NULL,
    delivery_address TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS orders_customer_idx ON orders(customer_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL,
    product_name TEXT NOT NULL,
    image TEXT NOT NULL,
    unit_price INTEGER NOT NULL,
    quantity INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    sess TEXT NOT NULL,
    expired INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_expired_idx ON sessions(expired);
`);
const addressCount = db.prepare("SELECT COUNT(*) AS count FROM addresses WHERE customer_id = ?");

class SQLiteSessionStore extends session.Store {
  constructor(database) {
    super();
    this.database = database;
    this.getStatement = database.prepare("SELECT sess, expired FROM sessions WHERE sid = ?");
    this.setStatement = database.prepare(
      "INSERT INTO sessions (sid, sess, expired) VALUES (?, ?, ?) ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expired = excluded.expired",
    );
    this.deleteStatement = database.prepare("DELETE FROM sessions WHERE sid = ?");
    this.touchStatement = database.prepare("UPDATE sessions SET expired = ? WHERE sid = ?");
  }

  get(sid, callback) {
    try {
      const row = this.getStatement.get(sid);
      if (!row) return callback(null, null);
      if (row.expired <= Date.now()) {
        this.deleteStatement.run(sid);
        return callback(null, null);
      }
      callback(null, JSON.parse(row.sess));
    } catch (error) {
      callback(error);
    }
  }

  set(sid, sess, callback = () => {}) {
    try {
      const expires = sess.cookie?.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + SESSION_LIFETIME_MS;
      this.setStatement.run(sid, JSON.stringify(sess), expires);
      callback(null);
    } catch (error) {
      callback(error);
    }
  }

  destroy(sid, callback = () => {}) {
    try {
      this.deleteStatement.run(sid);
      callback(null);
    } catch (error) {
      callback(error);
    }
  }

  touch(sid, sess, callback = () => {}) {
    try {
      const expires = sess.cookie?.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + SESSION_LIFETIME_MS;
      this.touchStatement.run(expires, sid);
      callback(null);
    } catch (error) {
      callback(error);
    }
  }
}

const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const phonePattern = /^[0-9+() -]{8,20}$/;

app.disable("x-powered-by");
app.set("trust proxy", trustProxyHops);
app.use((req, res, next) => {
  const origin = req.get("origin");
  if (origin && allowedFrontendOrigins.has(origin)) {
    res.vary("Origin");
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-CSRF-Token");
    res.setHeader("Access-Control-Max-Age", "600");
  }
  if (req.method === "OPTIONS") {
    if (!origin || !allowedFrontendOrigins.has(origin)) return sendError(res, 403, "Frontend origin is not allowed.");
    return res.sendStatus(204);
  }
  next();
});
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        connectSrc: ["'self'"],
        fontSrc: ["'self'", "https://fonts.googleapis.com", "https://fonts.gstatic.com"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        imgSrc: ["'self'", "data:", "https://images.unsplash.com"],
        objectSrc: ["'none'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "https://fonts.googleapis.com"],
        upgradeInsecureRequests: process.env.NODE_ENV === "production" ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
  }),
);
app.use(express.json({ limit: "20kb" }));
app.use(
  session({
    name: "pure-roots.sid",
    secret: sessionSecret,
    store: new SQLiteSessionStore(db),
    resave: false,
    saveUninitialized: false,
    cookie: {
  httpOnly: true,
  sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
  secure: process.env.NODE_ENV === "production",
  maxAge: SESSION_LIFETIME_MS,
},
  }),
);

function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function validText(value, maxLength = 120) {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= maxLength;
}

function validPhone(value) {
  const digits = typeof value === "string" ? value.replace(/\D/g, "").length : 0;
  return phonePattern.test(value) && digits >= 8 && digits <= 15;
}

function sendError(res, status, message) {
  return res.status(status).json({ error: message });
}

function requireCsrf(req, res, next) {
  const expected = req.session?.csrfToken;
  const supplied = req.get("x-csrf-token");
  if (
    typeof expected !== "string" ||
    typeof supplied !== "string" ||
    expected.length !== supplied.length ||
    !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(supplied))
  ) {
    return sendError(res, 403, "Your session token has expired. Refresh the page and try again.");
  }
  next();
}

function requireCustomer(req, res, next) {
  if (!req.session?.customerId) return sendError(res, 401, "Please sign in to continue.");
  const customer = db
    .prepare("SELECT id, email, full_name AS fullName, phone FROM customers WHERE id = ?")
    .get(req.session.customerId);
  if (!customer) {
    req.session.destroy(() => {});
    return sendError(res, 401, "Please sign in to continue.");
  }
  req.customer = customer;
  next();
}

function csrfProtected(req, res, next) {
  requireCsrf(req, res, next);
}

function newCsrfToken(req) {
  req.session.csrfToken = crypto.randomBytes(32).toString("hex");
  return req.session.csrfToken;
}

function hashOtp(code, salt = crypto.randomBytes(16)) {
  return `${salt.toString("hex")}:${crypto.scryptSync(code, salt, 64).toString("hex")}`;
}

function verifyOtp(code, encodedHash) {
  const [saltHex, hashHex] = encodedHash.split(":");
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = crypto.scryptSync(code, Buffer.from(saltHex, "hex"), 64);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

async function deliverOtp(email, code) {
  if (!resend || !process.env.RESEND_FROM) {
    throw new Error("Resend email delivery is not configured.");
  }
  const { error } = await resend.emails.send({
    from: process.env.RESEND_FROM,
    to: [email],
    subject: "Your PURE ROOTS sign-in code",
    text: `Your PURE ROOTS sign-in code is ${code}. It expires in five minutes. If you did not request this code, you can ignore this email.`,
    html: `<div style="font-family:Georgia,serif;color:#344536"><h1>PURE ROOTS</h1><p>Your sign-in code is:</p><p style="font-size:30px;letter-spacing:8px"><strong>${code}</strong></p><p>This code expires in five minutes. If you did not request it, you can ignore this email.</p></div>`,
  });
  if (error) {
    throw new Error("The email provider could not deliver the sign-in code.");
  }
}

const otpRequestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many sign-in requests. Please try again later." },
});
const otpVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many verification attempts. Please try again later." },
});

app.get("/api/health", (_req, res) => {
  res.json({
    status: "ok",
    emailDeliveryConfigured: Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM),
  });
});

app.get(
  "/api/session",
  (req, res) => {
    const csrfToken = req.session.csrfToken || newCsrfToken(req);
    if (!req.session.customerId) return res.json({ user: null, csrfToken });
    const user = db
      .prepare("SELECT id, email, full_name AS fullName, phone FROM customers WHERE id = ?")
      .get(req.session.customerId);
    if (!user) {
      req.session.customerId = null;
      return res.json({ user: null, csrfToken });
    }
    res.json({ user, csrfToken });
  },
);

app.post(
  "/api/auth/request-otp",
  otpRequestLimiter,
  csrfProtected,
  asyncRoute(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    if (!email || email.length > 254 || !emailPattern.test(email)) {
      return sendError(res, 400, "Enter a valid email address.");
    }

    const now = Date.now();
    const existing = db.prepare("SELECT resend_after FROM otp_challenges WHERE email = ?").get(email);
    if (existing && existing.resend_after > now) {
      return res.status(429).json({
        error: "Please wait before requesting another code.",
        resendAfterSeconds: Math.ceil((existing.resend_after - now) / 1000),
      });
    }

    const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
    db.prepare(
      `INSERT INTO otp_challenges (email, code_hash, expires_at, resend_after, attempts, created_at)
       VALUES (?, ?, ?, ?, 0, ?)
       ON CONFLICT(email) DO UPDATE SET code_hash = excluded.code_hash,
         expires_at = excluded.expires_at, resend_after = excluded.resend_after,
         attempts = 0, created_at = excluded.created_at`,
    ).run(email, hashOtp(code), now + OTP_LIFETIME_MS, now + OTP_RESEND_MS, now);

    try {
      await deliverOtp(email, code);
    } catch {
      db.prepare("DELETE FROM otp_challenges WHERE email = ?").run(email);
      console.error("OTP email delivery failed.");
      return sendError(res, 503, "Email delivery is not configured or is temporarily unavailable.");
    }
    res.json({ message: "If email delivery is configured, a sign-in code will arrive shortly.", resendAfterSeconds: 60 });
  }),
);

app.post(
  "/api/auth/verify-otp",
  otpVerifyLimiter,
  csrfProtected,
  asyncRoute(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
    if (!emailPattern.test(email) || !/^\d{6}$/.test(code)) {
      return sendError(res, 400, "Enter the email address and six-digit code.");
    }
    const challenge = db.prepare("SELECT * FROM otp_challenges WHERE email = ?").get(email);
    if (!challenge || challenge.expires_at <= Date.now() || challenge.attempts >= OTP_MAX_ATTEMPTS) {
      db.prepare("DELETE FROM otp_challenges WHERE email = ?").run(email);
      return sendError(res, 400, "That code is invalid or expired. Request a new one.");
    }
    if (!verifyOtp(code, challenge.code_hash)) {
      const attempts = challenge.attempts + 1;
      if (attempts >= OTP_MAX_ATTEMPTS) {
        db.prepare("DELETE FROM otp_challenges WHERE email = ?").run(email);
      } else {
        db.prepare("UPDATE otp_challenges SET attempts = ? WHERE email = ?").run(attempts, email);
      }
      return sendError(res, 400, "That code is invalid or expired. Request a new one.");
    }

    const now = new Date().toISOString();
    const customer = db.transaction(() => {
      let existing = db.prepare("SELECT id FROM customers WHERE email = ?").get(email);
      if (!existing) {
        const id = crypto.randomUUID();
        db.prepare("INSERT INTO customers (id, email, created_at) VALUES (?, ?, ?)").run(id, email, now);
        existing = { id };
      }
      db.prepare("DELETE FROM otp_challenges WHERE email = ?").run(email);
      return db
        .prepare("SELECT id, email, full_name AS fullName, phone FROM customers WHERE id = ?")
        .get(existing.id);
    })();

    await new Promise((resolve, reject) => {
      req.session.regenerate((error) => (error ? reject(error) : resolve()));
    });
    req.session.customerId = customer.id;
    const csrfToken = newCsrfToken(req);
    res.json({ user: customer, csrfToken });
  }),
);

app.post("/api/auth/logout", csrfProtected, (req, res, next) => {
  req.session.destroy((error) => {
    if (error) return next(error);
    res.clearCookie("pure-roots.sid", { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" });
    res.json({ message: "You have been signed out." });
  });
});

app.get("/api/profile", requireCustomer, (req, res) => res.json({ user: req.customer }));
app.put("/api/profile", requireCsrf, requireCustomer, (req, res) => {
  const fullName = typeof req.body?.fullName === "string" ? req.body.fullName.trim() : "";
  const phone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
  if (fullName.length > 100) return sendError(res, 400, "Name must be 100 characters or fewer.");
  if (phone && !validPhone(phone)) return sendError(res, 400, "Enter a valid phone number.");
  db.prepare("UPDATE customers SET full_name = ?, phone = ? WHERE id = ?").run(fullName, phone, req.customer.id);
  const user = db
    .prepare("SELECT id, email, full_name AS fullName, phone FROM customers WHERE id = ?")
    .get(req.customer.id);
  res.json({ user });
});

function cleanAddress(body) {
  const values = {
    fullName: typeof body?.fullName === "string" ? body.fullName.trim() : "",
    phone: typeof body?.phone === "string" ? body.phone.trim() : "",
    houseNumber: typeof body?.houseNumber === "string" ? body.houseNumber.trim() : "",
    street: typeof body?.street === "string" ? body.street.trim() : "",
    landmark: typeof body?.landmark === "string" ? body.landmark.trim() : "",
    city: typeof body?.city === "string" ? body.city.trim() : "",
    state: typeof body?.state === "string" ? body.state.trim() : "",
    pinCode: typeof body?.pinCode === "string" ? body.pinCode.trim() : "",
    addressType: body?.addressType,
  };
  if (!validText(values.fullName, 100)) throw new Error("Enter a full name of up to 100 characters.");
  if (!validPhone(values.phone)) throw new Error("Enter a valid phone number.");
  if (!validText(values.houseNumber, 100)) throw new Error("Enter a house or flat number.");
  if (!validText(values.street, 160)) throw new Error("Enter a street or area of up to 160 characters.");
  if (values.landmark.length > 160) throw new Error("Landmark must be 160 characters or fewer.");
  if (!validText(values.city, 100)) throw new Error("Enter a city.");
  if (!validText(values.state, 100)) throw new Error("Enter a state.");
  if (!/^\d{6}$/.test(values.pinCode)) throw new Error("Enter a valid six-digit PIN code.");
  if (!["Home", "Work"].includes(values.addressType)) throw new Error("Choose Home or Work for the address type.");
  return values;
}

function addressRowToJson(row) {
  return {
    id: row.id,
    fullName: row.full_name,
    phone: row.phone,
    houseNumber: row.house_number,
    street: row.street,
    landmark: row.landmark,
    city: row.city,
    state: row.state,
    pinCode: row.pin_code,
    addressType: row.address_type,
    isDefault: Boolean(row.is_default),
  };
}

const listAddresses = db.prepare("SELECT * FROM addresses WHERE customer_id = ? ORDER BY is_default DESC, created_at DESC");
app.get("/api/addresses", requireCustomer, (req, res) => {
  res.json({ addresses: listAddresses.all(req.customer.id).map(addressRowToJson) });
});

app.post("/api/addresses", requireCsrf, requireCustomer, (req, res) => {
  let address;
  try {
    address = cleanAddress(req.body);
  } catch (error) {
    return sendError(res, 400, error.message);
  }
  const customerId = req.customer.id;
  if (req.body?.isDefault !== undefined && typeof req.body.isDefault !== "boolean") {
    return sendError(res, 400, "Choose whether this should be your default address.");
  }
  const isDefault = Boolean(req.body?.isDefault);
  const id = crypto.randomUUID();
  const isFirstAddress = addressCount.get(customerId).count === 0;
  const transaction = db.transaction(() => {
    if (isDefault || isFirstAddress) {
      db.prepare("UPDATE addresses SET is_default = 0 WHERE customer_id = ?").run(customerId);
    }
    db.prepare(
      `INSERT INTO addresses (id, customer_id, full_name, phone, house_number, street, landmark, city, state, pin_code, address_type, is_default, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      customerId,
      address.fullName,
      address.phone,
      address.houseNumber,
      address.street,
      address.landmark,
      address.city,
      address.state,
      address.pinCode,
      address.addressType,
      isDefault || isFirstAddress ? 1 : 0,
      new Date().toISOString(),
    );
  });
  transaction();
  res.status(201).json({ address: addressRowToJson(db.prepare("SELECT * FROM addresses WHERE id = ?").get(id)) });
});

app.put("/api/addresses/:id", requireCsrf, requireCustomer, (req, res) => {
  const existing = db
    .prepare("SELECT * FROM addresses WHERE id = ? AND customer_id = ?")
    .get(req.params.id, req.customer.id);
  if (!existing) return sendError(res, 404, "Address not found.");
  if (req.body?.isDefault !== undefined && typeof req.body.isDefault !== "boolean") {
    return sendError(res, 400, "Choose whether this should be your default address.");
  }
  let address;
  try {
    address = cleanAddress(req.body);
  } catch (error) {
    return sendError(res, 400, error.message);
  }
  const isDefault = Boolean(req.body?.isDefault) || Boolean(existing.is_default);
  db.transaction(() => {
    if (isDefault) db.prepare("UPDATE addresses SET is_default = 0 WHERE customer_id = ?").run(req.customer.id);
    db.prepare(
      `UPDATE addresses SET full_name = ?, phone = ?, house_number = ?, street = ?, landmark = ?,
       city = ?, state = ?, pin_code = ?, address_type = ?, is_default = ? WHERE id = ? AND customer_id = ?`,
    ).run(
      address.fullName,
      address.phone,
      address.houseNumber,
      address.street,
      address.landmark,
      address.city,
      address.state,
      address.pinCode,
      address.addressType,
      isDefault ? 1 : 0,
      req.params.id,
      req.customer.id,
    );
  })();
  res.json({
    address: addressRowToJson(
      db.prepare("SELECT * FROM addresses WHERE id = ? AND customer_id = ?").get(req.params.id, req.customer.id),
    ),
  });
});

app.post("/api/addresses/:id/default", requireCsrf, requireCustomer, (req, res) => {
  const address = db
    .prepare("SELECT id FROM addresses WHERE id = ? AND customer_id = ?")
    .get(req.params.id, req.customer.id);
  if (!address) return sendError(res, 404, "Address not found.");
  db.transaction(() => {
    db.prepare("UPDATE addresses SET is_default = 0 WHERE customer_id = ?").run(req.customer.id);
    db.prepare("UPDATE addresses SET is_default = 1 WHERE id = ? AND customer_id = ?").run(req.params.id, req.customer.id);
  })();
  res.json({ addresses: listAddresses.all(req.customer.id).map(addressRowToJson) });
});

app.delete("/api/addresses/:id", requireCsrf, requireCustomer, (req, res) => {
  const address = db
    .prepare("SELECT id, is_default FROM addresses WHERE id = ? AND customer_id = ?")
    .get(req.params.id, req.customer.id);
  if (!address) return sendError(res, 404, "Address not found.");
  db.transaction(() => {
    db.prepare("DELETE FROM addresses WHERE id = ? AND customer_id = ?").run(req.params.id, req.customer.id);
    if (address.is_default) {
      const next = db
        .prepare("SELECT id FROM addresses WHERE customer_id = ? ORDER BY created_at DESC LIMIT 1")
        .get(req.customer.id);
      if (next) db.prepare("UPDATE addresses SET is_default = 1 WHERE id = ?").run(next.id);
    }
  })();
  res.json({ addresses: listAddresses.all(req.customer.id).map(addressRowToJson) });
});

function listWishlist(customerId) {
  return db.prepare("SELECT product_id AS id FROM wishlist_items WHERE customer_id = ? ORDER BY created_at DESC").all(customerId).map((row) => row.id);
}

app.get("/api/wishlist", requireCustomer, (req, res) => res.json({ productIds: listWishlist(req.customer.id) }));
app.post("/api/wishlist", requireCsrf, requireCustomer, (req, res) => {
  const productId = req.body?.productId;
  if (typeof productId !== "string" || !productIds.has(productId)) return sendError(res, 400, "Choose a valid product.");
  db.prepare("INSERT OR IGNORE INTO wishlist_items (customer_id, product_id, created_at) VALUES (?, ?, ?)").run(
    req.customer.id,
    productId,
    new Date().toISOString(),
  );
  res.status(201).json({ productIds: listWishlist(req.customer.id) });
});
app.post("/api/wishlist/merge", requireCsrf, requireCustomer, (req, res) => {
  const ids = req.body?.productIds;
  if (!Array.isArray(ids) || ids.length > products.length || ids.some((id) => !productIds.has(id))) {
    return sendError(res, 400, "The wishlist contains an invalid product.");
  }
  const add = db.prepare("INSERT OR IGNORE INTO wishlist_items (customer_id, product_id, created_at) VALUES (?, ?, ?)");
  db.transaction(() => {
    for (const id of new Set(ids)) add.run(req.customer.id, id, new Date().toISOString());
  })();
  res.json({ productIds: listWishlist(req.customer.id) });
});
app.put("/api/wishlist", requireCsrf, requireCustomer, (req, res) => {
  const ids = req.body?.productIds;
  if (!Array.isArray(ids) || ids.length > products.length || ids.some((id) => !productIds.has(id))) {
    return sendError(res, 400, "The wishlist contains an invalid product.");
  }
  const replace = db.transaction(() => {
    db.prepare("DELETE FROM wishlist_items WHERE customer_id = ?").run(req.customer.id);
    const add = db.prepare(
      "INSERT INTO wishlist_items (customer_id, product_id, created_at) VALUES (?, ?, ?)",
    );
    for (const id of new Set(ids)) add.run(req.customer.id, id, new Date().toISOString());
  });
  replace();
  res.json({ productIds: listWishlist(req.customer.id) });
});
app.delete("/api/wishlist/:productId", requireCsrf, requireCustomer, (req, res) => {
  db.prepare("DELETE FROM wishlist_items WHERE customer_id = ? AND product_id = ?").run(
    req.customer.id,
    req.params.productId,
  );
  res.json({ productIds: listWishlist(req.customer.id) });
});

function validateCart(items) {
  if (!items || typeof items !== "object" || Array.isArray(items)) return null;
  const entries = Object.entries(items);
  if (entries.length > products.length) return null;
  if (
    entries.some(
      ([id, quantity]) => !productIds.has(id) || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 99,
    )
  ) {
    return null;
  }
  return Object.fromEntries(entries);
}

function readCart(customerId) {
  return Object.fromEntries(
    db
      .prepare("SELECT product_id, quantity FROM cart_items WHERE customer_id = ?")
      .all(customerId)
      .map((row) => [row.product_id, row.quantity]),
  );
}

app.get("/api/cart", requireCustomer, (req, res) => res.json({ items: readCart(req.customer.id) }));
app.post("/api/cart/merge", requireCsrf, requireCustomer, (req, res) => {
  const incoming = validateCart(req.body?.items);
  if (!incoming) return sendError(res, 400, "The cart contains an invalid product or quantity.");
  const current = readCart(req.customer.id);
  const merged = { ...current };
  for (const [id, quantity] of Object.entries(incoming)) {
    merged[id] = Math.max(merged[id] || 0, quantity);
  }
  const replace = db.transaction(() => {
    db.prepare("DELETE FROM cart_items WHERE customer_id = ?").run(req.customer.id);
    const insert = db.prepare("INSERT INTO cart_items (customer_id, product_id, quantity) VALUES (?, ?, ?)");
    for (const [id, quantity] of Object.entries(merged)) insert.run(req.customer.id, id, quantity);
  });
  replace();
  res.json({ items: merged });
});
app.put("/api/cart", requireCsrf, requireCustomer, (req, res) => {
  const items = validateCart(req.body?.items);
  if (!items) return sendError(res, 400, "The cart contains an invalid product or quantity.");
  const replace = db.transaction(() => {
    db.prepare("DELETE FROM cart_items WHERE customer_id = ?").run(req.customer.id);
    const insert = db.prepare("INSERT INTO cart_items (customer_id, product_id, quantity) VALUES (?, ?, ?)");
    for (const [id, quantity] of Object.entries(items)) insert.run(req.customer.id, id, quantity);
  });
  replace();
  res.json({ items });
});

function orderItems(orderId) {
  return db
    .prepare(
      "SELECT product_id AS productId, product_name AS productName, image, unit_price AS unitPrice, quantity FROM order_items WHERE order_id = ?",
    )
    .all(orderId);
}

function orderToJson(order) {
  return {
    id: order.id,
    date: order.created_at,
    status: order.status,
    paymentStatus: order.payment_status,
    isDemo: Boolean(order.is_demo),
    total: order.total,
    delivery: {
      fullName: order.delivery_name,
      phone: order.delivery_phone,
      address: order.delivery_address,
    },
    items: orderItems(order.id),
  };
}

app.get("/api/orders", requireCustomer, (req, res) => {
  const orders = db
    .prepare("SELECT * FROM orders WHERE customer_id = ? ORDER BY created_at DESC")
    .all(req.customer.id)
    .map(orderToJson);
  res.json({ orders });
});

app.get("/api/orders/:id", requireCustomer, (req, res) => {
  const order = db
    .prepare("SELECT * FROM orders WHERE id = ? AND customer_id = ?")
    .get(req.params.id, req.customer.id);
  if (!order) return sendError(res, 404, "Order not found.");
  res.json({ order: orderToJson(order) });
});

app.post("/api/orders", requireCsrf, requireCustomer, (req, res) => {
  const items = readCart(req.customer.id);
  const entries = Object.entries(items);
  if (!entries.length) return sendError(res, 400, "Your cart is empty.");
  const fullName = typeof req.body?.fullName === "string" ? req.body.fullName.trim() : "";
  const phone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
  const address = typeof req.body?.address === "string" ? req.body.address.trim() : "";
  if (!validText(fullName, 100) || !validPhone(phone) || !validText(address, 500)) {
    return sendError(res, 400, "Enter your name, a valid phone number, and a delivery address.");
  }
  const subtotal = entries.reduce((sum, [id, quantity]) => {
    const product = products.find((entry) => entry.id === id);
    return sum + product.price * quantity;
  }, 0);
  const total = subtotal + (subtotal > 0 && subtotal <= 999 ? 79 : 0);
  const id = `PR-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  const createdAt = new Date().toISOString();
  db.transaction(() => {
    db.prepare(
      "INSERT INTO orders (id, customer_id, created_at, status, payment_status, is_demo, total, delivery_name, delivery_phone, delivery_address) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)",
    ).run(id, req.customer.id, createdAt, "Order Placed", "Not processed (demo)", total, fullName, phone, address);
    const insertItem = db.prepare(
      "INSERT INTO order_items (order_id, product_id, product_name, image, unit_price, quantity) VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (const [productId, quantity] of entries) {
      const product = products.find((entry) => entry.id === productId);
      insertItem.run(id, product.id, product.name, product.image, product.price, quantity);
    }
    db.prepare("DELETE FROM cart_items WHERE customer_id = ?").run(req.customer.id);
  })();
  const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(id);
  res.status(201).json({ order: orderToJson(order) });
});

app.delete("/api/account", requireCsrf, requireCustomer, (req, res, next) => {
  db.prepare("DELETE FROM customers WHERE id = ?").run(req.customer.id);
  req.session.destroy((error) => {
    if (error) return next(error);
    res.clearCookie("pure-roots.sid", { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" });
    res.json({ message: "Your account and associated customer data have been deleted." });
  });
});

app.use("/css", express.static(path.join(__dirname, "css"), { index: false, dotfiles: "deny" }));
app.use("/js", express.static(path.join(__dirname, "js"), { index: false, dotfiles: "deny" }));
app.use("/assets", express.static(path.join(__dirname, "assets"), { index: false, dotfiles: "deny" }));
app.get(["/", "/index.html", "/cart.html", "/checkout.html", "/account.html"], (req, res) => {
  const page = req.path === "/" ? "index.html" : req.path.slice(1);
  res.sendFile(path.join(__dirname, page));
});
app.use("/api", (_req, res) => sendError(res, 404, "API endpoint not found."));
app.use((_req, res) => res.status(404).send("Page not found."));

app.use((error, _req, res, _next) => {
  console.error("Request failed:", error);
  if (res.headersSent) return;
  if (error.type === "entity.parse.failed") return sendError(res, 400, "Request body must be valid JSON.");
  res.status(500).json({ error: "Something went wrong. Please try again." });
});

const cleanupTimer = setInterval(() => {
  db.prepare("DELETE FROM sessions WHERE expired <= ?").run(Date.now());
  db.prepare("DELETE FROM otp_challenges WHERE expires_at <= ?").run(Date.now());
}, 60 * 60 * 1000);
cleanupTimer.unref();

const server = app.listen(port, "0.0.0.0", () => {
  console.info(`PURE ROOTS server listening on port ${port}.`);
  if (!process.env.RESEND_API_KEY || !process.env.RESEND_FROM) {
    console.info("OTP email is not configured. Set RESEND_API_KEY and RESEND_FROM to enable real email delivery.");
  }
});

function closeServer() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on("SIGINT", closeServer);
process.on("SIGTERM", closeServer);
