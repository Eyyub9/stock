import { getDb, uid } from '@/database/db';
import { lineTotalMinor, moneyToMinor, quantityToMilli } from '@/services/money';
import type * as SQLite from 'expo-sqlite';

export type CheckItem = {
  id: string; productId: string; warehouseId: string; productName: string;
  barcode: string | null; unit: string; quantity: number; unitPriceMinor: number; lineTotalMinor: number;
};
export type Check = {
  id: string; checkNumber: string; status: 'active' | 'completed' | 'cancelled';
  subtotalMinor: number; discountTotalMinor: number; grandTotalMinor: number;
  initialPaymentType: 'cash' | 'card' | 'credit' | 'mixed' | null;
  paymentStatus: 'unpaid' | 'partial' | 'paid'; customerId: string | null;
  createdAt: string; completedAt: string | null; items: CheckItem[];
};
export type PaymentMethod = 'cash' | 'card';
type DatabaseTransaction = Parameters<Parameters<SQLite.SQLiteDatabase['withExclusiveTransactionAsync']>[0]>[0];

export function saleQuantityStep(unit: string): number {
  return ['metre', 'kilogram', 'litre'].includes(unit.trim().toLocaleLowerCase('tr')) ? 0.1 : 1;
}

export function defaultSaleQuantity(unit: string, available: number): number {
  const step = saleQuantityStep(unit);
  const availableMilli = Math.max(0, Math.floor((available + Number.EPSILON) * 1000));
  return Math.min(step, availableMilli / 1000);
}

async function inTransaction<T>(
  db: SQLite.SQLiteDatabase,
  work: (tx: DatabaseTransaction) => Promise<T>,
): Promise<T> {
  let result!: T;
  await db.withExclusiveTransactionAsync(async (tx) => { result = await work(tx); });
  return result;
}

const mapCheck = (row: any, items: CheckItem[] = []): Check => ({
  id: row.id, checkNumber: row.check_number, status: row.status,
  subtotalMinor: row.subtotal_minor, discountTotalMinor: row.discount_total_minor,
  grandTotalMinor: row.grand_total_minor, initialPaymentType: row.initial_payment_type,
  paymentStatus: row.payment_status, customerId: row.customer_id,
  createdAt: row.created_at, completedAt: row.completed_at, items,
});
const mapItem = (row: any): CheckItem => ({
  id: row.id, productId: row.product_id, warehouseId: row.warehouse_id,
  productName: row.product_name_snapshot, barcode: row.barcode_snapshot, unit: row.unit_snapshot,
  quantity: row.quantity, unitPriceMinor: row.unit_price_minor, lineTotalMinor: row.line_total_minor,
});

async function newActiveCheck(tx: DatabaseTransaction, now: string) {
  const id = uid();
  const idempotencyKey = uid();
  const checkNumber = 'C-' + now.slice(0, 10).replaceAll('-', '') + '-' + id.slice(0, 8).toUpperCase();
  await tx.runAsync(
    "INSERT INTO checks(id,check_number,status,created_at,updated_at,idempotency_key) VALUES(?,?,'active',?,?,?)",
    id, checkNumber, now, now, idempotencyKey,
  );
  return id;
}

async function activeId(tx: DatabaseTransaction, now: string): Promise<string> {
  const active = await tx.getFirstAsync<{ id: string }>("SELECT id FROM checks WHERE status='active' LIMIT 1");
  return active?.id ?? newActiveCheck(tx, now);
}

async function loadCheck(tx: DatabaseTransaction, id: string): Promise<Check | null> {
  const row = await tx.getFirstAsync<any>('SELECT * FROM checks WHERE id=?', id);
  if (!row) return null;
  const items = await tx.getAllAsync<any>('SELECT * FROM check_items WHERE check_id=? ORDER BY created_at,id', id);
  return mapCheck(row, items.map(mapItem));
}

async function refreshTotals(tx: DatabaseTransaction, checkId: string, now: string): Promise<void> {
  await tx.runAsync(
    'UPDATE checks SET subtotal_minor=(SELECT COALESCE(SUM(line_total_minor),0) FROM check_items WHERE check_id=?), grand_total_minor=(SELECT COALESCE(SUM(line_total_minor),0) FROM check_items WHERE check_id=?), updated_at=? WHERE id=?',
    checkId, checkId, now, checkId,
  );
}

