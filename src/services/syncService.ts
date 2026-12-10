import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Network from 'expo-network';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { AppState } from 'react-native';
import { getDb, setDatabaseAccount } from '@/database/db';
import { useAppStore } from '@/store/appStore';

const API_URL_KEY = 'stock.apiUrl';
const TOKEN_KEY = 'stock.accessToken';
const LAST_SYNC_KEY = 'stock.lastSyncAt';
const LAST_PULL_KEY = 'stock.lastPullAt';
const DEVICE_ID_KEY = 'stock.deviceId';
const PROFILE_KEY = 'stock.backendProfile';
const DEFAULT_API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://10.0.2.2:8000';
let running = false;

function accountKey(key: string): string {
  return `${key}.${useAppStore.getState().backendUserId ?? 'guest'}`;
}

export type SyncSummary = {
  queued: number;
  processing: number;
  failed: number;
  conflict: number;
  synced: number;
  lastSyncAt: string | null;
};

export async function getApiUrl(): Promise<string> {
  return (await AsyncStorage.getItem(API_URL_KEY)) ?? DEFAULT_API_URL;
}

export async function saveApiUrl(value: string): Promise<string> {
  const clean = value.trim().replace(/\/+$/, '');
  const parsed = new URL(clean);
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('API adresi http veya https ile başlamalıdır.');
  await AsyncStorage.setItem(API_URL_KEY, clean);
  return clean;
}

export async function hasSyncToken(): Promise<boolean> {
  return Boolean(await SecureStore.getItemAsync(TOKEN_KEY));
}

export async function loginToBackend(username: string, password: string): Promise<void> {
  const apiUrl = await getApiUrl();
  const response = await fetch(apiUrl + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: username.trim(), password }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || typeof body.access_token !== 'string') {
    throw new Error(body.detail ?? 'Sunucu girişi başarısız oldu.');
  }
  const profileResponse = await fetch(apiUrl + '/api/auth/me', { headers: { Authorization: 'Bearer ' + body.access_token } });
  const profile = await profileResponse.json().catch(() => ({}));
  if (!profileResponse.ok || typeof profile.id !== 'string' || !['admin', 'manager', 'staff'].includes(profile.role)) {
    throw new Error(profile.detail ?? 'Hesap profili doğrulanamadı.');
  }
  await setDatabaseAccount(profile.id);
  useAppStore.getState().setIdentity({ id: profile.id, username: profile.username, role: profile.role });
  await AsyncStorage.setItem(PROFILE_KEY, JSON.stringify({ id: profile.id, username: profile.username, role: profile.role }));
  await SecureStore.setItemAsync(TOKEN_KEY, body.access_token);
}

export async function logoutFromBackend(): Promise<void> {
  await SecureStore.deleteItemAsync(TOKEN_KEY);
  await AsyncStorage.removeItem(PROFILE_KEY);
  await setDatabaseAccount(null);
  useAppStore.getState().setIdentity(null);
}

async function restoreBackendIdentity(): Promise<void> {
  const cachedProfile = await AsyncStorage.getItem(PROFILE_KEY);
  if (cachedProfile) {
    try {
      const profile = JSON.parse(cachedProfile);
      if (typeof profile.id === 'string' && typeof profile.username === 'string' && ['admin', 'manager', 'staff'].includes(profile.role)) {
        useAppStore.getState().setIdentity({ id: profile.id, username: profile.username, role: profile.role });
      }
    } catch { await AsyncStorage.removeItem(PROFILE_KEY); }
  }
  const token = await SecureStore.getItemAsync(TOKEN_KEY);
  if (!token) return;
  try {
    const response = await fetch((await getApiUrl()) + '/api/auth/me', { headers: { Authorization: 'Bearer ' + token } });
    if (response.status === 401) {
      await SecureStore.deleteItemAsync(TOKEN_KEY);
      await AsyncStorage.removeItem(PROFILE_KEY);
      await setDatabaseAccount(null);
      useAppStore.getState().setIdentity(null);
      return;
    }
    if (!response.ok) return;
    const profile = await response.json();
    if (typeof profile.id === 'string' && ['admin', 'manager', 'staff'].includes(profile.role)) {
      await setDatabaseAccount(profile.id);
      useAppStore.getState().setIdentity({ id: profile.id, username: profile.username, role: profile.role });
      await AsyncStorage.setItem(PROFILE_KEY, JSON.stringify({ id: profile.id, username: profile.username, role: profile.role }));
    }
  } catch {
    // Preserve the device's currently selected local database while offline.
  }
}

