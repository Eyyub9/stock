import type { Role, StockMovement } from '@/types/models';
import { getDb, uid } from '@/database/db';
import { requirePermission } from '@/services/permissions';

type MovementInput = {
  productId: string;
  warehouseId: string;
  type: 'in' | 'out' | 'adjustment';
  quantity: number;
  note?: string;
  role: Role;
  userName: string;
};

export async function recordMovement(input: MovementInput): Promise<void> {
  requirePermission(input.role, 'stock.write');
  const invalidQuantity =
    !Number.isFinite(input.quantity) ||
    (input.type === 'adjustment' ? input.quantity < 0 : input.quantity <= 0);
  if (invalidQuantity) {
    throw new Error(
      input.type === 'adjustment'
        ? 'Sayım miktarı sıfır veya daha büyük olmalıdır.'
        : 'Miktar sıfırdan büyük olmalıdır.',
    );
  }

  const quantityMilli = Math.round((input.quantity + Number.EPSILON) * 1000);
  if (!Number.isSafeInteger(quantityMilli) || Math.abs(quantityMilli / 1000 - input.quantity) > 1e-8) {
    throw new Error('Miktar en fazla üç ondalık basamak içerebilir.');
  }
  const quantity = quantityMilli / 1000;
  const db = await getDb();
  const now = new Date().toISOString();
  const movementId = uid();

  await db.withExclusiveTransactionAsync(async (tx) => {
    const product = await tx.getFirstAsync<{ id: string }>(
      'SELECT id FROM products WHERE id=? AND active=1 AND deleted_at IS NULL',
      input.productId,
    );
    if (!product) throw new Error('Aktif ürün bulunamadı.');

    const warehouse = await tx.getFirstAsync<{ id: string }>(
      'SELECT id FROM warehouses WHERE id=? AND active=1 AND deleted_at IS NULL',
      input.warehouseId,
    );
    if (!warehouse) throw new Error('Aktif depo bulunamadı.');

    const existing = await tx.getFirstAsync<{ quantity: number }>(
      'SELECT quantity FROM inventory WHERE product_id=? AND warehouse_id=?',
      input.productId,
      input.warehouseId,
    );
    const currentMilli = Math.round((existing?.quantity ?? 0) * 1000);
    const nextMilli =
      input.type === 'in'
        ? currentMilli + quantityMilli
        : input.type === 'out'
          ? currentMilli - quantityMilli
          : quantityMilli;

    if (!Number.isSafeInteger(nextMilli)) throw new Error('Stok miktarı geçerli aralıkta değil.');
    if (nextMilli < 0) throw new Error('Yetersiz stok. Stok miktarı eksiye düşürülemez.');
    const next = nextMilli / 1000;

    await tx.runAsync(
      'INSERT INTO inventory(product_id,warehouse_id,quantity,updated_at) VALUES(?,?,?,?) ON CONFLICT(product_id,warehouse_id) DO UPDATE SET quantity=excluded.quantity,updated_at=excluded.updated_at',
      input.productId,
      input.warehouseId,
      next,
      now,
    );
    await tx.runAsync(
      'INSERT INTO stock_movements(id,idempotency_key,product_id,warehouse_id,type,quantity,note,user_id,user_name,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      movementId,
      movementId,
      input.productId,
      input.warehouseId,
      input.type,
      quantity,
      input.note ?? '',
      'local-admin',
      input.userName,
      now,
      now,
    );
    await tx.runAsync(
      "INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at,updated_at,status,idempotency_key,entity_type_order) VALUES(?,?,?,?,?,?,?,'queued',?,30)",
      uid(),
      'stock_movement',
      movementId,
      'create',
      JSON.stringify({
        id: movementId,
        productId: input.productId,
        warehouseId: input.warehouseId,
        type: input.type,
        quantity,
        note: input.note ?? '',
        userName: input.userName,
        createdAt: now,
      }),
      now,
      now,
      movementId,
    );
  });
}