async function queueOutbox(tx: DatabaseTransaction, data: {
  type: string; entityId: string; operation: string; payload: unknown; key?: string; order?: number; now: string;
}) {
  const id = uid();
  await tx.runAsync(
    "INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at,updated_at,status,idempotency_key,entity_type_order) VALUES(?,?,?,?,?,?,?,'queued',?,?) ON CONFLICT(entity_type,entity_id,operation) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at,status='queued',attempts=0,next_retry_at=NULL,last_error=NULL",
    id, data.type, data.entityId, data.operation, JSON.stringify(data.payload), data.now, data.now,
    data.key ?? uid(), data.order ?? 50,
  );
}

export async function getActiveCheck(): Promise<Check> {
  const db = await getDb();
  const now = new Date().toISOString();
  return inTransaction(db, async (tx) => {
    const id = await activeId(tx, now);
    const check = await loadCheck(tx, id);
    if (!check) throw new Error('Aktif çek bulunamadı.');
    return check;
  });
}

export async function addProductToCheck(input: {
  productId: string; warehouseId: string; quantity: number; checkId?: string;
}): Promise<Check> {
  const quantityMilli = quantityToMilli(input.quantity);
  const db = await getDb();
  const now = new Date().toISOString();
  return inTransaction(db, async (tx) => {
    const checkId = input.checkId ?? await activeId(tx, now);
    const check = await tx.getFirstAsync<any>("SELECT id,status FROM checks WHERE id=?", checkId);
    if (!check || check.status !== 'active') throw new Error('Bu çek artık açık değil.');
    const product = await tx.getFirstAsync<any>(
      'SELECT id,name,barcode,unit,sale_price FROM products WHERE id=? AND active=1 AND deleted_at IS NULL', input.productId,
    );
    if (!product) throw new Error('Satışa uygun aktif ürün bulunamadı.');
    const warehouse = await tx.getFirstAsync<{ id: string }>(
      'SELECT id FROM warehouses WHERE id=? AND active=1 AND deleted_at IS NULL', input.warehouseId,
    );
    if (!warehouse) throw new Error('Aktif depo bulunamadı.');
    const inventory = await tx.getFirstAsync<{ quantity: number }>(
      'SELECT quantity FROM inventory WHERE product_id=? AND warehouse_id=?', input.productId, input.warehouseId,
    );
    const existing = await tx.getFirstAsync<any>(
      'SELECT id,quantity FROM check_items WHERE check_id=? AND product_id=? AND warehouse_id=?',
      checkId, input.productId, input.warehouseId,
    );
    const nextMilli = (existing ? Math.round(existing.quantity * 1000) : 0) + quantityMilli;
    const nextQuantity = nextMilli / 1000;
    if (nextQuantity > (inventory?.quantity ?? 0)) {
      throw new Error('Sepetteki miktar mevcut depo stoğunu aşıyor. Mevcut stok: ' + (inventory?.quantity ?? 0) + ' ' + product.unit);
    }
    const unitPriceMinor = moneyToMinor(product.sale_price);
    const lineMinor = lineTotalMinor(nextMilli, unitPriceMinor);
    if (existing) {
      await tx.runAsync('UPDATE check_items SET quantity=?,line_total_minor=?,updated_at=? WHERE id=?', nextQuantity, lineMinor, now, existing.id);
    } else {
      await tx.runAsync(
        'INSERT INTO check_items(id,check_id,product_id,warehouse_id,product_name_snapshot,barcode_snapshot,unit_snapshot,quantity,unit_price_minor,line_total_minor,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
        uid(), checkId, input.productId, input.warehouseId, product.name, product.barcode, product.unit,
        nextQuantity, unitPriceMinor, lineMinor, now, now,
      );
    }
    await refreshTotals(tx, checkId, now);
    const updated = await loadCheck(tx, checkId);
    if (!updated) throw new Error('Çek güncellenemedi.');
    return updated;
  });
}

