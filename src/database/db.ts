import * as SQLite from 'expo-sqlite';
import * as Crypto from 'expo-crypto';
import AsyncStorage from '@react-native-async-storage/async-storage';

const SCHEMA_VERSION = 5;
const DATABASE_ACCOUNT_KEY = 'stock.sqliteAccount';
let dbPromise: Promise<SQLite.SQLiteDatabase> | undefined;
let accountLoadPromise: Promise<void> | undefined;
let databaseName = 'warehouse-guest.db';

export const uid = () => Crypto.randomUUID();

const schemaStatements = [
  "CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','manager','staff')), password_hash TEXT, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS warehouses(id TEXT PRIMARY KEY, name TEXT NOT NULL, code TEXT NOT NULL UNIQUE, address TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT)",
  "CREATE TABLE IF NOT EXISTS categories(id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS products(id TEXT PRIMARY KEY, name TEXT NOT NULL, code TEXT NOT NULL UNIQUE, barcode TEXT UNIQUE, barcode_type TEXT, category_id TEXT REFERENCES categories(id), category TEXT NOT NULL DEFAULT '', brand TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', unit TEXT NOT NULL DEFAULT 'Adet', purchase_price REAL NOT NULL DEFAULT 0 CHECK(purchase_price>=0), sale_price REAL NOT NULL DEFAULT 0 CHECK(sale_price>=0), min_stock REAL NOT NULL DEFAULT 0 CHECK(min_stock>=0), image_uri TEXT, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT, sync_status TEXT NOT NULL DEFAULT 'pending', server_id TEXT)",
  "CREATE TABLE IF NOT EXISTS inventory(product_id TEXT NOT NULL REFERENCES products(id), warehouse_id TEXT NOT NULL REFERENCES warehouses(id), quantity REAL NOT NULL DEFAULT 0 CHECK(quantity>=0), updated_at TEXT NOT NULL, PRIMARY KEY(product_id,warehouse_id))",
  "CREATE TABLE IF NOT EXISTS stock_movements(id TEXT PRIMARY KEY, idempotency_key TEXT NOT NULL UNIQUE, product_id TEXT NOT NULL REFERENCES products(id), warehouse_id TEXT NOT NULL REFERENCES warehouses(id), type TEXT NOT NULL CHECK(type IN ('in','out','adjustment','transfer')), quantity REAL NOT NULL CHECK((type='adjustment' AND quantity>=0) OR (type IN ('in','out','transfer') AND quantity>0)), note TEXT NOT NULL DEFAULT '', user_id TEXT REFERENCES users(id), user_name TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, sync_status TEXT NOT NULL DEFAULT 'pending', server_id TEXT)",
  "CREATE TABLE IF NOT EXISTS sync_outbox(id TEXT PRIMARY KEY, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, operation TEXT NOT NULL, payload TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_retry_at TEXT, acknowledged_at TEXT, created_at TEXT NOT NULL, UNIQUE(entity_type,entity_id,operation))",
];

const rebuildMovementTableStatements = [
  "CREATE TABLE stock_movements_v2(id TEXT PRIMARY KEY, idempotency_key TEXT NOT NULL UNIQUE, product_id TEXT NOT NULL REFERENCES products(id), warehouse_id TEXT NOT NULL REFERENCES warehouses(id), type TEXT NOT NULL CHECK(type IN ('in','out','adjustment','transfer')), quantity REAL NOT NULL CHECK((type='adjustment' AND quantity>=0) OR (type IN ('in','out','transfer') AND quantity>0)), note TEXT NOT NULL DEFAULT '', user_id TEXT REFERENCES users(id), user_name TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, sync_status TEXT NOT NULL DEFAULT 'pending', server_id TEXT)",
  "INSERT INTO stock_movements_v2(id,idempotency_key,product_id,warehouse_id,type,quantity,note,user_id,user_name,created_at,sync_status,server_id) SELECT id,idempotency_key,product_id,warehouse_id,type,quantity,note,user_id,user_name,created_at,sync_status,server_id FROM stock_movements",
  'DROP TABLE stock_movements',
  'ALTER TABLE stock_movements_v2 RENAME TO stock_movements',
];