export async function getSyncSummary(): Promise<SyncSummary> {
  const db = await getDb();
  const rows = await db.getAllAsync<{ status: string; count: number }>(
    'SELECT status,COUNT(*) count FROM sync_outbox GROUP BY status',
  );
  const totals: SyncSummary = { queued: 0, processing: 0, failed: 0, conflict: 0, synced: 0, lastSyncAt: await AsyncStorage.getItem(accountKey(LAST_SYNC_KEY)) };
  for (const row of rows) if (row.status in totals) totals[row.status as keyof Omit<SyncSummary, 'lastSyncAt'>] = row.count;
  return totals;
}

export async function getSyncIssues(): Promise<Array<{ id: string; entity_type: string; entity_id: string; status: string; attempts: number; last_error: string | null }>> {
  const db = await getDb();
  return db.getAllAsync(
    "SELECT id,entity_type,entity_id,status,attempts,last_error FROM sync_outbox WHERE status IN ('failed','conflict') ORDER BY updated_at DESC LIMIT 50",
  );
}

async function pullServerChanges(apiUrl: string, token: string): Promise<void> {
  const cursor = (await AsyncStorage.getItem(accountKey(LAST_PULL_KEY))) ?? '1970-01-01T00:00:00.000Z';
  const response = await fetch(apiUrl + '/api/sync/changes?since=' + encodeURIComponent(cursor), { headers: { Authorization: 'Bearer ' + token } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.detail ?? `Sunucu verileri alınamadı (${response.status}).`);
  const db = await getDb();
  const now = new Date().toISOString();
  await db.withExclusiveTransactionAsync(async tx => {
    const categoryIds = new Map<string, string>();
    for (const row of body.categories ?? []) {
      let local = await tx.getFirstAsync<{ id: string }>('SELECT id FROM categories WHERE id=? OR name=? COLLATE NOCASE LIMIT 1', row.id, row.name);
      if (local) {
        await tx.runAsync('UPDATE categories SET name=? WHERE id=?', row.name, local.id);
      } else {
        await tx.runAsync('INSERT INTO categories(id,name,created_at) VALUES(?,?,?)', row.id, row.name, now);
        local = { id: row.id };
      }
      categoryIds.set(row.id, local.id);
    }
    const warehouseIds = new Map<string, string>();
    for (const row of body.warehouses ?? []) {
      const local = await tx.getFirstAsync<{ id: string }>('SELECT id FROM warehouses WHERE id=? OR code=? COLLATE NOCASE LIMIT 1', row.id, row.code);
      const localId = local?.id ?? row.id;
      await tx.runAsync(
        'INSERT INTO warehouses(id,name,code,address,description,active,created_at,updated_at,deleted_at,server_id) VALUES(?,?,?,?,?,?,?,?,NULL,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,code=excluded.code,address=excluded.address,description=excluded.description,active=excluded.active,updated_at=excluded.updated_at,server_id=excluded.server_id',
        localId, row.name, row.code, row.address ?? '', row.description ?? '', row.active ? 1 : 0, row.createdAt ?? now, row.updatedAt ?? now, row.id,
      );
      warehouseIds.set(row.id, localId);
      if (local && local.id !== row.id) {
        await tx.runAsync(
          "UPDATE sync_outbox SET status='synced',acknowledged_at=COALESCE(acknowledged_at,?),updated_at=?,last_error=NULL,next_retry_at=NULL WHERE entity_type='warehouse' AND entity_id=? AND operation='create' AND status<>'synced'",
          now, now, local.id,
        );
      }
    }
    const resolveLocalWarehouseId = async (serverId: string): Promise<string> => {
      const known = warehouseIds.get(serverId);
      if (known) return known;
      const local = await tx.getFirstAsync<{ id: string }>(
        'SELECT id FROM warehouses WHERE server_id=? OR id=? LIMIT 1',
        serverId, serverId,
      );
      const localId = local?.id ?? serverId;
      warehouseIds.set(serverId, localId);
      return localId;
    };
    for (const row of body.products ?? []) {
      const pending = await tx.getFirstAsync<{ id: string }>("SELECT id FROM sync_outbox WHERE entity_type='product' AND entity_id=? AND status IN ('queued','processing','failed','conflict') LIMIT 1", row.id);
      if (pending) continue;
      const existing = await tx.getFirstAsync<{ image_uri: string | null }>('SELECT image_uri FROM products WHERE id=?', row.id);
      const image = existing?.image_uri?.startsWith('file:') ? existing.image_uri : row.imageUri ? (row.imageUri.startsWith('http') ? row.imageUri : apiUrl + row.imageUri) : existing?.image_uri ?? null;
      let categoryId: string | null = null;
      if (row.categoryId) {
        const mappedId = categoryIds.get(row.categoryId);
        const localCategory = mappedId
          ? { id: mappedId }
          : await tx.getFirstAsync<{ id: string }>(
              'SELECT id FROM categories WHERE id=? OR name=? COLLATE NOCASE LIMIT 1',
              row.categoryId, row.category ?? 'Genel',
            );
        categoryId = localCategory?.id ?? row.categoryId;
        if (!localCategory) {
          await tx.runAsync('INSERT OR IGNORE INTO categories(id,name,created_at) VALUES(?,?,?)', row.categoryId, row.category ?? 'Genel', now);
        }
      }
      await tx.runAsync(
        "INSERT INTO products(id,name,code,barcode,barcode_type,category_id,category,brand,description,unit,purchase_price,sale_price,min_stock,image_uri,active,created_at,updated_at,deleted_at,sync_status,server_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'synced',?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,code=excluded.code,barcode=excluded.barcode,barcode_type=excluded.barcode_type,category_id=excluded.category_id,category=excluded.category,brand=excluded.brand,description=excluded.description,unit=excluded.unit,purchase_price=excluded.purchase_price,sale_price=excluded.sale_price,min_stock=excluded.min_stock,image_uri=excluded.image_uri,active=excluded.active,updated_at=excluded.updated_at,deleted_at=excluded.deleted_at,sync_status='synced',server_id=excluded.server_id",
        row.id, row.name, row.code, row.barcode, row.barcodeType, categoryId, row.category ?? 'Genel', row.brand ?? '', row.description ?? '', row.unit ?? 'Adet', Number(row.purchasePrice ?? 0), Number(row.salePrice ?? 0), Number(row.minStock ?? 0), image, row.active ? 1 : 0, row.createdAt ?? now, row.updatedAt ?? now, row.deletedAt ?? null, 'synced', row.id,
      );
    }
    for (const row of body.customers ?? []) {
      const pending = await tx.getFirstAsync<{ id: string }>("SELECT id FROM sync_outbox WHERE entity_type='customer' AND entity_id=? AND status IN ('queued','processing','failed','conflict') LIMIT 1", row.id);
      if (pending) continue;
      await tx.runAsync('INSERT INTO customers(id,name,phone,notes,created_at,updated_at,deleted_at,synced) VALUES(?,?,?,?,?,?,?,1) ON CONFLICT(id) DO UPDATE SET name=excluded.name,phone=excluded.phone,notes=excluded.notes,updated_at=excluded.updated_at,deleted_at=excluded.deleted_at,synced=1', row.id, row.name, row.phone ?? '', row.notes ?? '', row.createdAt ?? now, row.updatedAt ?? now, row.deletedAt ?? null);
    }
    const pendingMovements = await tx.getAllAsync<{ payload: string }>("SELECT payload FROM sync_outbox WHERE entity_type='stock_movement' AND status IN ('queued','processing','failed','conflict')");
    const pendingSnapshots = await tx.getAllAsync<{ payload: string }>("SELECT payload FROM sync_outbox WHERE entity_type='inventory' AND status IN ('queued','processing','failed','conflict')");
    const pendingInventoryKeys = new Set([...pendingMovements, ...pendingSnapshots].flatMap(entry => {
      try { const p = JSON.parse(entry.payload); return [p.productId + ':' + p.warehouseId]; } catch { return []; }
    }));
    for (const row of body.inventory ?? []) {
      const productId = row.productId;
      const warehouseId = await resolveLocalWarehouseId(row.warehouseId);
      if (pendingInventoryKeys.has(productId + ':' + row.warehouseId)) continue;
      await tx.runAsync('INSERT INTO inventory(product_id,warehouse_id,quantity,updated_at) VALUES(?,?,?,?) ON CONFLICT(product_id,warehouse_id) DO UPDATE SET quantity=excluded.quantity,updated_at=excluded.updated_at', productId, warehouseId, Number(row.quantity), row.updatedAt ?? now);
    }
    for (const row of body.checks ?? []) {
      const pending = await tx.getFirstAsync<{ id: string }>("SELECT id FROM sync_outbox WHERE entity_type='check' AND entity_id=? AND status IN ('queued','processing','failed','conflict') LIMIT 1", row.id);
      if (pending) continue;
      await tx.runAsync(
        'INSERT INTO checks(id,check_number,status,subtotal_minor,discount_total_minor,grand_total_minor,initial_payment_type,payment_status,customer_id,created_at,updated_at,completed_at,synced,idempotency_key,completed_idempotency_key) VALUES(?,?,?,?,0,?,?,?,?,?,?,?,1,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,subtotal_minor=excluded.subtotal_minor,grand_total_minor=excluded.grand_total_minor,initial_payment_type=excluded.initial_payment_type,payment_status=excluded.payment_status,customer_id=excluded.customer_id,updated_at=excluded.updated_at,completed_at=excluded.completed_at,synced=1',
        row.id, row.checkNumber, row.status, Math.round(Number(row.subtotal ?? 0) * 100), Math.round(Number(row.grandTotal ?? 0) * 100), row.initialPaymentType, row.paymentStatus, row.customerId, row.createdAt ?? now, row.updatedAt ?? now, row.completedAt ?? now, row.idempotencyKey ?? row.id, row.idempotencyKey ?? null,
      );
    }
    for (const row of body.checkItems ?? []) {
      const pending = await tx.getFirstAsync<{ id: string }>("SELECT id FROM sync_outbox WHERE entity_type='check' AND entity_id=? AND status IN ('queued','processing','failed','conflict') LIMIT 1", row.checkId);
      if (pending) continue;
      await tx.runAsync(
        'INSERT OR IGNORE INTO check_items(id,check_id,product_id,warehouse_id,product_name_snapshot,barcode_snapshot,unit_snapshot,quantity,unit_price_minor,line_total_minor,created_at,updated_at,synced) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,1)',
        row.id, row.checkId, row.productId, await resolveLocalWarehouseId(row.warehouseId), row.productName, row.barcode, row.unit, Number(row.quantity), Math.round(Number(row.unitPrice) * 100), Math.round(Number(row.lineTotal) * 100), row.createdAt ?? now, row.updatedAt ?? now,
      );
    }
    for (const row of body.payments ?? []) {
      const pending = await tx.getFirstAsync<{ id: string }>("SELECT id FROM sync_outbox WHERE entity_type='payment' AND entity_id=? AND status IN ('queued','processing','failed','conflict') LIMIT 1", row.id);
      if (pending) continue;
      await tx.runAsync('INSERT OR IGNORE INTO payments(id,check_id,amount_minor,payment_method,created_at,updated_at,synced,idempotency_key) VALUES(?,?,?,?,?,?,1,?)', row.id, row.checkId, Math.round(Number(row.amount) * 100), row.method, row.createdAt ?? now, row.updatedAt ?? now, row.idempotencyKey ?? row.id);
    }
    for (const row of body.stockMovements ?? []) {
      await tx.runAsync("INSERT OR IGNORE INTO stock_movements(id,idempotency_key,product_id,warehouse_id,check_id,type,quantity,note,user_id,user_name,created_at,updated_at,sync_status,server_id) VALUES(?,?,?,?,?,?,?,?,'local-admin',?,?,?,'synced',?)", row.id, row.idempotencyKey ?? row.id, row.productId, await resolveLocalWarehouseId(row.warehouseId), row.checkId, row.type, Number(row.quantity), row.note ?? '', row.userName ?? '', row.createdAt ?? now, row.updatedAt ?? now, row.id);
    }
  });
  await AsyncStorage.setItem(accountKey(LAST_PULL_KEY), body.serverTime ?? new Date().toISOString());
}

function retryAt(attempt: number): string {
  const seconds = Math.min(6 * 60 * 60, 5 * 2 ** Math.min(attempt, 12));
  return new Date(Date.now() + seconds * 1000).toISOString();
}

async function setLocalSynced(entityType: string, entityId: string, serverId?: string): Promise<void> {
  const db = await getDb();
  if (entityType === 'product') await db.runAsync("UPDATE products SET sync_status='synced',server_id=COALESCE(?,server_id) WHERE id=?", serverId ?? null, entityId);
  if (entityType === 'warehouse') await db.runAsync('UPDATE warehouses SET server_id=COALESCE(?,server_id) WHERE id=?', serverId ?? null, entityId);
  if (entityType === 'customer') await db.runAsync('UPDATE customers SET synced=1 WHERE id=?', entityId);
  if (entityType === 'check') {
    await db.runAsync('UPDATE checks SET synced=1 WHERE id=?', entityId);
    await db.runAsync('UPDATE check_items SET synced=1 WHERE check_id=?', entityId);
  }
  if (entityType === 'payment') await db.runAsync('UPDATE payments SET synced=1 WHERE id=?', entityId);
  if (entityType === 'stock_movement') await db.runAsync("UPDATE stock_movements SET sync_status='synced',server_id=COALESCE(?,server_id) WHERE id=?", serverId ?? null, entityId);
}

async function sendOutboxEntry(apiUrl: string, token: string, deviceId: string, entry: any): Promise<any> {
  if (entry.entity_type === 'product_photo') {
    const payload = JSON.parse(entry.payload);
    const localUri = String(payload.localUri ?? '');
    if (!localUri) throw new Error('Ürün fotoğrafı cihazda bulunamadı.');
    const extension = /\.(jpe?g|png|webp)(?:[?#].*)?$/i.exec(localUri)?.[1]?.toLowerCase() ?? 'jpg';
    const type = extension === 'png' ? 'image/png' : extension === 'webp' ? 'image/webp' : 'image/jpeg';
    const form = new FormData();
    form.append('file', { uri: localUri, name: payload.productId + '.' + extension, type } as unknown as Blob);
    const response = await fetch(apiUrl + '/api/products/' + encodeURIComponent(payload.productId) + '/photo', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: form,
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.detail ?? `Fotoğraf aktarımı başarısız oldu (${response.status}).`);
    return body;
  }
  const payload = JSON.parse(entry.payload);
  const resolveWarehouseId = async (warehouseId: unknown): Promise<unknown> => {
    if (typeof warehouseId !== 'string') return warehouseId;
    const warehouse = await (await getDb()).getFirstAsync<{ server_id: string | null }>(
      'SELECT server_id FROM warehouses WHERE id=?', warehouseId,
    );
    return warehouse?.server_id ?? warehouseId;
  };
  if (entry.entity_type === 'inventory' || entry.entity_type === 'stock_movement') {
    payload.warehouseId = await resolveWarehouseId(payload.warehouseId);
  }
  if (entry.entity_type === 'warehouse_transfer') {
    payload.sourceWarehouseId = await resolveWarehouseId(payload.sourceWarehouseId);
    payload.destinationWarehouseId = await resolveWarehouseId(payload.destinationWarehouseId);
  }
  if (entry.entity_type === 'check' && Array.isArray(payload.items)) {
    for (const item of payload.items) item.warehouseId = await resolveWarehouseId(item.warehouseId);
  }
  const response = await fetch(apiUrl + '/api/sync/events', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ idempotencyKey: entry.idempotency_key ?? entry.id, entityType: entry.entity_type, entityId: entry.entity_id, operation: entry.operation, payload, createdAt: entry.created_at, deviceId }),
  });
  const body = await response.json().catch(() => ({}));
  if (response.status === 409 || body.status === 'conflict') {
    const conflict = new Error(body.detail ?? body.message ?? 'Sunucu stok çakışması bildirdi.');
    Object.assign(conflict, { conflict: true });
    throw conflict;
  }
  if (!response.ok) throw new Error(body.detail ?? `Sunucu ${response.status} yanıtı verdi.`);
  return body;
}