export async function setCheckItemQuantity(itemId: string, quantity: number): Promise<Check> {
  const quantityMilli = quantityToMilli(quantity);
  if (quantityMilli <= 0) throw new Error('Çek miktarı sıfırdan büyük olmalıdır.');
  const db = await getDb(); const now = new Date().toISOString();
  return inTransaction(db, async (tx) => {
    const item = await tx.getFirstAsync<any>(
      "SELECT ci.*,c.status FROM check_items ci JOIN checks c ON c.id=ci.check_id WHERE ci.id=?", itemId,
    );
    if (!item || item.status !== 'active') throw new Error('Açık çek kalemi bulunamadı.');
    const inventory = await tx.getFirstAsync<{ quantity: number }>(
      'SELECT quantity FROM inventory WHERE product_id=? AND warehouse_id=?', item.product_id, item.warehouse_id,
    );
    if (quantityMilli / 1000 > (inventory?.quantity ?? 0)) throw new Error('Miktar mevcut stoktan fazla olamaz.');
    await tx.runAsync(
      'UPDATE check_items SET quantity=?,line_total_minor=?,updated_at=? WHERE id=?',
      quantityMilli / 1000, lineTotalMinor(quantityMilli, item.unit_price_minor), now, itemId,
    );
    await refreshTotals(tx, item.check_id, now);
    const updated = await loadCheck(tx, item.check_id);
    if (!updated) throw new Error('Çek güncellenemedi.'); return updated;
  });
}

export async function removeCheckItem(itemId: string): Promise<Check> {
  const db = await getDb(); const now = new Date().toISOString();
  return inTransaction(db, async (tx) => {
    const item = await tx.getFirstAsync<any>(
      "SELECT ci.check_id,c.status FROM check_items ci JOIN checks c ON c.id=ci.check_id WHERE ci.id=?", itemId,
    );
    if (!item || item.status !== 'active') throw new Error('Açık çek kalemi bulunamadı.');
    await tx.runAsync('DELETE FROM check_items WHERE id=?', itemId);
    await refreshTotals(tx, item.check_id, now);
    const updated = await loadCheck(tx, item.check_id);
    if (!updated) throw new Error('Çek güncellenemedi.'); return updated;
  });
}

export async function listChecks(limit = 100): Promise<Check[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<any>("SELECT * FROM checks WHERE status<>'active' ORDER BY created_at DESC LIMIT ?", Math.max(1, Math.min(500, limit)));
  const result: Check[] = [];
  for (const row of rows) {
    const items = await db.getAllAsync<any>('SELECT * FROM check_items WHERE check_id=? ORDER BY created_at,id', row.id);
    result.push(mapCheck(row, items.map(mapItem)));
  }
  return result;
}

export async function getCheckDetails(checkId: string): Promise<Check | null> {
  const db = await getDb();
  const row = await db.getFirstAsync<any>('SELECT * FROM checks WHERE id=?', checkId);
  if (!row) return null;
  const items = await db.getAllAsync<any>('SELECT * FROM check_items WHERE check_id=? ORDER BY created_at,id', checkId);
  return mapCheck(row, items.map(mapItem));
}

