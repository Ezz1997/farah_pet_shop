require("dotenv").config();

const express = require("express");
const cors = require("cors");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const { readStore, writeStore, SEED_PATH } = require("./lib/store");
const {
  createCheckoutSession,
  capturePayPalOrder,
  verifyWebhook,
  PROVIDER,
} = require("./lib/payments");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN;

if (!ADMIN_TOKEN || ADMIN_TOKEN.length < 32) {
  throw new Error(
    "ADMIN_TOKEN must be set and contain at least 32 characters.",
  );
}

const STORE_CURRENCY = process.env.STORE_CURRENCY || "ILS";

const STORAGE_ROOT = process.env.STORAGE_DIR
  ? path.resolve(process.env.STORAGE_DIR)
  : __dirname;
const UPLOADS_DIR = path.join(STORAGE_ROOT, "uploads");
const PUBLIC_DIR = path.join(__dirname, "public");

if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

// Middleware
const normalizeOrigin = (url) =>
  String(url || "")
    .trim()
    .replace(/\/+$/, "");
const allowedOrigins = (process.env.BASE_URL || "")
  .split(",")
  .map(normalizeOrigin)
  .filter(Boolean);
app.use(
  cors({
    origin: allowedOrigins.length
      ? (origin, cb) => {
          const cleanOrigin = normalizeOrigin(origin);
          if (
            !cleanOrigin ||
            allowedOrigins.includes(cleanOrigin) ||
            cleanOrigin.includes("localhost")
          ) {
            return cb(null, true);
          }
          return cb(new Error("Not allowed by CORS"));
        }
      : true,
  }),
);
app.use(express.json({ limit: "2mb" }));
app.use("/uploads", express.static(UPLOADS_DIR));
app.use(express.static(PUBLIC_DIR));

// Image upload config (admin-only route below)
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || ".jpg";
    const safeExt = [".jpg", ".jpeg", ".png", ".webp"].includes(ext)
      ? ext
      : ".jpg";
    cb(
      null,
      `${Date.now()}-${crypto.randomBytes(4).toString("hex")}${safeExt}`,
    );
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB max
  fileFilter: (_req, file, cb) => {
    if (!file.mimetype || !file.mimetype.startsWith("image/")) {
      return cb(new Error("Only image files are allowed."));
    }
    cb(null, true);
  },
});

// Simple token auth middleware for owner/admin routes
function requireAdmin(req, res, next) {
  const headerToken = req.headers["x-admin-token"];
  const authHeader = req.headers.authorization || "";
  const bearerToken = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : "";
  const provided = String(headerToken || bearerToken || "");

  if (!provided || provided.length !== ADMIN_TOKEN.length) {
    return res
      .status(401)
      .json({ error: "Unauthorized: valid admin token required." });
  }
  const ok = crypto.timingSafeEqual(
    Buffer.from(provided, "utf8"),
    Buffer.from(ADMIN_TOKEN, "utf8"),
  );
  if (!ok) {
    return res
      .status(401)
      .json({ error: "Unauthorized: valid admin token required." });
  }
  next();
}