const salesTables = [
  "CREATE TABLE IF NOT EXISTS customers(id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT, synced INTEGER NOT NULL DEFAULT 0)",
  "CREATE TABLE IF NOT EXISTS checks(id TEXT PRIMARY KEY, check_number TEXT NOT NULL UNIQUE, status TEXT NOT NULL CHECK(status IN ('active','completed','cancelled')), subtotal_minor INTEGER NOT NULL DEFAULT 0 CHECK(subtotal_minor>=0), discount_total_minor INTEGER NOT NULL DEFAULT 0 CHECK(discount_total_minor>=0), grand_total_minor INTEGER NOT NULL DEFAULT 0 CHECK(grand_total_minor>=0), initial_payment_type TEXT CHECK(initial_payment_type IN ('cash','card','credit')), payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK(payment_status IN ('unpaid','partial','paid')), customer_id TEXT REFERENCES customers(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT, synced INTEGER NOT NULL DEFAULT 0, idempotency_key TEXT NOT NULL UNIQUE, completed_idempotency_key TEXT UNIQUE)",
  "CREATE TABLE IF NOT EXISTS check_items(id TEXT PRIMARY KEY, check_id TEXT NOT NULL REFERENCES checks(id) ON DELETE CASCADE, product_id TEXT NOT NULL REFERENCES products(id), warehouse_id TEXT NOT NULL REFERENCES warehouses(id), product_name_snapshot TEXT NOT NULL, barcode_snapshot TEXT, unit_snapshot TEXT NOT NULL, quantity REAL NOT NULL CHECK(quantity>0), unit_price_minor INTEGER NOT NULL CHECK(unit_price_minor>=0), line_total_minor INTEGER NOT NULL CHECK(line_total_minor>=0), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, synced INTEGER NOT NULL DEFAULT 0, UNIQUE(check_id,product_id,warehouse_id))",
  "CREATE TABLE IF NOT EXISTS payments(id TEXT PRIMARY KEY, check_id TEXT NOT NULL REFERENCES checks(id), amount_minor INTEGER NOT NULL CHECK(amount_minor>0), payment_method TEXT NOT NULL CHECK(payment_method IN ('cash','card')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, synced INTEGER NOT NULL DEFAULT 0, idempotency_key TEXT NOT NULL UNIQUE)",
];

type DatabaseTransaction = Parameters<Parameters<SQLite.SQLiteDatabase['withExclusiveTransactionAsync']>[0]>[0];

