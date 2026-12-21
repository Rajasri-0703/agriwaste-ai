import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { createServer as createViteServer } from 'vite';
import { getAiApiKey, identifyAgriculturalWaste } from './src/server/ai.ts';
import {
  clearSessionCookie,
  extractTokenFromRequest,
  hashPassword,
  requireAuth,
  setSessionCookie,
  signToken,
  verifyPassword,
  verifyToken,
  type AuthedRequest,
  type SessionPayload,
  type UserRole,
} from './src/server/auth.ts';
import { db, getActiveWasteTypes, getWasteTypeBySlug } from './src/server/db.ts';
import { parseBase64Image, resolveSafeUploadFile, saveUploadedImage } from './src/server/uploads.ts';

const PORT = Number(process.env.PORT || 3000);
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '12mb' }));

// WebSocket subscription tracking: orderId -> Set<WebSocket>
const orderSubscribers = new Map<number, Set<WebSocket>>();

function subscribeSocketToOrder(ws: WebSocket, orderId: number) {
  let set = orderSubscribers.get(orderId);
  if (!set) {
    set = new Set();
    orderSubscribers.set(orderId, set);
  }
  set.add(ws);
}

function unsubscribeSocketFromAll(ws: WebSocket) {
  for (const [orderId, set] of orderSubscribers.entries()) {
    set.delete(ws);
    if (set.size === 0) {
      orderSubscribers.delete(orderId);
    }
  }
}

function broadcastToOrder(orderId: number, payload: unknown) {
  const set = orderSubscribers.get(orderId);
  if (!set) return;
  const serialized = JSON.stringify(payload);
  for (const client of set) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(serialized);
    }
  }
}

function normalizePhone(raw: string): string {
  return raw.replace(/[\s()-]/g, '').trim();
}

function isValidCoord(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

function getUserProfileBundle(userId: number, role: UserRole) {
  const user = db
    .prepare('SELECT id, role, name, phone, created_at FROM users WHERE id = ?')
    .get(userId) as
    | { id: number; role: UserRole; name: string; phone: string; created_at: string }
    | undefined;
  if (!user) return null;

  if (role === 'farmer') {
    const profile = db
      .prepare('SELECT village, district, state, lat, lng FROM farmer_profiles WHERE user_id = ?')
      .get(userId);
    return { ...user, farmerProfile: profile ?? { village: '', district: '', state: '', lat: null, lng: null } };
  }

  const factory = db
    .prepare(
      'SELECT id, company_name, owner_name, phone, address, district, state, lat, lng, created_at FROM factories WHERE user_id = ?',
    )
    .get(userId) as Record<string, unknown> | undefined;
  if (!factory) return { ...user, factoryProfile: null };
  const acceptedWasteTypes = db
    .prepare(
      `SELECT wt.id, wt.slug, wt.name_en, wt.name_te
       FROM factory_waste_types fwt
       JOIN waste_types wt ON wt.id = fwt.waste_type_id
       WHERE fwt.factory_id = ?`,
    )
    .all(factory.id as number);
  return { ...user, factoryProfile: { ...factory, acceptedWasteTypes } };
}

function getOrderWithDetails(orderId: number) {
  const order = db
    .prepare(
      `SELECT o.*,
              wt.slug AS waste_slug, wt.name_en AS waste_name_en, wt.name_te AS waste_name_te,
              fu.name AS farmer_name, fu.phone AS farmer_phone,
              f.company_name AS factory_name, f.owner_name AS factory_owner_name,
              f.phone AS factory_phone, f.address AS factory_address,
              f.district AS factory_district, f.state AS factory_state,
              f.lat AS factory_lat, f.lng AS factory_lng
       FROM orders o
       JOIN waste_types wt ON wt.id = o.waste_type_id
       JOIN users fu ON fu.id = o.farmer_user_id
       JOIN factories f ON f.id = o.factory_id
       WHERE o.id = ?`,
    )
    .get(orderId) as Record<string, unknown> | undefined;

  if (!order) return null;

  const history = db
    .prepare(
      `SELECT id, status, note, created_at
       FROM order_status_history
       WHERE order_id = ?
       ORDER BY id ASC`,
    )
    .all(orderId);

  const latestLocation = db
    .prepare(
      `SELECT lat, lng, accuracy, recorded_at
       FROM driver_locations
       WHERE order_id = ?
       ORDER BY id DESC
       LIMIT 1`,
    )
    .get(orderId);

  return {
    ...order,
    history,
    latestLocation: latestLocation ?? null,
  };
}

function userCanAccessOrder(auth: SessionPayload, orderId: number): boolean {
  const row = db
    .prepare('SELECT id, farmer_user_id, factory_id FROM orders WHERE id = ?')
    .get(orderId) as
    | { id: number; farmer_user_id: number; factory_id: number }
    | undefined;
  if (!row) return false;

  if (auth.role === 'farmer') {
    return row.farmer_user_id === auth.userId;
  }
  if (auth.role === 'factory') {
    const factory = db.prepare('SELECT id FROM factories WHERE user_id = ?').get(auth.userId) as
      | { id: number }
      | undefined;
    return Boolean(factory && factory.id === row.factory_id);
  }
  return false;
}

// ---------------- HEALTH & CATALOG ----------------

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    aiConfigured: Boolean(getAiApiKey()),
  });
});