export async function completeCheck(input: {
  checkId: string; paymentType: 'cash' | 'card' | 'credit' | 'mixed'; customerId?: string | null;
  cashAmountMinor?: number; cardAmountMinor?: number; idempotencyKey: string; userName: string;
}): Promise<Check> {
  const db = await getDb(); const now = new Date().toISOString();
  return inTransaction(db, async (tx) => {
    const check = await tx.getFirstAsync<any>('SELECT * FROM checks WHERE id=?', input.checkId);
    if (!check) throw new Error('Çek bulunamadı.');
    if (check.status === 'completed') {
      if (check.completed_idempotency_key === input.idempotencyKey) {
        const saved = await loadCheck(tx, check.id); if (!saved) throw new Error('Satış kaydı okunamadı.'); return saved;
      }
      throw new Error('Bu çek daha önce tamamlanmış.');
    }
    if (check.status !== 'active') throw new Error('Yalnızca açık çek tamamlanabilir.');
    const items = await tx.getAllAsync<any>('SELECT * FROM check_items WHERE check_id=? ORDER BY id', check.id);
    if (!items.length) throw new Error('Boş çek tamamlanamaz.');
    const subtotal = items.reduce((sum: number, item: any) => {
      const next = sum + lineTotalMinor(Math.round(item.quantity * 1000), item.unit_price_minor);
      if (!Number.isSafeInteger(next)) throw new Error('Çek toplamı güvenli hesaplama sınırını aşıyor.');
      return next;
    }, 0);
    if (subtotal <= 0) throw new Error('Satış toplamı sıfırdan büyük olmalıdır.');
    if (input.paymentType === 'credit' && !input.customerId) throw new Error('Veresiye satış için müşteri seçin.');
    if (input.customerId) {
      const customer = await tx.getFirstAsync<{ id: string }>('SELECT id FROM customers WHERE id=? AND deleted_at IS NULL', input.customerId);
      if (!customer) throw new Error('Seçilen müşteri bulunamadı.');
    }
    const cash = Math.max(0, Math.floor(input.cashAmountMinor ?? 0));
    const card = Math.max(0, Math.floor(input.cardAmountMinor ?? 0));
    if (input.paymentType === 'cash' && (cash !== subtotal || card !== 0)) throw new Error('Nakit satışın tamamı nakit alınmalıdır.');
    if (input.paymentType === 'card' && (card !== subtotal || cash !== 0)) throw new Error('Kart satışının tamamı kartla alınmalıdır.');
    if (input.paymentType === 'mixed' && cash + card !== subtotal) throw new Error('Nakit ve kart ödemeleri çek toplamına eşit olmalıdır.');
    if (input.paymentType === 'credit' && cash + card > subtotal) throw new Error('Alınan ödeme çek toplamını aşamaz.');

    const saleMovementIds = new Map<string, string>();
    for (const item of items) {
      const inventory = await tx.getFirstAsync<{ quantity: number }>(
        'SELECT quantity FROM inventory WHERE product_id=? AND warehouse_id=?', item.product_id, item.warehouse_id,
      );
      const quantityMilli = Math.round(item.quantity * 1000);
      if ((inventory?.quantity ?? 0) * 1000 < quantityMilli) {
        throw new Error('Yetersiz stok: ' + item.product_name_snapshot + '. Satış iptal edildi.');
      }
      const movementId = uid(); const qty = quantityMilli / 1000;
      saleMovementIds.set(item.id, movementId);
      await tx.runAsync(
        'UPDATE inventory SET quantity=quantity-?,updated_at=? WHERE product_id=? AND warehouse_id=? AND quantity>=?',
        qty, now, item.product_id, item.warehouse_id, qty,
      );
      await tx.runAsync(
        "INSERT INTO stock_movements(id,idempotency_key,product_id,warehouse_id,check_id,type,quantity,note,user_id,user_name,created_at,updated_at) VALUES(?,?,?,?,?,'sale',?,?,?,?,?,?)",
        movementId, movementId, item.product_id, item.warehouse_id, check.id, -qty,
        'Satış ' + check.check_number, 'local-admin', input.userName, now, now,
      );
      await queueOutbox(tx, {
        type: 'stock_movement', entityId: movementId, operation: 'create', key: movementId, order: 30, now,
        payload: { id: movementId, checkId: check.id, productId: item.product_id, warehouseId: item.warehouse_id, type: 'sale', quantity: -qty, createdAt: now },
      });
    }

    const paidAmount = cash + card;
    if (paidAmount < subtotal && !input.customerId) throw new Error('Kalan borç için müşteri seçin.');
    const paymentStatus = paidAmount >= subtotal ? 'paid' : paidAmount > 0 ? 'partial' : 'unpaid';
    const storedPaymentType = input.paymentType === 'mixed' ? 'credit' : input.paymentType;
    await tx.runAsync(
      "UPDATE checks SET status='completed',subtotal_minor=?,grand_total_minor=?,initial_payment_type=?,payment_status=?,customer_id=?,completed_at=?,updated_at=?,completed_idempotency_key=? WHERE id=? AND status='active'",
      subtotal, subtotal, storedPaymentType, paymentStatus, input.customerId ?? null, now, now, input.idempotencyKey, check.id,
    );
    const initialPayments: Array<{ id: string; amountMinor: number; method: PaymentMethod; idempotencyKey: string; createdAt: string }> = [];
    for (const [method, amount] of [['cash', cash], ['card', card]] as const) {
      if (amount === 0) continue;
      const paymentId = uid(); const key = input.idempotencyKey + ':' + method;
      await tx.runAsync(
        'INSERT INTO payments(id,check_id,amount_minor,payment_method,created_at,updated_at,idempotency_key) VALUES(?,?,?,?,?,?,?)',
        paymentId, check.id, amount, method, now, now, key,
      );
      initialPayments.push({ id: paymentId, amountMinor: amount, method, idempotencyKey: key, createdAt: now });
      await queueOutbox(tx, {
        type: 'payment', entityId: paymentId, operation: 'create', key, order: 40, now,
        payload: { id: paymentId, checkId: check.id, amountMinor: amount, method, createdAt: now },
      });
    }
    const savedItems = items.map((item: any) => ({
      productId: item.product_id, warehouseId: item.warehouse_id,
      id: item.id, name: item.product_name_snapshot, barcode: item.barcode_snapshot, unit: item.unit_snapshot,
      quantity: item.quantity, unitPriceMinor: item.unit_price_minor, lineTotalMinor: item.line_total_minor,
      movementId: saleMovementIds.get(item.id), movementCreatedAt: now, userName: input.userName,
    }));
    await queueOutbox(tx, {
      type: 'check', entityId: check.id, operation: 'create', key: input.idempotencyKey, order: 25, now,
      payload: { id: check.id, checkNumber: check.check_number, status: 'completed', customerId: input.customerId ?? null, totalMinor: subtotal, initialPaymentType: storedPaymentType, paymentStatus, items: savedItems, payments: initialPayments, idempotencyKey: input.idempotencyKey, completedAt: now },
    });
    await newActiveCheck(tx, now);
    const saved = await loadCheck(tx, check.id); if (!saved) throw new Error('Tamamlanan çek okunamadı.'); return saved;
  });
}