async function hasPendingDependency(db: Awaited<ReturnType<typeof getDb>>, entityType: string, entityId: string, operation?: string): Promise<boolean> {
  const row = operation
    ? await db.getFirstAsync<{ id: string }>(
        "SELECT id FROM sync_outbox WHERE entity_type=? AND entity_id=? AND operation=? AND status<>'synced' LIMIT 1",
        entityType, entityId, operation,
      )
    : await db.getFirstAsync<{ id: string }>(
        "SELECT id FROM sync_outbox WHERE entity_type=? AND entity_id=? AND operation IN ('create','update','delete') AND status<>'synced' LIMIT 1",
        entityType, entityId,
      );
  return Boolean(row);
}

async function dependenciesReady(db: Awaited<ReturnType<typeof getDb>>, entry: any): Promise<boolean> {
  let payload: any;
  try { payload = JSON.parse(entry.payload); }
  catch { return true; }
  const dependencies: Array<[string, unknown, string?]> = [];
  if (entry.entity_type === 'product_photo') dependencies.push(['product', entry.entity_id]);
  if (entry.entity_type === 'product') {
    const category = payload.categoryId;
    if (category && typeof category === 'string') dependencies.push(['category', category]);
  }
  if (entry.entity_type === 'inventory' || entry.entity_type === 'stock_movement') {
    if (payload.productId) dependencies.push(['product', payload.productId]);
    if (payload.warehouseId) dependencies.push(['warehouse', payload.warehouseId]);
  }
  if (entry.entity_type === 'check') {
    if (entry.operation === 'update') dependencies.push(['check', entry.entity_id, 'create']);
    if (payload.customerId) dependencies.push(['customer', payload.customerId]);
    for (const item of payload.items ?? []) {
      if (item.productId) dependencies.push(['product', item.productId]);
      if (item.warehouseId) dependencies.push(['warehouse', item.warehouseId]);
    }
  }
  if (entry.entity_type === 'stock_movement' && payload.checkId) dependencies.push(['check', payload.checkId]);
  if (entry.entity_type === 'payment' && payload.checkId) dependencies.push(['check', payload.checkId]);
  if (entry.entity_type === 'warehouse_transfer') {
    if (payload.productId) dependencies.push(['product', payload.productId]);
    if (payload.sourceWarehouseId) dependencies.push(['warehouse', payload.sourceWarehouseId]);
    if (payload.destinationWarehouseId) dependencies.push(['warehouse', payload.destinationWarehouseId]);
  }
  for (const [entityType, entityId, operation] of dependencies) {
    if (typeof entityId === 'string' && await hasPendingDependency(db, entityType, entityId, operation)) return false;
  }
  return true;
}

