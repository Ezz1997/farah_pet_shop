const crypto = require("crypto");

const PROVIDER = (process.env.PAYMENT_PROVIDER || "mock").toLowerCase();
const PRIMARY_BASE_URL = (process.env.BASE_URL || "http://localhost:3000")
  .split(",")[0]
  .trim()
  .replace(/\/+$/, "");
const WEBHOOK_SECRET = process.env.PAYMENT_WEBHOOK_SECRET || "";

const PAYPAL_MODE = (process.env.PAYPAL_MODE || "sandbox").toLowerCase();
const PAYPAL_API_BASE =
  PAYPAL_MODE === "live"
    ? "https://api-m.paypal.com"
    : "https://api-m.sandbox.paypal.com";
const PAYPAL_CLIENT_ID = process.env.PAYPAL_CLIENT_ID || "";
const PAYPAL_CLIENT_SECRET = process.env.PAYPAL_CLIENT_SECRET || "";

async function getPayPalAccessToken() {
  if (!PAYPAL_CLIENT_ID || !PAYPAL_CLIENT_SECRET) {
    throw new Error("Missing PAYPAL_CLIENT_ID or PAYPAL_CLIENT_SECRET.");
  }
  const auth = Buffer.from(
    `${PAYPAL_CLIENT_ID}:${PAYPAL_CLIENT_SECRET}`,
  ).toString("base64");
  const res = await fetch(`${PAYPAL_API_BASE}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(
      data.error_description || "Could not authenticate with PayPal.",
    );
  }
  return data.access_token;
}

/**
 * Create a hosted checkout session for an order.
 * Returns { provider, checkoutUrl, externalRef }.
 */
async function createCheckoutSession(order) {
  if (PROVIDER === "mock") {
    const ref = `mock_${crypto.randomBytes(6).toString("hex")}`;
    return {
      provider: "mock",
      externalRef: ref,
      checkoutUrl: `${PRIMARY_BASE_URL}/?payment=mock&order=${encodeURIComponent(order.id)}&ref=${ref}`,
    };
  }

  if (PROVIDER === "paypal") {
    const token = await getPayPalAccessToken();
    const currency = (order.currency || "ILS").toUpperCase();
    const amountValue = Number(order.total).toFixed(2);
    const returnUrl = `${PRIMARY_BASE_URL}/?payment=paypal&status=return&order=${encodeURIComponent(order.id)}`;
    const cancelUrl = `${PRIMARY_BASE_URL}/?payment=paypal&status=cancel&order=${encodeURIComponent(order.id)}`;

    const res = await fetch(`${PAYPAL_API_BASE}/v2/checkout/orders`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        intent: "CAPTURE",
        purchase_units: [
          {
            reference_id: order.id,
            description: `Farah Pet Shop Order ${order.id}`,
            amount: {
              currency_code: currency,
              value: amountValue,
            },
          },
        ],
        payment_source: {
          paypal: {
            experience_context: {
              brand_name: "Farah",
              landing_page: "GUEST_CHECKOUT",
              user_action: "PAY_NOW",
              shipping_preference: "NO_SHIPPING",
              return_url: returnUrl,
              cancel_url: cancelUrl,
            },
          },
        },
      }),
    });

    const data = await res.json();
    if (!res.ok || !data.id) {
      throw new Error(
        data.message || "Could not create PayPal checkout session.",
      );
    }

    const links = Array.isArray(data.links) ? data.links : [];
    const approveLink =
      links.find((l) => l.rel === "payer-action") ||
      links.find((l) => l.rel === "approve");
    if (!approveLink || !approveLink.href) {
      throw new Error("PayPal did not return a checkout redirect URL.");
    }

    return {
      provider: "paypal",
      externalRef: data.id,
      checkoutUrl: approveLink.href,
    };
  }

  throw new Error(
    `Payment provider "${PROVIDER}" is not wired up yet. Set PAYMENT_PROVIDER=mock or PAYMENT_PROVIDER=paypal.`,
  );
}

/**
 * Capture an approved PayPal order when the customer returns from PayPal.
 */
async function capturePayPalOrder(paypalOrderId) {
  if (!paypalOrderId) {
    throw new Error("PayPal order token is required.");
  }
  const token = await getPayPalAccessToken();
  const res = await fetch(
    `${PAYPAL_API_BASE}/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}/capture`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    },
  );
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.message || "Could not capture PayPal payment.");
  }
  return data;
}

/**
 * Verify the signature or shared secret on an incoming payment webhook.
 * Uses constant-time comparison to avoid timing attacks.
 */
function verifyWebhook(req) {
  if (PROVIDER === "mock") {
    return true;
  }
  if (!WEBHOOK_SECRET) {
    return false;
  }
  const provided = req.headers["x-webhook-secret"] || "";
  if (
    typeof provided !== "string" ||
    provided.length !== WEBHOOK_SECRET.length
  ) {
    return false;
  }
  return crypto.timingSafeEqual(
    Buffer.from(provided, "utf8"),
    Buffer.from(WEBHOOK_SECRET, "utf8"),
  );
}

module.exports = {
  createCheckoutSession,
  capturePayPalOrder,
  verifyWebhook,
  PROVIDER,
};
