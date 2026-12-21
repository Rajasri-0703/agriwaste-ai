import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dataDir = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, 'agriwaste.db');
export const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    role TEXT NOT NULL CHECK(role IN ('farmer', 'factory', 'driver')),
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(phone, role)
  );

  CREATE TABLE IF NOT EXISTS farmer_profiles (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    village TEXT NOT NULL DEFAULT '',
    district TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT '',
    lat REAL,
    lng REAL
  );

  CREATE TABLE IF NOT EXISTS factories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    company_name TEXT NOT NULL,
    owner_name TEXT NOT NULL,
    phone TEXT NOT NULL,
    address TEXT NOT NULL,
    district TEXT NOT NULL,
    state TEXT NOT NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS waste_types (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    name_en TEXT NOT NULL,
    name_te TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS factory_waste_types (
    factory_id INTEGER NOT NULL REFERENCES factories(id) ON DELETE CASCADE,
    waste_type_id INTEGER NOT NULL REFERENCES waste_types(id) ON DELETE CASCADE,
    PRIMARY KEY (factory_id, waste_type_id)
  );

  CREATE TABLE IF NOT EXISTS drivers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    factory_id INTEGER REFERENCES factories(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    vehicle_number TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS waste_listings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    farmer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    waste_type_id INTEGER NOT NULL REFERENCES waste_types(id),
    image_path TEXT NOT NULL,
    ai_identified_type TEXT NOT NULL DEFAULT '',
    ai_visible_condition TEXT NOT NULL DEFAULT '',
    quantity REAL NOT NULL,
    unit TEXT NOT NULL,
    expected_price REAL NOT NULL,
    village TEXT NOT NULL,
    district TEXT NOT NULL,
    state TEXT NOT NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    availability_date TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'ordered', 'closed')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    listing_id INTEGER REFERENCES waste_listings(id) ON DELETE SET NULL,
    farmer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    factory_id INTEGER NOT NULL REFERENCES factories(id) ON DELETE CASCADE,
    driver_id INTEGER REFERENCES drivers(id) ON DELETE SET NULL,
    waste_type_id INTEGER NOT NULL REFERENCES waste_types(id),
    image_path TEXT NOT NULL,
    ai_visible_condition TEXT NOT NULL DEFAULT '',
    quantity REAL NOT NULL,
    unit TEXT NOT NULL,
    farmer_price REAL NOT NULL,
    village TEXT NOT NULL,
    district TEXT NOT NULL,
    state TEXT NOT NULL,
    pickup_lat REAL NOT NULL,
    pickup_lng REAL NOT NULL,
    availability_date TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    pickup_note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'created' CHECK(status IN (
      'created', 'accepted', 'rejected', 'driver_assigned',
      'on_the_way', 'arrived', 'picked_up', 'completed', 'cancelled'
    )),
    farmer_confirmed INTEGER NOT NULL DEFAULT 0,
    factory_confirmed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS order_status_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    changed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS driver_locations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    driver_id INTEGER REFERENCES drivers(id) ON DELETE SET NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    accuracy REAL,
    recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Safe migration for existing databases created before pickup_note was added
const orderCols = db.prepare(`PRAGMA table_info(orders)`).all() as Array<{ name: string }>;
if (!orderCols.some((c) => c.name === 'pickup_note')) {
  db.exec(`ALTER TABLE orders ADD COLUMN pickup_note TEXT NOT NULL DEFAULT '';`);
}

// Safe migration if driver_locations.driver_id was previously NOT NULL
const locCols = db.prepare(`PRAGMA table_info(driver_locations)`).all() as Array<{
  name: string;
  notnull: number;
}>;
const drvIdCol = locCols.find((c) => c.name === 'driver_id');
if (drvIdCol && drvIdCol.notnull === 1) {
  db.exec(`
    PRAGMA foreign_keys = OFF;
    CREATE TABLE driver_locations_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      driver_id INTEGER REFERENCES drivers(id) ON DELETE SET NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      accuracy REAL,
      recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO driver_locations_new (id, order_id, driver_id, lat, lng, accuracy, recorded_at)
      SELECT id, order_id, driver_id, lat, lng, accuracy, recorded_at FROM driver_locations;
    DROP TABLE driver_locations;
    ALTER TABLE driver_locations_new RENAME TO driver_locations;
    PRAGMA foreign_keys = ON;
  `);
}

// Reference catalog of agricultural waste types (initial focus: Paddy Straw; extensible for other crops).
const initialWasteTypes = [
  { slug: 'paddy_straw', name_en: 'Paddy Straw', name_te: 'వరి గడ్డి' },
  { slug: 'wheat_straw', name_en: 'Wheat Straw', name_te: 'గోధుమ గడ్డి' },
  { slug: 'sugarcane_trash', name_en: 'Sugarcane Trash', name_te: 'చెరకు ఆకు వ్యర్థం' },
  { slug: 'cotton_stalks', name_en: 'Cotton Stalks', name_te: 'పత్తి కట్టెలు' },
  { slug: 'maize_stover', name_en: 'Maize Stover', name_te: 'మొక్కజొన్న చొప్ప' },
];

const insertWasteType = db.prepare(`
  INSERT OR IGNORE INTO waste_types (slug, name_en, name_te, is_active)
  VALUES (?, ?, ?, 1)
`);

for (const wt of initialWasteTypes) {
  insertWasteType.run(wt.slug, wt.name_en, wt.name_te);
}

export interface WasteTypeRow {
  id: number;
  slug: string;
  name_en: string;
  name_te: string;
  is_active: number;
}

export function getActiveWasteTypes(): WasteTypeRow[] {
  return db
    .prepare('SELECT id, slug, name_en, name_te, is_active FROM waste_types WHERE is_active = 1 ORDER BY id ASC')
    .all() as unknown as WasteTypeRow[];
}

export function getWasteTypeBySlug(slug: string): WasteTypeRow | undefined {
  return db
    .prepare('SELECT id, slug, name_en, name_te, is_active FROM waste_types WHERE slug = ? AND is_active = 1')
    .get(slug) as unknown as WasteTypeRow | undefined;
}