async function ensureColumn(
  tx: DatabaseTransaction,
  table: string,
  column: string,
  definition: string,
): Promise<void> {
  const columns = await tx.getAllAsync<{ name: string }>('PRAGMA table_info(' + table + ')');
  if (!columns.some((entry) => entry.name === column)) {
    await tx.execAsync('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + definition);
  }
}

const rebuildMovementTableV3 = [
  "CREATE TABLE stock_movements_v3(id TEXT PRIMARY KEY, idempotency_key TEXT NOT NULL UNIQUE, product_id TEXT NOT NULL REFERENCES products(id), warehouse_id TEXT NOT NULL REFERENCES warehouses(id), check_id TEXT REFERENCES checks(id), type TEXT NOT NULL CHECK(type IN ('in','out','adjustment','transfer','sale')), quantity REAL NOT NULL CHECK((type='adjustment' AND quantity>=0) OR (type='sale' AND quantity<0) OR (type IN ('in','out','transfer') AND quantity>0)), note TEXT NOT NULL DEFAULT '', user_id TEXT REFERENCES users(id), user_name TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT '', sync_status TEXT NOT NULL DEFAULT 'pending', server_id TEXT)",
  'INSERT INTO stock_movements_v3(id,idempotency_key,product_id,warehouse_id,type,quantity,note,user_id,user_name,created_at,updated_at,sync_status,server_id) SELECT id,idempotency_key,product_id,warehouse_id,type,quantity,note,user_id,user_name,created_at,created_at,sync_status,server_id FROM stock_movements',
  'DROP TABLE stock_movements',
  'ALTER TABLE stock_movements_v3 RENAME TO stock_movements',
];

async function initializeDatabase(): Promise<SQLite.SQLiteDatabase> {
  const db = await SQLite.openDatabaseAsync(databaseName);

  try {
    await db.execAsync('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    await db.withExclusiveTransactionAsync(async (tx) => {
      const now = new Date().toISOString();
      for (const statement of schemaStatements) {
        await tx.execAsync(statement);
      }

      const versionRow = await tx.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
      const version = versionRow?.user_version ?? 0;
      if (version < 1) {
        const productColumns = await tx.getAllAsync<{ name: string }>('PRAGMA table_info(products)');
        if (!productColumns.some((column) => column.name === 'barcode_type')) {
          await tx.execAsync('ALTER TABLE products ADD COLUMN barcode_type TEXT');
        }
      }

      if (version < 2) {
        for (const statement of rebuildMovementTableStatements) {
          await tx.execAsync(statement);
        }
      }

      if (version < 3) {
        for (const statement of salesTables) await tx.execAsync(statement);
        for (const statement of rebuildMovementTableV3) await tx.execAsync(statement);
        await ensureColumn(tx, 'sync_outbox', 'status', "TEXT NOT NULL DEFAULT 'queued'");
        await ensureColumn(tx, 'sync_outbox', 'idempotency_key', 'TEXT');
        await ensureColumn(tx, 'sync_outbox', 'last_error', 'TEXT');
        await ensureColumn(tx, 'sync_outbox', 'updated_at', "TEXT NOT NULL DEFAULT ''");
        await ensureColumn(tx, 'sync_outbox', 'entity_type_order', 'INTEGER NOT NULL DEFAULT 0');
        await tx.execAsync(
          "UPDATE sync_outbox SET status='queued',idempotency_key=COALESCE(idempotency_key,id),updated_at=CASE WHEN updated_at='' THEN created_at ELSE updated_at END",
        );
        await tx.execAsync("UPDATE sync_outbox SET entity_type_order=CASE entity_type WHEN 'warehouse' THEN 5 WHEN 'category' THEN 10 WHEN 'customer' THEN 10 WHEN 'product' THEN 20 WHEN 'inventory' THEN 24 WHEN 'check' THEN 25 WHEN 'stock_movement' THEN 30 WHEN 'payment' THEN 40 ELSE 50 END");
        const oldProducts = await tx.getAllAsync<any>("SELECT * FROM products WHERE active=1 AND deleted_at IS NULL");
        for (const product of oldProducts) {
          const pending = await tx.getFirstAsync<{ id: string }>("SELECT id FROM sync_outbox WHERE entity_type='product' AND entity_id=? AND operation IN ('create','update') LIMIT 1", product.id);
          if (!pending) await tx.runAsync(
            "INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at,updated_at,status,idempotency_key,entity_type_order) VALUES(?,?,?,'create',?,?,?,'queued',?,20)",
            uid(), 'product', product.id, JSON.stringify({ id: product.id, name: product.name, code: product.code, barcode: product.barcode, barcodeType: product.barcode_type, category: product.category, brand: product.brand, description: product.description, unit: product.unit, purchasePrice: product.purchase_price, salePrice: product.sale_price, minStock: product.min_stock, imageUri: product.image_uri, active: !!product.active, createdAt: product.created_at, updatedAt: product.updated_at }), now, now, uid(),
          );
        }
        const oldMovements = await tx.getAllAsync<any>('SELECT * FROM stock_movements');
        for (const movement of oldMovements) {
          const pending = await tx.getFirstAsync<{ id: string }>("SELECT id FROM sync_outbox WHERE entity_type='stock_movement' AND entity_id=? AND operation='create'", movement.id);
          if (!pending) await tx.runAsync(
            "INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at,updated_at,status,idempotency_key,entity_type_order) VALUES(?,?,?,'create',?,?,?,'queued',?,30)",
            uid(), 'stock_movement', movement.id, JSON.stringify({ id: movement.id, productId: movement.product_id, warehouseId: movement.warehouse_id, checkId: movement.check_id ?? null, type: movement.type, quantity: movement.quantity, note: movement.note, userName: movement.user_name, createdAt: movement.created_at }), now, now, movement.id,
          );
        }
        const initialInventory = await tx.getAllAsync<any>('SELECT product_id,warehouse_id,quantity,updated_at FROM inventory');
        for (const inventory of initialInventory) await tx.runAsync(
          "INSERT OR IGNORE INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at,updated_at,status,idempotency_key,entity_type_order) VALUES(?,'inventory',?,'snapshot',?,?,?,'queued',?,24)",
          uid(), uid(), JSON.stringify({ productId: inventory.product_id, warehouseId: inventory.warehouse_id, quantity: inventory.quantity, snapshotAt: now }), now, now, uid(),
        );
        await tx.execAsync('CREATE UNIQUE INDEX IF NOT EXISTS idx_checks_single_active ON checks(status) WHERE status=\'active\'');
        await tx.execAsync('CREATE INDEX IF NOT EXISTS idx_checks_created ON checks(created_at DESC)');
        await tx.execAsync('CREATE INDEX IF NOT EXISTS idx_checks_customer ON checks(customer_id,status)');
        await tx.execAsync('CREATE INDEX IF NOT EXISTS idx_check_items_check ON check_items(check_id)');
        await tx.execAsync('CREATE INDEX IF NOT EXISTS idx_payments_check ON payments(check_id,created_at)');
        await tx.execAsync('CREATE INDEX IF NOT EXISTS idx_movements_check ON stock_movements(check_id)');
        await tx.execAsync("CREATE INDEX IF NOT EXISTS idx_outbox_status_created ON sync_outbox(status,created_at)");
        await tx.execAsync('CREATE UNIQUE INDEX IF NOT EXISTS idx_outbox_idempotency ON sync_outbox(idempotency_key) WHERE idempotency_key IS NOT NULL');
      }

      if (version < 4) {
        await ensureColumn(tx, 'products', 'image_uri', 'TEXT');
        await tx.execAsync('CREATE UNIQUE INDEX IF NOT EXISTS idx_outbox_idempotency ON sync_outbox(idempotency_key) WHERE idempotency_key IS NOT NULL');
        await tx.execAsync("UPDATE sync_outbox SET entity_type_order=CASE entity_type WHEN 'warehouse' THEN 5 WHEN 'category' THEN 10 WHEN 'customer' THEN 10 WHEN 'product' THEN 20 WHEN 'inventory' THEN 24 WHEN 'check' THEN 25 WHEN 'stock_movement' THEN 30 WHEN 'payment' THEN 40 ELSE 50 END");
        const products = await tx.getAllAsync<any>("SELECT * FROM products WHERE active=1 AND deleted_at IS NULL");
        for (const product of products) {
          const queued = await tx.getFirstAsync<{ id: string }>("SELECT id FROM sync_outbox WHERE entity_type='product' AND entity_id=? AND operation IN ('create','update') LIMIT 1", product.id);
          if (!queued) await tx.runAsync(
            "INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at,updated_at,status,idempotency_key,entity_type_order) VALUES(?,?,?,'create',?,?,?,'queued',?,20)",
            uid(), 'product', product.id, JSON.stringify({ id: product.id, name: product.name, code: product.code, barcode: product.barcode, barcodeType: product.barcode_type, category: product.category, brand: product.brand, description: product.description, unit: product.unit, purchasePrice: product.purchase_price, salePrice: product.sale_price, minStock: product.min_stock, imageUri: product.image_uri, active: !!product.active, createdAt: product.created_at, updatedAt: product.updated_at }), now, now, uid(),
          );
        }
        const movements = await tx.getAllAsync<any>('SELECT * FROM stock_movements');
        for (const movement of movements) {
          const queued = await tx.getFirstAsync<{ id: string }>("SELECT id FROM sync_outbox WHERE entity_type='stock_movement' AND entity_id=? AND operation='create'", movement.id);
          if (!queued) await tx.runAsync(
            "INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at,updated_at,status,idempotency_key,entity_type_order) VALUES(?,?,?,'create',?,?,?,'queued',?,30)",
            uid(), 'stock_movement', movement.id, JSON.stringify({ id: movement.id, productId: movement.product_id, warehouseId: movement.warehouse_id, checkId: movement.check_id ?? null, type: movement.type, quantity: movement.quantity, note: movement.note, userName: movement.user_name, createdAt: movement.created_at }), now, now, movement.id,
          );
        }
        const snapshotEvents = await tx.getAllAsync<{ payload: string }>("SELECT payload FROM sync_outbox WHERE entity_type='inventory' AND operation='snapshot'");
        const snapshotKeys = new Set(snapshotEvents.map(event => {
          try { const payload = JSON.parse(event.payload); return payload.productId + ':' + payload.warehouseId; }
          catch { return ''; }
        }));
        const inventories = await tx.getAllAsync<any>('SELECT product_id,warehouse_id,quantity FROM inventory');
        for (const inventory of inventories) {
          const key = inventory.product_id + ':' + inventory.warehouse_id;
          if (snapshotKeys.has(key)) continue;
          await tx.runAsync(
            "INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at,updated_at,status,idempotency_key,entity_type_order) VALUES(?,'inventory',?,'snapshot',?,?,?,'queued',?,24)",
            uid(), uid(), JSON.stringify({ productId: inventory.product_id, warehouseId: inventory.warehouse_id, quantity: inventory.quantity, snapshotAt: now }), now, now, uid(),
          );
        }
      }

      if (version < 5) {
        await ensureColumn(tx, 'warehouses', 'server_id', 'TEXT');
        await tx.execAsync('CREATE UNIQUE INDEX IF NOT EXISTS idx_warehouses_server_id ON warehouses(server_id) WHERE server_id IS NOT NULL');
      }

      await tx.execAsync(
        'CREATE INDEX IF NOT EXISTS idx_products_search ON products(name,code,barcode); ' +
          'CREATE INDEX IF NOT EXISTS idx_movements_date ON stock_movements(created_at); ' +
          'CREATE INDEX IF NOT EXISTS idx_movements_product ON stock_movements(product_id);',
      );

      const duplicateBarcode = await tx.getFirstAsync<{ barcode: string }>(
        "SELECT barcode FROM products WHERE barcode IS NOT NULL AND barcode <> '' GROUP BY barcode HAVING COUNT(*) > 1 LIMIT 1",
      );
      if (!duplicateBarcode) {
        await tx.execAsync(
          "CREATE UNIQUE INDEX IF NOT EXISTS idx_products_barcode_unique ON products(barcode) WHERE barcode IS NOT NULL AND barcode <> ''",
        );
      }

      await tx.runAsync(
        'INSERT OR IGNORE INTO warehouses(id,name,code,address,description,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
        uid(),
        'Ana Depo',
        'ANA-001',
        '',
        'Varsayılan depo',
        1,
        now,
        now,
      );
      await tx.runAsync(
        'INSERT OR IGNORE INTO users(id,name,role,created_at) VALUES(?,?,?,?)',
        'local-admin',
        'Yönetici',
        'admin',
        now,
      );
      await tx.runAsync(
        'INSERT OR IGNORE INTO categories(id,name,created_at) VALUES(?,?,?)',
        'general',
        'Genel',
        now,
      );

      const warehouses = await tx.getAllAsync<{ id: string; name: string; code: string; address: string; description: string; active: number }>(
        'SELECT id,name,code,address,description,active FROM warehouses WHERE deleted_at IS NULL',
      );
      for (const warehouse of warehouses) {
        const queued = await tx.getFirstAsync<{ id: string }>("SELECT id FROM sync_outbox WHERE entity_type='warehouse' AND entity_id=? AND operation='create'", warehouse.id);
        if (!queued) await tx.runAsync(
          "INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at,updated_at,status,idempotency_key,entity_type_order) VALUES(?,?,?,'create',?,?,?,'queued',?,5)",
          uid(), 'warehouse', warehouse.id, JSON.stringify(warehouse), now, now, warehouse.id,
        );
      }
      const categories = await tx.getAllAsync<{ id: string; name: string }>('SELECT id,name FROM categories');
      for (const category of categories) {
        const queued = await tx.getFirstAsync<{ id: string }>("SELECT id FROM sync_outbox WHERE entity_type='category' AND entity_id=? AND operation='create'", category.id);
        if (!queued) await tx.runAsync(
          "INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at,updated_at,status,idempotency_key,entity_type_order) VALUES(?,?,?,'create',?,?,?,'queued',?,10)",
          uid(), 'category', category.id, JSON.stringify(category), now, now, category.id,
        );
      }

      if (version < SCHEMA_VERSION) {
        await tx.execAsync('PRAGMA user_version = ' + SCHEMA_VERSION);
      }
    });

    return db;
  } catch (error) {
    await db.closeAsync();
    throw error;
  }
}

