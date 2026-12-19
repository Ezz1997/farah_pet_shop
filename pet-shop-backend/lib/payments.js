const crypto = require('crypto');

const PROVIDER = (process.env.PAYMENT_PROVIDER || 'mock').toLowerCase();
const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';
const WEBHOOK_SECRET = process.env.PAYMENT_WEBHOOK_SECRET || '';

/**
 * Create a hosted checkout session for an order.
 * Returns { provider, checkoutUrl, externalRef }.
 *
 * When moving to production in Israel, replace the TODO block for your chosen
 * gateway (PayPlus, Tranzila, Cardcom, or Meshulam / Grow) with a fetch() call
 * to their hosted payment page API.
 */
async function createCheckoutSession(order) {
  if (PROVIDER === 'mock') {
    const ref = `mock_${crypto.randomBytes(6).toString('hex')}`;
    return {
      provider: 'mock',
      externalRef: ref,
      checkoutUrl: `${BASE_URL}/?payment=mock&order=${encodeURIComponent(order.id)}&ref=${ref}`
    };
  }

  // Example placeholder for Israeli hosted checkout providers:
  // - PayPlus:  POST https://restapidev.payplus.co.il/api/v1.0/PaymentPages/generateLink
  // - Tranzila: Hosted iframe / handshake API using terminal_name & TranzilaPW
  // - Cardcom:  POST https://secure.cardcom.solutions/api/v11/LowProfile/Create
  // - Meshulam: POST https://sandbox.meshulam.co.il/api/light/server/1.0/createPaymentProcess
  //
  // Keep API keys in .env — never send them to the browser!
  throw new Error(
    `Payment provider "${PROVIDER}" is not wired up yet. Set PAYMENT_PROVIDER=mock for local testing or add the API call in lib/payments.js.`
  );
}

/**
 * Verify the signature or shared secret on an incoming payment webhook.
 * Uses constant-time comparison to avoid timing attacks.
 */
function verifyWebhook(req) {
  if (PROVIDER === 'mock') {
    return true;
  }
  if (!WEBHOOK_SECRET) {
    return false;
  }
  const provided = req.headers['x-webhook-secret'] || '';
  if (typeof provided !== 'string' || provided.length !== WEBHOOK_SECRET.length) {
    return false;
  }
  return crypto.timingSafeEqual(
    Buffer.from(provided, 'utf8'),
    Buffer.from(WEBHOOK_SECRET, 'utf8')
  );
}

module.exports = {
  createCheckoutSession,
  verifyWebhook,
  PROVIDER
};