export async function recordWarehouseTransfer(input: {
  productId: string;
  sourceWarehouseId: string;
  destinationWarehouseId: string;
  quantity: number;
  note?: string;
  role: Role;
  userName: string;
}): Promise<void> {
  requirePermission(input.role, 'stock.write');
  if (input.sourceWarehouseId === input.destinationWarehouseId) throw new Error('Kaynak ve hedef depo farklı olmalıdır.');
  if (!Number.isFinite(input.quantity) || input.quantity <= 0) throw new Error('Transfer miktarı sıfırdan büyük olmalıdır.');
  const quantityMilli = Math.round((input.quantity + Number.EPSILON) * 1000);
  if (!Number.isSafeInteger(quantityMilli) || Math.abs(quantityMilli / 1000 - input.quantity) > 1e-8) throw new Error('Miktar en fazla üç ondalık basamak içerebilir.');
  const quantity = quantityMilli / 1000;
  const db = await getDb();
  const now = new Date().toISOString();
  const transferId = uid();
  const sourceMovementId = uid();
  const destinationMovementId = uid();

  await db.withExclusiveTransactionAsync(async (tx) => {
    const product = await tx.getFirstAsync<{ id: string }>('SELECT id FROM products WHERE id=? AND active=1 AND deleted_at IS NULL', input.productId);
    if (!product) throw new Error('Aktif ürün bulunamadı.');
    const source = await tx.getFirstAsync<{ id: string }>('SELECT id FROM warehouses WHERE id=? AND active=1 AND deleted_at IS NULL', input.sourceWarehouseId);
    const destination = await tx.getFirstAsync<{ id: string }>('SELECT id FROM warehouses WHERE id=? AND active=1 AND deleted_at IS NULL', input.destinationWarehouseId);
    if (!source || !destination) throw new Error('Kaynak veya hedef depo bulunamadı.');
    const sourceStock = await tx.getFirstAsync<{ quantity: number }>('SELECT quantity FROM inventory WHERE product_id=? AND warehouse_id=?', input.productId, input.sourceWarehouseId);
    const sourceMilli = Math.round((sourceStock?.quantity ?? 0) * 1000);
    if (sourceMilli < quantityMilli) throw new Error('Kaynak depoda yeterli stok yok.');
    const destinationStock = await tx.getFirstAsync<{ quantity: number }>('SELECT quantity FROM inventory WHERE product_id=? AND warehouse_id=?', input.productId, input.destinationWarehouseId);
    const destinationMilli = Math.round((destinationStock?.quantity ?? 0) * 1000);
    const destinationNextMilli = destinationMilli + quantityMilli;
    if (!Number.isSafeInteger(destinationNextMilli)) throw new Error('Hedef stok miktarı geçerli aralıkta değil.');

    await tx.runAsync('UPDATE inventory SET quantity=?,updated_at=? WHERE product_id=? AND warehouse_id=?', (sourceMilli - quantityMilli) / 1000, now, input.productId, input.sourceWarehouseId);
    await tx.runAsync('INSERT INTO inventory(product_id,warehouse_id,quantity,updated_at) VALUES(?,?,?,?) ON CONFLICT(product_id,warehouse_id) DO UPDATE SET quantity=excluded.quantity,updated_at=excluded.updated_at', input.productId, input.destinationWarehouseId, destinationNextMilli / 1000, now);
    const transferNote = `${input.note?.trim() ? `${input.note.trim()} · ` : ''}Depo transferi`;
    await tx.runAsync('INSERT INTO stock_movements(id,idempotency_key,product_id,warehouse_id,type,quantity,note,user_id,user_name,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)', sourceMovementId, sourceMovementId, input.productId, input.sourceWarehouseId, 'out', quantity, `${transferNote} → hedef depo`, 'local-admin', input.userName, now, now);
    await tx.runAsync('INSERT INTO stock_movements(id,idempotency_key,product_id,warehouse_id,type,quantity,note,user_id,user_name,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)', destinationMovementId, destinationMovementId, input.productId, input.destinationWarehouseId, 'in', quantity, `${transferNote} ← kaynak depo`, 'local-admin', input.userName, now, now);
    const payload = JSON.stringify({ id: transferId, productId: input.productId, sourceWarehouseId: input.sourceWarehouseId, destinationWarehouseId: input.destinationWarehouseId, quantity, sourceMovementId, destinationMovementId, note: input.note ?? '', userName: input.userName, createdAt: now });
    await tx.runAsync("INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at,updated_at,status,idempotency_key,entity_type_order) VALUES(?, 'warehouse_transfer', ?, 'create', ?, ?, ?, 'queued', ?, 32)", transferId, transferId, payload, now, now, transferId);
  });
}