export async function retrySyncItem(id: string): Promise<void> {
  const db = await getDb();
  await db.runAsync("UPDATE sync_outbox SET status='queued',attempts=0,next_retry_at=NULL,last_error=NULL,updated_at=? WHERE id=? AND status IN ('failed','conflict')", new Date().toISOString(), id);
}

export async function syncPending(): Promise<{ sent: number; conflicts: number }> {
  if (running) return { sent: 0, conflicts: 0 };
  running = true;
  let sent = 0;
  let conflicts = 0;
  try {
    const token = await SecureStore.getItemAsync(TOKEN_KEY);
    if (!token) return { sent, conflicts };
    const network = await Network.getNetworkStateAsync();
    if (network.isConnected === false || network.isInternetReachable === false) return { sent, conflicts };
    const apiUrl = await getApiUrl();
    const deviceKey = accountKey(DEVICE_ID_KEY);
    let deviceId = await SecureStore.getItemAsync(deviceKey);
    if (!deviceId) { deviceId = Crypto.randomUUID(); await SecureStore.setItemAsync(deviceKey, deviceId); }
    const db = await getDb();
    await db.runAsync("UPDATE sync_outbox SET status='queued',updated_at=? WHERE status='processing'", new Date().toISOString());
    for (;;) {
      const entries = await db.getAllAsync<any>(
        "SELECT * FROM sync_outbox WHERE status IN ('queued','failed') AND (next_retry_at IS NULL OR next_retry_at<=?) ORDER BY entity_type_order,created_at,id LIMIT 100",
        new Date().toISOString(),
      );
      if (entries.length === 0) break;
      let attemptedInBatch = 0;
      for (const entry of entries) {
      if (!(await dependenciesReady(db, entry))) continue;
      attemptedInBatch += 1;
      const started = new Date().toISOString();
      const attempts = Number(entry.attempts ?? 0) + 1;
      await db.runAsync("UPDATE sync_outbox SET status='processing',attempts=?,updated_at=? WHERE id=?", attempts, started, entry.id);
      try {
        const body = await sendOutboxEntry(apiUrl, token, deviceId, entry);
        if (body.status === 'conflict') {
          conflicts += 1;
          await db.runAsync("UPDATE sync_outbox SET status='conflict',last_error=?,updated_at=? WHERE id=?", body.detail ?? body.message ?? 'Sunucu stok çakışması bildirdi.', new Date().toISOString(), entry.id);
          continue;
        }
        const completed = new Date().toISOString();
        await db.withExclusiveTransactionAsync(async (tx) => {
          await tx.runAsync("UPDATE sync_outbox SET status='synced',acknowledged_at=?,updated_at=?,last_error=NULL,next_retry_at=NULL WHERE id=?", completed, completed, entry.id);
        });
        await setLocalSynced(entry.entity_type, entry.entity_id, body.serverId);
        sent += 1;
      } catch (error) {
        if (error && typeof error === 'object' && 'conflict' in error && error.conflict) {
          conflicts += 1;
          const message = error instanceof Error ? error.message : 'Sunucu stok çakışması bildirdi.';
          await db.runAsync("UPDATE sync_outbox SET status='conflict',last_error=?,updated_at=? WHERE id=?", message, new Date().toISOString(), entry.id);
          continue;
        }
        const message = error instanceof Error ? error.message : 'Senkronizasyon isteği başarısız oldu.';
        await db.runAsync(
          "UPDATE sync_outbox SET status='failed',last_error=?,next_retry_at=?,updated_at=? WHERE id=?",
          message, retryAt(attempts), new Date().toISOString(), entry.id,
        );
      }
      }
      if (attemptedInBatch === 0) break;
      if (entries.length < 100) break;
    }
    await pullServerChanges(apiUrl, token);
    await AsyncStorage.setItem(accountKey(LAST_SYNC_KEY), new Date().toISOString());
    return { sent, conflicts };
  } finally {
    running = false;
  }
}

export function startAutoSync(): () => void {
  let priorState: string | null | undefined = AppState.currentState;
  void restoreBackendIdentity();
  void syncPending().catch(() => undefined);
  const networkSubscription = Network.addNetworkStateListener((state) => {
    if (state.isConnected && state.isInternetReachable !== false) void syncPending().catch(() => undefined);
  });
  const appSubscription = AppState.addEventListener('change', (state) => {
    if (state === 'active' && priorState !== 'active') void syncPending().catch(() => undefined);
    priorState = state;
  });
  return () => { networkSubscription.remove(); appSubscription.remove(); };
}