export async function addPayment(input: {
  checkId: string; amountMinor: number; method: PaymentMethod; idempotencyKey: string;
}): Promise<void> {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) throw new Error('Ödeme sıfırdan büyük olmalıdır.');
  const db = await getDb(); const now = new Date().toISOString();
  await db.withExclusiveTransactionAsync(async (tx) => {
    const prior = await tx.getFirstAsync<{ id: string }>('SELECT id FROM payments WHERE idempotency_key=?', input.idempotencyKey);
    if (prior) return;
    const check = await tx.getFirstAsync<any>("SELECT * FROM checks WHERE id=? AND status='completed'", input.checkId);
    if (!check) throw new Error('Tamamlanmış çek bulunamadı.');
    if (!check.customer_id) throw new Error('Ödeme takibi için çek bir müşteriye bağlı olmalıdır.');
    const paid = await tx.getFirstAsync<{ total: number }>('SELECT COALESCE(SUM(amount_minor),0) total FROM payments WHERE check_id=?', input.checkId);
    const current = paid?.total ?? 0;
    if (current + input.amountMinor > check.grand_total_minor) throw new Error('Ödeme kalan borcu aşamaz.');
    const paymentId = uid();
    await tx.runAsync(
      'INSERT INTO payments(id,check_id,amount_minor,payment_method,created_at,updated_at,idempotency_key) VALUES(?,?,?,?,?,?,?)',
      paymentId, input.checkId, input.amountMinor, input.method, now, now, input.idempotencyKey,
    );
    const next = current + input.amountMinor;
    const status = next >= check.grand_total_minor ? 'paid' : 'partial';
    await tx.runAsync('UPDATE checks SET payment_status=?,updated_at=? WHERE id=?', status, now, input.checkId);
    await queueOutbox(tx, { type: 'payment', entityId: paymentId, operation: 'create', key: input.idempotencyKey, order: 40, now, payload: { id: paymentId, checkId: input.checkId, amountMinor: input.amountMinor, method: input.method, createdAt: now } });
    await queueOutbox(tx, { type: 'check', entityId: input.checkId, operation: 'update', key: input.idempotencyKey + ':check', order: 50, now, payload: { id: input.checkId, paymentStatus: status } });
  });
}

export async function getCheckPayments(checkId: string) {
  const db = await getDb();
  return db.getAllAsync<any>('SELECT id,amount_minor,payment_method,created_at FROM payments WHERE check_id=? ORDER BY created_at,id', checkId);
}