export async function recentMovements(limit = 20): Promise<StockMovement[]> {
  const db = await getDb();
  const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  const rows = await db.getAllAsync<any>(
    'SELECT m.*,p.name product_name,w.name warehouse_name FROM stock_movements m JOIN products p ON p.id=m.product_id JOIN warehouses w ON w.id=m.warehouse_id ORDER BY m.created_at DESC LIMIT ?',
    safeLimit,
  );
  return rows.map((row) => ({
    id: row.id,
    productId: row.product_id,
    productName: row.product_name,
    warehouseId: row.warehouse_id,
    warehouseName: row.warehouse_name,
    type: row.type,
    quantity: row.quantity,
    note: row.note,
    userName: row.user_name,
    createdAt: row.created_at,
  }));
}

export async function productStock(productId: string): Promise<{ quantity: number } | null> {
  const db = await getDb();
  return db.getFirstAsync<{ quantity: number }>(
    'SELECT COALESCE(SUM(i.quantity),0) AS quantity FROM inventory i JOIN warehouses w ON w.id=i.warehouse_id WHERE i.product_id=? AND w.active=1 AND w.deleted_at IS NULL',
    productId,
  );
}

export async function dashboardStats() {
  const db = await getDb();
  return db.getFirstAsync<any>(
    "SELECT " +
      "(SELECT COUNT(*) FROM products WHERE deleted_at IS NULL AND active=1) productCount, " +
      "(SELECT COALESCE(SUM(i.quantity),0) FROM inventory i JOIN products p ON p.id=i.product_id JOIN warehouses w ON w.id=i.warehouse_id WHERE p.deleted_at IS NULL AND p.active=1 AND w.deleted_at IS NULL AND w.active=1) stockTotal, " +
      "(SELECT COUNT(*) FROM products p LEFT JOIN (SELECT i.product_id,SUM(i.quantity) quantity FROM inventory i JOIN warehouses w ON w.id=i.warehouse_id WHERE w.deleted_at IS NULL AND w.active=1 GROUP BY i.product_id) stock ON stock.product_id=p.id WHERE p.deleted_at IS NULL AND p.active=1 AND p.min_stock>0 AND COALESCE(stock.quantity,0)<=p.min_stock) criticalCount, " +
      "(SELECT COALESCE(SUM(quantity),0) FROM stock_movements WHERE type='in' AND date(created_at,'localtime')=date('now','localtime')) todayIn, " +
      "(SELECT COALESCE(SUM(quantity),0) FROM stock_movements WHERE type='out' AND date(created_at,'localtime')=date('now','localtime')) todayOut, " +
      "(SELECT COALESCE(SUM(grand_total_minor),0) FROM checks WHERE status='completed' AND date(completed_at,'localtime')=date('now','localtime')) todaySalesMinor, " +
      "(SELECT MAX(0,COALESCE((SELECT SUM(grand_total_minor) FROM checks WHERE status='completed' AND customer_id IS NOT NULL),0)-COALESCE((SELECT SUM(p.amount_minor) FROM payments p JOIN checks ch ON ch.id=p.check_id WHERE ch.status='completed' AND ch.customer_id IS NOT NULL),0))) receivableMinor, " +
      "(SELECT COUNT(*) FROM sync_outbox WHERE status<>'synced') syncWaiting",
  );
}

export async function stockAtWarehouse(productId: string, warehouseId: string): Promise<number> {
  const db = await getDb();
  const result = await db.getFirstAsync<{ quantity: number }>(
    'SELECT COALESCE(quantity,0) AS quantity FROM inventory WHERE product_id=? AND warehouse_id=?',
    productId,
    warehouseId,
  );
  return result?.quantity ?? 0;
}
export async function productStockMap(productIds: string[]): Promise<Record<string, number>> {
  if (productIds.length === 0) return {};

  const db = await getDb();
  const stockByProduct: Record<string, number> = {};
  const batchSize = 400;

  for (let start = 0; start < productIds.length; start += batchSize) {
    const batch = productIds.slice(start, start + batchSize);
    const placeholders = batch.map(() => '?').join(',');
    const rows = await db.getAllAsync<{ productId: string; quantity: number }>(
      'SELECT i.product_id AS productId,COALESCE(SUM(i.quantity),0) AS quantity ' +
        'FROM inventory i JOIN warehouses w ON w.id=i.warehouse_id ' +
        'WHERE i.product_id IN (' + placeholders + ') AND w.active=1 AND w.deleted_at IS NULL ' +
        'GROUP BY i.product_id',
      batch,
    );
    for (const row of rows) stockByProduct[row.productId] = row.quantity;
  }

  return stockByProduct;
}