export function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (!accountLoadPromise) {
    accountLoadPromise = AsyncStorage.getItem(DATABASE_ACCOUNT_KEY).then((accountId) => {
      databaseName = accountId ? `warehouse-account-${accountId.replace(/[^a-zA-Z0-9_-]/g, '')}.db` : 'warehouse-guest.db';
    });
  }
  if (!dbPromise) {
    dbPromise = accountLoadPromise.then(() => initializeDatabase()).catch((error) => {
      dbPromise = undefined;
      throw error;
    });
  }
  return dbPromise;
}

/** Switch local data to a database file owned by the authenticated server account. */
export async function setDatabaseAccount(accountId: string | null): Promise<void> {
  if (dbPromise) {
    try {
      const openDatabase = await dbPromise;
      await openDatabase.closeAsync();
    } catch {
      // A failed database open should not prevent changing to the correct account partition.
    }
  }
  dbPromise = undefined;
  accountLoadPromise = Promise.resolve();
  const cleanId = accountId?.replace(/[^a-zA-Z0-9_-]/g, '') ?? '';
  databaseName = cleanId ? `warehouse-account-${cleanId}.db` : 'warehouse-guest.db';
  await AsyncStorage.setItem(DATABASE_ACCOUNT_KEY, cleanId);
  await getDb();
}