app.get('/api/waste-types', (_req, res) => {
  res.json({ wasteTypes: getActiveWasteTypes() });
});

// ---------------- AUTH ROUTES (FARMER & FACTORY ONLY) ----------------

app.post('/api/auth/register', (req, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const role = String(body.role || '') as UserRole;
    const name = String(body.name || '').trim();
    const phone = normalizePhone(String(body.phone || ''));
    const password = String(body.password || '');

    if (!['farmer', 'factory'].includes(role)) {
      res.status(400).json({ error: 'Invalid role selected. Choose Farmer or Factory.' });
      return;
    }
    if (name.length < 2) {
      res.status(400).json({ error: 'Full name must be at least 2 characters.' });
      return;
    }
    if (!/^\+?[0-9]{8,15}$/.test(phone)) {
      res.status(400).json({ error: 'Enter a valid phone number (8-15 digits).' });
      return;
    }
    if (password.length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }

    const existing = db
      .prepare('SELECT id FROM users WHERE phone = ? AND role = ?')
      .get(phone, role) as { id: number } | undefined;
    if (existing) {
      res.status(409).json({ error: 'An account with this phone number already exists for this role.' });
      return;
    }

    if (role === 'factory') {
      const companyName = String(body.companyName || '').trim();
      const ownerName = String(body.ownerName || name).trim();
      const address = String(body.address || '').trim();
      const district = String(body.district || '').trim();
      const state = String(body.state || '').trim();
      const lat = Number(body.lat);
      const lng = Number(body.lng);
      const wasteTypeIds = Array.isArray(body.wasteTypeIds)
        ? body.wasteTypeIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
        : [];

      if (!companyName || !ownerName || !address || !district || !state) {
        res.status(400).json({ error: 'Company name, owner name, address, district, and state are required.' });
        return;
      }
      if (!isValidCoord(lat, lng)) {
        res.status(400).json({ error: 'Please select the factory location pin on the map.' });
        return;
      }
      if (wasteTypeIds.length === 0) {
        res.status(400).json({ error: 'Select at least one agricultural waste type that your factory buys.' });
        return;
      }

      const passwordHash = hashPassword(password);
      db.exec('BEGIN');
      try {
        const userResult = db
          .prepare('INSERT INTO users (role, name, phone, password_hash) VALUES (?, ?, ?, ?)')
          .run('factory', ownerName, phone, passwordHash);
        const userId = Number(userResult.lastInsertRowid);

        const factoryResult = db
          .prepare(
            `INSERT INTO factories (user_id, company_name, owner_name, phone, address, district, state, lat, lng)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(userId, companyName, ownerName, phone, address, district, state, lat, lng);
        const factoryId = Number(factoryResult.lastInsertRowid);

        const insertFwt = db.prepare(
          'INSERT OR IGNORE INTO factory_waste_types (factory_id, waste_type_id) VALUES (?, ?)',
        );
        for (const wtId of wasteTypeIds) {
          insertFwt.run(factoryId, wtId);
        }
        db.exec('COMMIT');

        const token = signToken({ userId, role: 'factory', name: ownerName, phone });
        setSessionCookie(req, res, token);
        res.status(201).json({ token, user: getUserProfileBundle(userId, 'factory') });
        return;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }

    // Farmer registration
    const village = String(body.village || '').trim();
    const district = String(body.district || '').trim();
    const state = String(body.state || '').trim();
    const lat = body.lat !== undefined && body.lat !== null && body.lat !== '' ? Number(body.lat) : null;
    const lng = body.lng !== undefined && body.lng !== null && body.lng !== '' ? Number(body.lng) : null;

    if (lat !== null && lng !== null && !isValidCoord(lat, lng)) {
      res.status(400).json({ error: 'Invalid location coordinates.' });
      return;
    }

    const passwordHash = hashPassword(password);
    db.exec('BEGIN');
    try {
      const userResult = db
        .prepare('INSERT INTO users (role, name, phone, password_hash) VALUES (?, ?, ?, ?)')
        .run('farmer', name, phone, passwordHash);
      const userId = Number(userResult.lastInsertRowid);
      db.prepare(
        'INSERT INTO farmer_profiles (user_id, village, district, state, lat, lng) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(userId, village, district, state, lat, lng);
      db.exec('COMMIT');

      const token = signToken({ userId, role: 'farmer', name, phone });
      setSessionCookie(req, res, token);
      res.status(201).json({ token, user: getUserProfileBundle(userId, 'farmer') });
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } catch (error) {
    console.error('Register error:', error);
    res.status(500).json({ error: 'Registration failed. Please check your details and try again.' });
  }
});

app.post('/api/auth/login', (req, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const role = String(body.role || '') as UserRole;
    const phone = normalizePhone(String(body.phone || ''));
    const password = String(body.password || '');

    if (!['farmer', 'factory'].includes(role)) {
      res.status(400).json({ error: 'Invalid role selected.' });
      return;
    }

    const user = db
      .prepare('SELECT id, role, name, phone, password_hash FROM users WHERE phone = ? AND role = ?')
      .get(phone, role) as
      | { id: number; role: UserRole; name: string; phone: string; password_hash: string }
      | undefined;

    if (!user || !verifyPassword(password, user.password_hash)) {
      res.status(401).json({ error: 'Invalid phone number or password.' });
      return;
    }

    const token = signToken({ userId: user.id, role: user.role, name: user.name, phone: user.phone });
    setSessionCookie(req, res, token);
    res.json({ token, user: getUserProfileBundle(user.id, user.role) });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Login failed.' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  const { token } = extractTokenFromRequest(req);
  if (!token) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  const payload = verifyToken(token);
  if (!payload || !['farmer', 'factory'].includes(payload.role)) {
    res.status(401).json({ error: 'Session expired' });
    return;
  }
  const bundle = getUserProfileBundle(payload.userId, payload.role);
  if (!bundle) {
    res.status(401).json({ error: 'Account not found' });
    return;
  }
  res.json({ token, user: bundle });
});

// ---------------- IMAGE UPLOAD & SECURE SERVING ----------------

app.post('/api/upload-image', requireAuth(['farmer', 'factory']), (req: AuthedRequest, res) => {
  try {
    const { imageData, mimeType } = req.body as { imageData?: string; mimeType?: string };
    if (!imageData || typeof imageData !== 'string') {
      res.status(400).json({ error: 'Image data is required.' });
      return;
    }
    const saved = saveUploadedImage(imageData, mimeType || 'image/jpeg');
    res.json({ imagePath: saved.imagePath });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to store image.';
    res.status(400).json({ error: message });
  }
});

app.get('/api/uploads/:filename', (req, res) => {
  const filePath = resolveSafeUploadFile(req.params.filename);
  if (!filePath) {
    res.status(404).json({ error: 'Image not found' });
    return;
  }
  res.sendFile(filePath);
});

// ---------------- AI WASTE IDENTIFICATION ----------------

app.post('/api/ai/identify', requireAuth(['farmer']), async (req: AuthedRequest, res) => {
  let savedImagePath: string | undefined;
  try {
    const { imageData, mimeType } = req.body as { imageData?: string; mimeType?: string };
    if (!imageData || typeof imageData !== 'string') {
      res.status(400).json({ error: 'Please capture or upload a waste photo first.' });
      return;
    }

    const parsed = parseBase64Image(imageData, mimeType || 'image/jpeg');
    const saved = saveUploadedImage(imageData, parsed.mimeType);
    savedImagePath = saved.imagePath;

    if (!getAiApiKey()) {
      res.status(503).json({
        configured: false,
        imagePath: saved.imagePath,
        error: 'AI service is not configured. Please select the waste type manually.',
      });
      return;
    }

    const result = await identifyAgriculturalWaste(saved.base64, saved.mimeType);
    if (!result.configured) {
      res.status(503).json({
        configured: false,
        imagePath: saved.imagePath,
        error: result.error,
      });
      return;
    }

    res.json({
      ...result,
      imagePath: saved.imagePath,
    });
  } catch (error) {
    console.error('AI identify error:', error);
    const message =
      error instanceof Error ? error.message : 'AI identification failed. Please select the waste type manually.';
    res.status(502).json({
      configured: Boolean(getAiApiKey()),
      imagePath: savedImagePath,
      error: message,
    });
  }
});

// ---------------- FARMER ROUTES ----------------

app.put('/api/farmer/profile', requireAuth(['farmer']), (req: AuthedRequest, res) => {
  try {
    const userId = req.auth!.userId;
    const body = req.body as Record<string, unknown>;
    const name = String(body.name || '').trim();
    const village = String(body.village || '').trim();
    const district = String(body.district || '').trim();
    const state = String(body.state || '').trim();
    const lat = body.lat !== undefined && body.lat !== null && body.lat !== '' ? Number(body.lat) : null;
    const lng = body.lng !== undefined && body.lng !== null && body.lng !== '' ? Number(body.lng) : null;

    if (name.length < 2) {
      res.status(400).json({ error: 'Name must be at least 2 characters.' });
      return;
    }
    if (lat !== null && lng !== null && !isValidCoord(lat, lng)) {
      res.status(400).json({ error: 'Invalid map coordinates.' });
      return;
    }

    db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, userId);
    db.prepare(
      `INSERT INTO farmer_profiles (user_id, village, district, state, lat, lng)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         village = excluded.village,
         district = excluded.district,
         state = excluded.state,
         lat = excluded.lat,
         lng = excluded.lng`,
    ).run(userId, village, district, state, lat, lng);

    res.json({ user: getUserProfileBundle(userId, 'farmer') });
  } catch (error) {
    console.error('Update farmer profile error:', error);
    res.status(500).json({ error: 'Failed to update farmer profile.' });
  }
});

app.get('/api/factories', requireAuth(['farmer']), (req: AuthedRequest, res) => {
  const wasteTypeSlug = String(req.query.wasteTypeSlug || '').trim();

  const rows = wasteTypeSlug
    ? (db
        .prepare(
          `SELECT DISTINCT f.id, f.company_name, f.owner_name, f.phone, f.address, f.district, f.state, f.lat, f.lng, f.created_at
           FROM factories f
           JOIN factory_waste_types fwt ON fwt.factory_id = f.id
           JOIN waste_types wt ON wt.id = fwt.waste_type_id
           WHERE wt.slug = ? AND wt.is_active = 1
           ORDER BY f.created_at DESC`,
        )
        .all(wasteTypeSlug) as Array<Record<string, unknown>>)
    : (db
        .prepare(
          `SELECT f.id, f.company_name, f.owner_name, f.phone, f.address, f.district, f.state, f.lat, f.lng, f.created_at
           FROM factories f
           ORDER BY f.created_at DESC`,
        )
        .all() as Array<Record<string, unknown>>);

  const getWasteTypesForFactory = db.prepare(
    `SELECT wt.id, wt.slug, wt.name_en, wt.name_te
     FROM factory_waste_types fwt
     JOIN waste_types wt ON wt.id = fwt.waste_type_id
     WHERE fwt.factory_id = ?`,
  );

  const factories = rows.map((f) => ({
    ...f,
    acceptedWasteTypes: getWasteTypesForFactory.all(f.id as number),
  }));

  res.json({ factories });
});

app.get('/api/farmer/listings', requireAuth(['farmer']), (req: AuthedRequest, res) => {
  const listings = db
    .prepare(
      `SELECT l.*, wt.slug AS waste_slug, wt.name_en AS waste_name_en, wt.name_te AS waste_name_te
       FROM waste_listings l
       JOIN waste_types wt ON wt.id = l.waste_type_id
       WHERE l.farmer_user_id = ?
       ORDER BY l.id DESC`,
    )
    .all(req.auth!.userId);
  res.json({ listings });
});

app.post('/api/farmer/listings', requireAuth(['farmer']), (req: AuthedRequest, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const wasteTypeSlug = String(body.wasteTypeSlug || '');
    const wasteType = getWasteTypeBySlug(wasteTypeSlug);
    if (!wasteType) {
      res.status(400).json({ error: 'Please select a valid waste type.' });
      return;
    }

    const quantity = Number(body.quantity);
    const unit = String(body.unit || '').trim();
    const expectedPrice = Number(body.expectedPrice);
    const village = String(body.village || '').trim();
    const district = String(body.district || '').trim();
    const state = String(body.state || '').trim();
    const lat = Number(body.lat);
    const lng = Number(body.lng);
    const availabilityDate = String(body.availabilityDate || '').trim();
    const description = String(body.description || '').trim();
    const aiIdentifiedType = String(body.aiIdentifiedType || '').trim();
    const aiVisibleCondition = String(body.aiVisibleCondition || '').trim();
    let imagePath = String(body.imagePath || '').trim();

    if (!imagePath && typeof body.imageData === 'string' && body.imageData.trim()) {
      imagePath = saveUploadedImage(body.imageData).imagePath;
    }
    if (!imagePath || !imagePath.startsWith('/api/uploads/')) {
      res.status(400).json({ error: 'A real waste photo is required.' });
      return;
    }
    if (!Number.isFinite(quantity) || quantity <= 0) {
      res.status(400).json({ error: 'Quantity must be greater than 0.' });
      return;
    }
    if (!['kg', 'quintals', 'tons', 'bundles'].includes(unit)) {
      res.status(400).json({ error: 'Select a valid quantity unit.' });
      return;
    }
    if (!Number.isFinite(expectedPrice) || expectedPrice <= 0) {
      res.status(400).json({ error: 'Enter your expected selling price.' });
      return;
    }
    if (!village || !district || !state || !availabilityDate) {
      res.status(400).json({ error: 'Village, district, state, and availability date are required.' });
      return;
    }
    if (!isValidCoord(lat, lng)) {
      res.status(400).json({ error: 'Please select or capture your pickup GPS location.' });
      return;
    }

    const result = db
      .prepare(
        `INSERT INTO waste_listings (
          farmer_user_id, waste_type_id, image_path, ai_identified_type, ai_visible_condition,
          quantity, unit, expected_price, village, district, state, lat, lng, availability_date, description
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        req.auth!.userId,
        wasteType.id,
        imagePath,
        aiIdentifiedType,
        aiVisibleCondition,
        quantity,
        unit,
        expectedPrice,
        village,
        district,
        state,
        lat,
        lng,
        availabilityDate,
        description,
      );

    const listing = db
      .prepare(
        `SELECT l.*, wt.slug AS waste_slug, wt.name_en AS waste_name_en, wt.name_te AS waste_name_te
         FROM waste_listings l
         JOIN waste_types wt ON wt.id = l.waste_type_id
         WHERE l.id = ?`,
      )
      .get(Number(result.lastInsertRowid));

    res.status(201).json({ listing });
  } catch (error) {
    console.error('Create listing error:', error);
    res.status(500).json({ error: 'Failed to create waste listing.' });
  }
});

app.get('/api/farmer/orders', requireAuth(['farmer']), (req: AuthedRequest, res) => {
  const rows = db
    .prepare('SELECT id FROM orders WHERE farmer_user_id = ? ORDER BY id DESC')
    .all(req.auth!.userId) as Array<{ id: number }>;

  const orders = rows.map((r) => getOrderWithDetails(r.id)).filter(Boolean);
  res.json({ orders });
});

app.post('/api/farmer/orders', requireAuth(['farmer']), (req: AuthedRequest, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const factoryId = Number(body.factoryId);
    const listingId = body.listingId ? Number(body.listingId) : null;
    const wasteTypeSlug = String(body.wasteTypeSlug || '');
    const wasteType = getWasteTypeBySlug(wasteTypeSlug);

    if (!wasteType) {
      res.status(400).json({ error: 'Select a valid waste type.' });
      return;
    }

    const factory = db.prepare('SELECT id FROM factories WHERE id = ?').get(factoryId) as
      | { id: number }
      | undefined;
    if (!factory) {
      res.status(404).json({ error: 'Selected factory was not found.' });
      return;
    }

    const acceptsWaste = db
      .prepare('SELECT 1 FROM factory_waste_types WHERE factory_id = ? AND waste_type_id = ?')
      .get(factoryId, wasteType.id);
    if (!acceptsWaste) {
      res.status(400).json({ error: 'Selected factory does not buy this waste type.' });
      return;
    }

    const quantity = Number(body.quantity);
    const unit = String(body.unit || '').trim();
    const farmerPrice = Number(body.farmerPrice);
    const village = String(body.village || '').trim();
    const district = String(body.district || '').trim();
    const state = String(body.state || '').trim();
    const pickupLat = Number(body.pickupLat);
    const pickupLng = Number(body.pickupLng);
    const availabilityDate = String(body.availabilityDate || '').trim();
    const description = String(body.description || '').trim();
    const aiVisibleCondition = String(body.aiVisibleCondition || '').trim();
    let imagePath = String(body.imagePath || '').trim();

    if (!imagePath && typeof body.imageData === 'string' && body.imageData.trim()) {
      imagePath = saveUploadedImage(body.imageData).imagePath;
    }
    if (!imagePath || !imagePath.startsWith('/api/uploads/')) {
      res.status(400).json({ error: 'Please capture or upload a waste photo.' });
      return;
    }
    if (!Number.isFinite(quantity) || quantity <= 0) {
      res.status(400).json({ error: 'Quantity must be greater than 0.' });
      return;
    }
    if (!['kg', 'quintals', 'tons', 'bundles'].includes(unit)) {
      res.status(400).json({ error: 'Select a valid quantity unit.' });
      return;
    }
    if (!Number.isFinite(farmerPrice) || farmerPrice <= 0) {
      res.status(400).json({ error: 'Please enter your own selling price.' });
      return;
    }
    if (!village || !district || !state || !availabilityDate) {
      res.status(400).json({ error: 'Village, district, state, and availability date are required.' });
      return;
    }
    if (!isValidCoord(pickupLat, pickupLng)) {
      res.status(400).json({ error: 'Please set a valid pickup GPS location on the map.' });
      return;
    }

    db.exec('BEGIN');
    try {
      const insertOrder = db
        .prepare(
          `INSERT INTO orders (
            listing_id, farmer_user_id, factory_id, waste_type_id, image_path, ai_visible_condition,
            quantity, unit, farmer_price, village, district, state, pickup_lat, pickup_lng,
            availability_date, description, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'created')`,
        )
        .run(
          listingId,
          req.auth!.userId,
          factoryId,
          wasteType.id,
          imagePath,
          aiVisibleCondition,
          quantity,
          unit,
          farmerPrice,
          village,
          district,
          state,
          pickupLat,
          pickupLng,
          availabilityDate,
          description,
        );

      const orderId = Number(insertOrder.lastInsertRowid);
      db.prepare(
        `INSERT INTO order_status_history (order_id, status, changed_by_user_id, note)
         VALUES (?, 'created', ?, 'Order submitted by farmer with farmer-set price')`,
      ).run(orderId, req.auth!.userId);

      if (listingId) {
        db.prepare(
          `UPDATE waste_listings SET status = 'ordered' WHERE id = ? AND farmer_user_id = ?`,
        ).run(listingId, req.auth!.userId);
      }

      db.exec('COMMIT');
      res.status(201).json({ order: getOrderWithDetails(orderId) });
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } catch (error) {
    console.error('Create order error:', error);
    res.status(500).json({ error: 'Failed to submit order.' });
  }
});

app.post('/api/orders/:id/farmer-confirm', requireAuth(['farmer']), (req: AuthedRequest, res) => {
  const orderId = Number(req.params.id);
  const order = db
    .prepare('SELECT id, farmer_user_id, status, farmer_confirmed, factory_confirmed FROM orders WHERE id = ?')
    .get(orderId) as
    | {
        id: number;
        farmer_user_id: number;
        status: string;
        farmer_confirmed: number;
        factory_confirmed: number;
      }
    | undefined;

  if (!order || order.farmer_user_id !== req.auth!.userId) {
    res.status(404).json({ error: 'Order not found.' });
    return;
  }
  if (order.status !== 'picked_up') {
    res.status(400).json({ error: 'Order can only be confirmed after pickup is marked Picked Up.' });
    return;
  }

  const nextStatus = order.factory_confirmed === 1 ? 'completed' : 'picked_up';
  db.exec('BEGIN');
  try {
    db.prepare(
      `UPDATE orders SET farmer_confirmed = 1, status = ?, updated_at = datetime('now') WHERE id = ?`,
    ).run(nextStatus, orderId);
    db.prepare(
      `INSERT INTO order_status_history (order_id, status, changed_by_user_id, note)
       VALUES (?, ?, ?, ?)`,
    ).run(
      orderId,
      nextStatus === 'completed' ? 'completed' : 'farmer_confirmed',
      req.auth!.userId,
      nextStatus === 'completed'
        ? 'Sale completed after both farmer and factory confirmed'
        : 'Farmer confirmed waste pickup',
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const updated = getOrderWithDetails(orderId);
  broadcastToOrder(orderId, { type: 'order:status', orderId, order: updated });
  res.json({ order: updated });
});

// ---------------- FACTORY ROUTES (INCLUDING PICKUP DISPATCH & LIVE GPS TRACKING) ----------------

app.get('/api/factory/profile', requireAuth(['factory']), (req: AuthedRequest, res) => {
  res.json({ user: getUserProfileBundle(req.auth!.userId, 'factory') });
});

app.put('/api/factory/profile', requireAuth(['factory']), (req: AuthedRequest, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const companyName = String(body.companyName || '').trim();
    const ownerName = String(body.ownerName || '').trim();
    const phone = normalizePhone(String(body.phone || ''));
    const address = String(body.address || '').trim();
    const district = String(body.district || '').trim();
    const state = String(body.state || '').trim();
    const lat = Number(body.lat);
    const lng = Number(body.lng);
    const wasteTypeIds = Array.isArray(body.wasteTypeIds)
      ? body.wasteTypeIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
      : [];

    if (!companyName || !ownerName || !address || !district || !state || !/^\+?[0-9]{8,15}$/.test(phone)) {
      res.status(400).json({ error: 'All company contact and address fields are required.' });
      return;
    }
    if (!isValidCoord(lat, lng)) {
      res.status(400).json({ error: 'Valid factory map coordinates are required.' });
      return;
    }
    if (wasteTypeIds.length === 0) {
      res.status(400).json({ error: 'Select at least one waste type.' });
      return;
    }

    const factory = db.prepare('SELECT id FROM factories WHERE user_id = ?').get(req.auth!.userId) as
      | { id: number }
      | undefined;
    if (!factory) {
      res.status(404).json({ error: 'Factory profile not found.' });
      return;
    }

    db.exec('BEGIN');
    try {
      db.prepare('UPDATE users SET name = ? WHERE id = ?').run(ownerName, req.auth!.userId);
      db.prepare(
        `UPDATE factories
         SET company_name = ?, owner_name = ?, phone = ?, address = ?, district = ?, state = ?, lat = ?, lng = ?
         WHERE id = ?`,
      ).run(companyName, ownerName, phone, address, district, state, lat, lng, factory.id);
      db.prepare('DELETE FROM factory_waste_types WHERE factory_id = ?').run(factory.id);
      const ins = db.prepare(
        'INSERT OR IGNORE INTO factory_waste_types (factory_id, waste_type_id) VALUES (?, ?)',
      );
      for (const wtId of wasteTypeIds) {
        ins.run(factory.id, wtId);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    res.json({ user: getUserProfileBundle(req.auth!.userId, 'factory') });
  } catch (error) {
    console.error('Update factory profile error:', error);
    res.status(500).json({ error: 'Failed to update factory profile.' });
  }
});

app.get('/api/factory/orders', requireAuth(['factory']), (req: AuthedRequest, res) => {
  const factory = db.prepare('SELECT id FROM factories WHERE user_id = ?').get(req.auth!.userId) as
    | { id: number }
    | undefined;
  if (!factory) {
    res.status(404).json({ error: 'Factory profile not found.' });
    return;
  }

  const rows = db.prepare('SELECT id FROM orders WHERE factory_id = ? ORDER BY id DESC').all(factory.id) as Array<{
    id: number;
  }>;
  const orders = rows.map((r) => getOrderWithDetails(r.id)).filter(Boolean);
  res.json({ orders });
});

app.post('/api/orders/:id/accept', requireAuth(['factory']), (req: AuthedRequest, res) => {
  const orderId = Number(req.params.id);
  const factory = db.prepare('SELECT id FROM factories WHERE user_id = ?').get(req.auth!.userId) as
    | { id: number }
    | undefined;
  const order = db.prepare('SELECT id, factory_id, status FROM orders WHERE id = ?').get(orderId) as
    | { id: number; factory_id: number; status: string }
    | undefined;

  if (!factory || !order || order.factory_id !== factory.id) {
    res.status(404).json({ error: 'Order not found.' });
    return;
  }
  if (order.status !== 'created') {
    res.status(400).json({ error: 'Only newly created orders can be accepted.' });
    return;
  }

  db.exec('BEGIN');
  try {
    db.prepare(`UPDATE orders SET status = 'accepted', updated_at = datetime('now') WHERE id = ?`).run(orderId);
    db.prepare(
      `INSERT INTO order_status_history (order_id, status, changed_by_user_id, note)
       VALUES (?, 'accepted', ?, 'Order accepted by factory')`,
    ).run(orderId, req.auth!.userId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const updated = getOrderWithDetails(orderId);
  broadcastToOrder(orderId, { type: 'order:status', orderId, order: updated });
  res.json({ order: updated });
});

app.post('/api/orders/:id/reject', requireAuth(['factory']), (req: AuthedRequest, res) => {
  const orderId = Number(req.params.id);
  const reason = String((req.body as { reason?: string }).reason || 'Rejected by factory').trim();
  const factory = db.prepare('SELECT id FROM factories WHERE user_id = ?').get(req.auth!.userId) as
    | { id: number }
    | undefined;
  const order = db.prepare('SELECT id, factory_id, status FROM orders WHERE id = ?').get(orderId) as
    | { id: number; factory_id: number; status: string }
    | undefined;

  if (!factory || !order || order.factory_id !== factory.id) {
    res.status(404).json({ error: 'Order not found.' });
    return;
  }
  if (!['created', 'accepted'].includes(order.status)) {
    res.status(400).json({ error: 'Order cannot be rejected at this stage.' });
    return;
  }

  db.exec('BEGIN');
  try {
    db.prepare(`UPDATE orders SET status = 'rejected', updated_at = datetime('now') WHERE id = ?`).run(orderId);
    db.prepare(
      `INSERT INTO order_status_history (order_id, status, changed_by_user_id, note)
       VALUES (?, 'rejected', ?, ?)`,
    ).run(orderId, req.auth!.userId, reason);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const updated = getOrderWithDetails(orderId);
  broadcastToOrder(orderId, { type: 'order:status', orderId, order: updated });
  res.json({ order: updated });
});

const PICKUP_STATUS_TRANSITIONS: Record<string, string[]> = {
  accepted: ['on_the_way'],
  on_the_way: ['arrived', 'picked_up'],
  arrived: ['picked_up'],
};

app.post('/api/factory/orders/:id/status', requireAuth(['factory']), (req: AuthedRequest, res) => {
  const orderId = Number(req.params.id);
  const body = req.body as { status?: string; pickupNote?: string };
  const nextStatus = String(body.status || '');
  const pickupNote = body.pickupNote !== undefined ? String(body.pickupNote).trim() : undefined;

  const factory = db.prepare('SELECT id FROM factories WHERE user_id = ?').get(req.auth!.userId) as
    | { id: number }
    | undefined;
  const order = db.prepare('SELECT id, factory_id, status FROM orders WHERE id = ?').get(orderId) as
    | { id: number; factory_id: number; status: string }
    | undefined;

  if (!factory || !order || order.factory_id !== factory.id) {
    res.status(404).json({ error: 'Order not found.' });
    return;
  }

  const allowed = PICKUP_STATUS_TRANSITIONS[order.status] || [];
  if (!allowed.includes(nextStatus)) {
    res.status(400).json({ error: `Cannot change status from ${order.status} to ${nextStatus}.` });
    return;
  }

  db.exec('BEGIN');
  try {
    if (pickupNote !== undefined) {
      db.prepare(
        `UPDATE orders SET status = ?, pickup_note = ?, updated_at = datetime('now') WHERE id = ?`,
      ).run(nextStatus, pickupNote, orderId);
    } else {
      db.prepare(`UPDATE orders SET status = ?, updated_at = datetime('now') WHERE id = ?`).run(
        nextStatus,
        orderId,
      );
    }
    db.prepare(
      `INSERT INTO order_status_history (order_id, status, changed_by_user_id, note)
       VALUES (?, ?, ?, ?)`,
    ).run(
      orderId,
      nextStatus,
      req.auth!.userId,
      pickupNote ? `Pickup status: ${nextStatus} (${pickupNote})` : `Pickup status updated to ${nextStatus}`,
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const updated = getOrderWithDetails(orderId);
  broadcastToOrder(orderId, { type: 'order:status', orderId, order: updated });
  res.json({ order: updated });
});

function recordPickupGpsUpdate(
  actorUserId: number,
  actorRole: UserRole,
  orderId: number,
  lat: number,
  lng: number,
  accuracy: number | null,
) {
  if (!isValidCoord(lat, lng)) {
    throw new Error('Invalid GPS coordinates.');
  }

  const order = db.prepare('SELECT id, factory_id, farmer_user_id, status FROM orders WHERE id = ?').get(orderId) as
    | { id: number; factory_id: number; farmer_user_id: number; status: string }
    | undefined;

  if (!order) {
    throw new Error('Order not found.');
  }

  if (actorRole === 'factory') {
    const factory = db.prepare('SELECT id FROM factories WHERE user_id = ?').get(actorUserId) as
      | { id: number }
      | undefined;
    if (!factory || factory.id !== order.factory_id) {
      throw new Error('Access denied to this order.');
    }
  } else {
    throw new Error('Only the pickup factory can broadcast live vehicle GPS.');
  }

  if (!['accepted', 'on_the_way', 'arrived'].includes(order.status)) {
    throw new Error('Live GPS tracking is only active while pickup is in progress.');
  }

  const recordedAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO driver_locations (order_id, driver_id, lat, lng, accuracy, recorded_at)
     VALUES (?, NULL, ?, ?, ?, ?)`,
  ).run(orderId, lat, lng, accuracy, recordedAt);

  const locationPayload = { lat, lng, accuracy, recorded_at: recordedAt };
  broadcastToOrder(orderId, {
    type: 'tracking:update',
    orderId,
    status: order.status,
    location: locationPayload,
  });

  return locationPayload;
}

app.post('/api/factory/orders/:id/location', requireAuth(['factory']), (req: AuthedRequest, res) => {
  try {
    const orderId = Number(req.params.id);
    const body = req.body as { lat?: number; lng?: number; accuracy?: number };
    const lat = Number(body.lat);
    const lng = Number(body.lng);
    const accuracy = body.accuracy !== undefined && body.accuracy !== null ? Number(body.accuracy) : null;

    const location = recordPickupGpsUpdate(req.auth!.userId, req.auth!.role, orderId, lat, lng, accuracy);
    res.json({ ok: true, location });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to record GPS location.';
    res.status(400).json({ error: message });
  }
});

app.post('/api/orders/:id/factory-confirm', requireAuth(['factory']), (req: AuthedRequest, res) => {
  const orderId = Number(req.params.id);
  const factory = db.prepare('SELECT id FROM factories WHERE user_id = ?').get(req.auth!.userId) as
    | { id: number }
    | undefined;
  const order = db
    .prepare('SELECT id, factory_id, status, farmer_confirmed, factory_confirmed FROM orders WHERE id = ?')
    .get(orderId) as
    | {
        id: number;
        factory_id: number;
        status: string;
        farmer_confirmed: number;
        factory_confirmed: number;
      }
    | undefined;

  if (!factory || !order || order.factory_id !== factory.id) {
    res.status(404).json({ error: 'Order not found.' });
    return;
  }
  if (order.status !== 'picked_up') {
    res.status(400).json({ error: 'Factory can confirm only after marking the load Picked Up.' });
    return;
  }

  const nextStatus = order.farmer_confirmed === 1 ? 'completed' : 'picked_up';
  db.exec('BEGIN');
  try {
    db.prepare(
      `UPDATE orders SET factory_confirmed = 1, status = ?, updated_at = datetime('now') WHERE id = ?`,
    ).run(nextStatus, orderId);
    db.prepare(
      `INSERT INTO order_status_history (order_id, status, changed_by_user_id, note)
       VALUES (?, ?, ?, ?)`,
    ).run(
      orderId,
      nextStatus === 'completed' ? 'completed' : 'factory_confirmed',
      req.auth!.userId,
      nextStatus === 'completed'
        ? 'Sale completed after both farmer and factory confirmed'
        : 'Factory confirmed waste receipt',
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const updated = getOrderWithDetails(orderId);
  broadcastToOrder(orderId, { type: 'order:status', orderId, order: updated });
  res.json({ order: updated });
});

// ---------------- SHARED ORDER TRACKING ROUTE ----------------

app.get('/api/orders/:id/tracking', requireAuth(), (req: AuthedRequest, res) => {
  const orderId = Number(req.params.id);
  if (!userCanAccessOrder(req.auth!, orderId)) {
    res.status(403).json({ error: 'Access denied to this order.' });
    return;
  }

  const order = getOrderWithDetails(orderId);
  if (!order) {
    res.status(404).json({ error: 'Order not found.' });
    return;
  }

  const trail = db
    .prepare(
      `SELECT lat, lng, accuracy, recorded_at
       FROM driver_locations
       WHERE order_id = ?
       ORDER BY id ASC`,
    )
    .all(orderId);

  res.json({ order, trail });
});

// ---------------- HTTP + WEBSOCKET + VITE SERVER ----------------

async function startServer() {
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws, req) => {
    let session: SessionPayload | null = null;

    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const tokenParam = url.searchParams.get('token');
      if (tokenParam) {
        session = verifyToken(tokenParam);
      }
    } catch {
      session = null;
    }

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          token?: string;
          orderId?: number;
          lat?: number;
          lng?: number;
          accuracy?: number;
        };

        if (msg.type === 'auth' && msg.token) {
          session = verifyToken(msg.token);
          ws.send(JSON.stringify({ type: 'auth:ack', authenticated: Boolean(session) }));
          return;
        }

        if (!session) {
          ws.send(JSON.stringify({ type: 'error', error: 'Unauthorized WebSocket message' }));
          return;
        }

        if (msg.type === 'subscribe' && typeof msg.orderId === 'number') {
          if (userCanAccessOrder(session, msg.orderId)) {
            subscribeSocketToOrder(ws, msg.orderId);
            ws.send(JSON.stringify({ type: 'subscribed', orderId: msg.orderId }));
          } else {
            ws.send(JSON.stringify({ type: 'error', error: 'Access denied for order subscription' }));
          }
          return;
        }

        if (
          msg.type === 'pickup:location' &&
          session.role === 'factory' &&
          typeof msg.orderId === 'number' &&
          typeof msg.lat === 'number' &&
          typeof msg.lng === 'number'
        ) {
          const location = recordPickupGpsUpdate(
            session.userId,
            session.role,
            msg.orderId,
            msg.lat,
            msg.lng,
            typeof msg.accuracy === 'number' ? msg.accuracy : null,
          );
          ws.send(JSON.stringify({ type: 'location:ack', orderId: msg.orderId, location }));
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Invalid WebSocket message';
        ws.send(JSON.stringify({ type: 'error', error: message }));
      }
    });

    ws.on('close', () => {
      unsubscribeSocketFromAll(ws);
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`AgriWaste AI server running at http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start AgriWaste AI server:', err);
  process.exit(1);
});