function sanitizeItemInput(body, existing = {}) {
  const allowedPets = ["Cats", "Dogs", "Birds", "Fish"];
  const allowedTypes = ["Food", "Toys", "Essentials"];

  const price = body.price !== undefined ? Number(body.price) : existing.price;
  if (!Number.isFinite(price) || price < 0) {
    throw new Error("Price must be a non-negative number.");
  }

  const supportedLangs = ["en", "ar", "he"];
  const transFields = ["name", "size", "short", "description"];
  let translations =
    existing.translations && typeof existing.translations === "object"
      ? JSON.parse(JSON.stringify(existing.translations))
      : undefined;
  if (body.translations && typeof body.translations === "object") {
    translations = {};
    for (const lang of supportedLangs) {
      const src = body.translations[lang];
      if (!src || typeof src !== "object") continue;
      const cleaned = {};
      for (const f of transFields) {
        if (src[f] !== undefined && String(src[f]).trim()) {
          cleaned[f] = String(src[f]).trim();
        }
      }
      if (Object.keys(cleaned).length) translations[lang] = cleaned;
    }
    if (!Object.keys(translations).length) translations = undefined;
  }

  const fallbackField = (field, rawVal, existingVal) => {
    const direct =
      rawVal !== undefined ? String(rawVal).trim() : existingVal || "";
    if (direct) return direct;
    if (translations) {
      for (const lang of supportedLangs) {
        if (translations[lang] && translations[lang][field])
          return translations[lang][field];
      }
    }
    return "";
  };

  const name = fallbackField("name", body.name, existing.name);
  if (!name) {
    throw new Error("Item name is required in at least one language.");
  }

  const pet =
    body.pet !== undefined ? String(body.pet) : existing.pet || "Cats";
  if (!allowedPets.includes(pet)) {
    throw new Error(`Pet must be one of: ${allowedPets.join(", ")}`);
  }

  const type =
    body.type !== undefined ? String(body.type) : existing.type || "Essentials";
  if (!allowedTypes.includes(type)) {
    throw new Error(`Type must be one of: ${allowedTypes.join(", ")}`);
  }

  const itemObj = {
    id:
      existing.id ||
      `item-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`,
    name,
    pet,
    type,
    price: Number(price.toFixed(2)),
    size: fallbackField("size", body.size, existing.size),
    image:
      body.image !== undefined
        ? String(body.image).trim()
        : existing.image || "",
    short: fallbackField("short", body.short, existing.short),
    description: fallbackField(
      "description",
      body.description,
      existing.description,
    ),
    inStock:
      body.inStock !== undefined
        ? Boolean(body.inStock)
        : existing.inStock !== false,
    featured:
      body.featured !== undefined
        ? Boolean(body.featured)
        : Boolean(existing.featured),
    edited:
      body.edited !== undefined
        ? Boolean(body.edited)
        : Boolean(existing.edited),
    updatedAt: new Date().toISOString(),
  };
  if (translations) itemObj.translations = translations;
  return itemObj;
}

// ==================== PUBLIC ROUTES ====================

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    currency: STORE_CURRENCY,
    paymentProvider: PROVIDER,
    time: new Date().toISOString(),
  });
});

// List items with optional filters: ?pet=Cats&type=Food&q=salmon
app.get("/api/items", (req, res) => {
  const { pet, type, q, featured } = req.query;
  const store = readStore();
  let items = store.items || [];

  if (pet && pet !== "All") {
    items = items.filter((i) => i.pet === pet);
  }
  if (type && type !== "All") {
    items = items.filter((i) => i.type === type);
  }
  if (featured === "true") {
    items = items.filter((i) => i.featured);
  }
  if (q && String(q).trim()) {
    const query = String(q).trim().toLowerCase();
    items = items.filter(
      (i) =>
        (i.name || "").toLowerCase().includes(query) ||
        (i.short || "").toLowerCase().includes(query) ||
        (i.pet || "").toLowerCase().includes(query) ||
        (i.type || "").toLowerCase().includes(query),
    );
  }

  res.json({ items, total: items.length, currency: STORE_CURRENCY });
});

app.get("/api/items/:id", (req, res) => {
  const store = readStore();
  const item = (store.items || []).find((i) => i.id === req.params.id);
  if (!item) {
    return res.status(404).json({ error: "Item not found." });
  }
  res.json(item);
});

