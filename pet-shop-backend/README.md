# Nook & Paw — Node.js Backend

Minimal, zero-bloat **Node.js + Express** backend for the Nook & Paw pet shop. Uses atomic JSON file storage (`data/store.json`) so there are **no native build dependencies or external database setup** required to run locally.

## Quick Start

```bash
npm install
cp .env.example .env
# Edit .env and set a strong ADMIN_TOKEN
npm start
```

Open `http://localhost:3000` to view the storefront (served from `public/index.html`).

## API Endpoints

### Public Storefront
| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Server status, currency, and active payment provider |
| `GET` | `/api/items` | List items (supports `?pet=`, `?type=`, `?featured=true`, `?q=`) |
| `GET` | `/api/items/:id` | Get a single item |
| `POST` | `/api/orders` | Create a pickup or card order (total calculated server-side) |
| `POST` | `/api/payments/webhook` | Payment gateway callback to mark orders `paid` |

### Admin (requires header `x-admin-token: <ADMIN_TOKEN>`)
| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/api/upload` | Upload product image (`multipart/form-data`, field `image`) |
| `POST` | `/api/items` | Add a new item |
| `PUT` | `/api/items/:id` | Edit item name, price, image, stock, or featured flag |
| `DELETE` | `/api/items/:id` | Remove an item |
| `POST` | `/api/admin/reset-items` | Reset catalog back to `data/seed.json` |
| `GET` | `/api/orders` | View all customer orders |
| `PATCH` | `/api/orders/:id/status` | Update order status (`pending_pickup`, `paid`, `ready`, `completed`, `cancelled`) |

## Connecting Online Payments

1. Keep `PAYMENT_PROVIDER=mock` while testing order creation locally.
2. Once approved by an Israeli gateway (**PayPlus**, **Tranzila**, **Cardcom**, or **Meshulam / Grow**), add your API keys to `.env` and implement the single `fetch()` call inside `lib/payments.js`.
3. Point the gateway's webhook URL to `https://your-domain.com/api/payments/webhook` with your `PAYMENT_WEBHOOK_SECRET`.

## Example Admin Request

```bash
curl -X POST http://localhost:3000/api/items \
  -H "Content-Type: application/json" \
  -H "x-admin-token: change-me-to-a-strong-secret" \
  -d '{
    "name": "Natural Catnip Mouse",
    "pet": "Cats",
    "type": "Toys",
    "price": 19.90,
    "size": "1 unit",
    "short": "Soft organic linen mouse filled with catnip."
  }'
```
