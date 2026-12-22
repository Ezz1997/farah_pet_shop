const fs = require("fs");
const path = require("path");

// When STORAGE_DIR is set (e.g. /var/data on Render persistent disk),
// store.json lives on the persistent disk while seed.json stays in the repo.
const STORAGE_ROOT = process.env.STORAGE_DIR
  ? path.resolve(process.env.STORAGE_DIR)
  : path.join(__dirname, "..");
const DATA_DIR = path.join(STORAGE_ROOT, "data");
const STORE_PATH = path.join(DATA_DIR, "store.json");
const SEED_PATH = path.join(__dirname, "..", "data", "seed.json");

function ensureStore() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(STORE_PATH)) {
    const seedItems = fs.existsSync(SEED_PATH)
      ? JSON.parse(fs.readFileSync(SEED_PATH, "utf8"))
      : [];
    writeStore({ items: seedItems, orders: [] });
  }
}

function readStore() {
  ensureStore();
  const raw = fs.readFileSync(STORE_PATH, "utf8");
  return JSON.parse(raw);
}

// Atomic write (temp file + rename) prevents corruption if the process restarts mid-write.
function writeStore(data) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tmpPath = `${STORE_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmpPath, STORE_PATH);
}

module.exports = {
  readStore,
  writeStore,
  STORE_PATH,
  SEED_PATH,
};