// Create an order (pickup or card checkout). Total is always calculated server-side!
app.post("/api/orders", async (req, res) => {
  try {
    const {
      customerName,
      customerPhone,
      notes = "",
      paymentMethod = "pickup",
      items: requested,
    } = req.body || {};

    if (!customerName || !String(customerName).trim()) {
      return res.status(400).json({ error: "Customer name is required." });
    }
    if (!customerPhone || !String(customerPhone).trim()) {
      return res
        .status(400)
        .json({ error: "Customer phone number is required." });
    }
    if (!Array.isArray(requested) || requested.length === 0) {
      return res
        .status(400)
        .json({ error: "Order must contain at least one item." });
    }

    const store = readStore();
    const orderLines = [];
    let total = 0;

    for (const entry of requested) {
      const qty = Number(entry.qty);
      if (!entry.id || !Number.isInteger(qty) || qty <= 0) {
        return res.status(400).json({
          error: "Each order line needs a valid id and positive integer qty.",
        });
      }
      const product = store.items.find((i) => i.id === entry.id);
      if (!product) {
        return res.status(404).json({ error: `Item not found: ${entry.id}` });
      }
      if (product.inStock === false) {
        return res
          .status(409)
          .json({ error: `"${product.name}" is currently out of stock.` });
      }
      const lineTotal = Number((product.price * qty).toFixed(2));
      total = Number((total + lineTotal).toFixed(2));
      orderLines.push({
        id: product.id,
        name: product.name,
        price: product.price,
        qty,
        lineTotal,
      });
    }

    const order = {
      id: `ORD-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
      customerName: String(customerName).trim(),
      customerPhone: String(customerPhone).trim(),
      notes: String(notes).trim(),
      paymentMethod:
        paymentMethod === "card" || paymentMethod === "paypal"
          ? paymentMethod
          : "pickup",
      status:
        paymentMethod === "card" || paymentMethod === "paypal"
          ? "awaiting_payment"
          : "pending_pickup",
      currency: STORE_CURRENCY,
      items: orderLines,
      total,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    let checkout = null;
    if (order.paymentMethod === "card" || order.paymentMethod === "paypal") {
      checkout = await createCheckoutSession(order);
      order.paymentRef = checkout.externalRef;
    }

    store.orders.unshift(order);
    writeStore(store);

    res.status(201).json({ order, checkout });
  } catch (err) {
    res.status(500).json({ error: err.message || "Could not create order." });
  }
});

// Webhook endpoint for payment gateway callbacks
app.post("/api/payments/webhook", (req, res) => {
  if (!verifyWebhook(req)) {
    return res.status(401).json({ error: "Invalid webhook signature." });
  }

  const { orderId, status, externalRef } = req.body || {};
  if (!orderId) {
    return res.status(400).json({ error: "orderId is required." });
  }

  const store = readStore();
  const order = store.orders.find((o) => o.id === orderId);
  if (!order) {
    return res.status(404).json({ error: "Order not found." });
  }

  if (status === "paid" || status === "approved" || status === "success") {
    order.status = "paid";
    order.paidAt = new Date().toISOString();
    if (externalRef) order.paymentRef = externalRef;
  } else if (status === "failed" || status === "cancelled") {
    order.status = "payment_failed";
  }

  order.updatedAt = new Date().toISOString();
  writeStore(store);

  res.json({ ok: true, orderId: order.id, status: order.status });
});

// Capture an approved PayPal Checkout order after redirect back from PayPal
app.post("/api/payments/paypal/capture", async (req, res) => {
  try {
    if (PROVIDER !== "paypal") {
      return res
        .status(400)
        .json({ error: "PayPal payments are not enabled." });
    }
    const { orderId, token } = req.body || {};
    if (!orderId || !token) {
      return res
        .status(400)
        .json({ error: "orderId and PayPal token are required." });
    }

    const store = readStore();
    const order = store.orders.find((o) => o.id === orderId);
    if (!order) {
      return res.status(404).json({ error: "Order not found." });
    }
    if (order.status === "paid") {
      return res.json({ ok: true, order });
    }
    if (order.paymentRef && order.paymentRef !== token) {
      return res
        .status(400)
        .json({ error: "PayPal order token does not match this order." });
    }

    const captureData = await capturePayPalOrder(token);
    if (captureData.status === "COMPLETED") {
      order.status = "paid";
      order.paidAt = new Date().toISOString();
      order.paymentRef = captureData.id || token;
      order.updatedAt = new Date().toISOString();
      writeStore(store);
      return res.json({ ok: true, order });
    }

    return res.status(400).json({
      error: `Payment was not completed (status: ${captureData.status || "unknown"}).`,
    });
  } catch (err) {
    res
      .status(500)
      .json({ error: err.message || "Could not finalize PayPal payment." });
  }
});

// Mark an awaiting PayPal order as cancelled when the customer cancels at PayPal
app.post("/api/payments/paypal/cancel", (req, res) => {
  const { orderId } = req.body || {};
  if (!orderId) {
    return res.status(400).json({ error: "orderId is required." });
  }
  const store = readStore();
  const order = store.orders.find((o) => o.id === orderId);
  if (!order) {
    return res.status(404).json({ error: "Order not found." });
  }
  if (order.status === "awaiting_payment") {
    order.status = "payment_failed";
    order.updatedAt = new Date().toISOString();
    writeStore(store);
  }
  res.json({ ok: true, order });
});

// Local/demo helper: complete a mock card payment when PAYMENT_PROVIDER=mock
app.post("/api/payments/mock-confirm", (req, res) => {
  if (PROVIDER !== "mock") {
    return res
      .status(403)
      .json({ error: "Mock payments are disabled in production." });
  }
  const { orderId, outcome = "paid" } = req.body || {};
  if (!orderId) {
    return res.status(400).json({ error: "orderId is required." });
  }
  const store = readStore();
  const order = store.orders.find((o) => o.id === orderId);
  if (!order) {
    return res.status(404).json({ error: "Order not found." });
  }
  if (outcome === "paid") {
    order.status = "paid";
    order.paidAt = new Date().toISOString();
  } else {
    order.status = "payment_failed";
  }
  order.updatedAt = new Date().toISOString();
  writeStore(store);
  res.json({ ok: true, order });
});

// ==================== ADMIN ROUTES ====================

app.post("/api/upload", requireAdmin, upload.single("image"), (req, res) => {
  if (!req.file) {
    return res
      .status(400)
      .json({ error: 'No image file uploaded (field name must be "image").' });
  }
  const url = `/uploads/${req.file.filename}`;
  res.status(201).json({ url, filename: req.file.filename });
});

app.post("/api/items", requireAdmin, (req, res) => {
  try {
    const newItem = sanitizeItemInput(req.body || {});
    const store = readStore();
    store.items.unshift(newItem);
    writeStore(store);
    res.status(201).json(newItem);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put("/api/items/:id", requireAdmin, (req, res) => {
  try {
    const store = readStore();
    const idx = store.items.findIndex((i) => i.id === req.params.id);
    if (idx === -1) {
      return res.status(404).json({ error: "Item not found." });
    }
    store.items[idx] = sanitizeItemInput(req.body || {}, store.items[idx]);
    writeStore(store);
    res.json(store.items[idx]);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete("/api/items/:id", requireAdmin, (req, res) => {
  const store = readStore();
  const idx = store.items.findIndex((i) => i.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: "Item not found." });
  }
  const [removed] = store.items.splice(idx, 1);
  writeStore(store);
  res.json({ ok: true, removed });
});

app.post("/api/admin/reset-items", requireAdmin, (_req, res) => {
  const store = readStore();
  store.items = fs.existsSync(SEED_PATH)
    ? JSON.parse(fs.readFileSync(SEED_PATH, "utf8"))
    : [];
  writeStore(store);
  res.json({ ok: true, total: store.items.length });
});

app.get("/api/orders", requireAdmin, (_req, res) => {
  const store = readStore();
  res.json({ orders: store.orders || [] });
});

app.patch("/api/orders/:id/status", requireAdmin, (req, res) => {
  const allowed = [
    "pending_pickup",
    "awaiting_payment",
    "paid",
    "ready",
    "completed",
    "cancelled",
  ];
  const { status } = req.body || {};
  if (!allowed.includes(status)) {
    return res
      .status(400)
      .json({ error: `Status must be one of: ${allowed.join(", ")}` });
  }
  const store = readStore();
  const order = store.orders.find((o) => o.id === req.params.id);
  if (!order) {
    return res.status(404).json({ error: "Order not found." });
  }
  order.status = status;
  order.updatedAt = new Date().toISOString();
  writeStore(store);
  res.json(order);
});

// Serve frontend SPA fallback
app.get("*", (_req, res) => {
  const indexPath = path.join(PUBLIC_DIR, "index.html");
  if (fs.existsSync(indexPath)) {
    return res.sendFile(indexPath);
  }
  res.status(404).send("Storefront not found.");
});

// Error handler (including multer upload errors)
app.use((err, _req, res, _next) => {
  console.error("[server error]", err.message);
  res.status(400).json({ error: err.message || "Unexpected error." });
});

app.listen(PORT, () => {
  console.log(`Farah backend running at http://localhost:${PORT}`);
  if (ADMIN_TOKEN === "change-me-to-a-strong-secret") {
    console.warn(
      "Warning: set ADMIN_TOKEN in .env before deploying to production!",
    );
  }
});
