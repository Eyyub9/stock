import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';

const source = readFileSync(new URL('../src/database/db.ts', import.meta.url), 'utf8');
function statements(name) {
  const match = source.match(new RegExp(`const ${name} = (\\[[\\s\\S]*?\\]);`));
  assert.ok(match, `Could not find ${name} in db.ts`);
  return vm.runInNewContext(match[1]);
}

const db = new DatabaseSync(':memory:');
db.exec('PRAGMA foreign_keys = ON');
for (const sql of statements('schemaStatements')) db.exec(sql);
db.prepare("INSERT INTO users(id,name,role,created_at) VALUES('local-admin','Admin','admin','2026-01-01T00:00:00Z')").run();
db.prepare("INSERT INTO categories(id,name,created_at) VALUES('cat-1','Tools','2026-01-01T00:00:00Z')").run();
db.prepare("INSERT INTO warehouses(id,name,code,created_at,updated_at) VALUES('wh-1','Main','MAIN','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')").run();
db.prepare("INSERT INTO products(id,name,code,category_id,category,unit,sale_price,created_at,updated_at) VALUES('p-1','Drill','D-1','cat-1','Tools','Adet',25,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')").run();
db.prepare("INSERT INTO inventory(product_id,warehouse_id,quantity,updated_at) VALUES('p-1','wh-1',10,'2026-01-01T00:00:00Z')").run();
db.prepare("INSERT INTO stock_movements(id,idempotency_key,product_id,warehouse_id,type,quantity,created_at) VALUES('m-1','m-1','p-1','wh-1','in',10,'2026-01-01T00:00:00Z')").run();
db.prepare("INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at) VALUES('o-1','stock_movement','m-1','create','{}','2026-01-01T00:00:00Z')").run();
db.exec('PRAGMA user_version = 2');

for (const sql of statements('salesTables')) db.exec(sql);
for (const sql of statements('rebuildMovementTableV3')) db.exec(sql);
const addedOutboxColumns = [
  ['status', "TEXT NOT NULL DEFAULT 'queued'"],
  ['idempotency_key', 'TEXT'],
  ['last_error', 'TEXT'],
  ['updated_at', "TEXT NOT NULL DEFAULT ''"],
  ['entity_type_order', 'INTEGER NOT NULL DEFAULT 0'],
];
for (const [name, definition] of addedOutboxColumns) {
  const columns = db.prepare('PRAGMA table_info(sync_outbox)').all();
  if (!columns.some(column => column.name === name)) db.exec(`ALTER TABLE sync_outbox ADD COLUMN ${name} ${definition}`);
}
db.exec("UPDATE sync_outbox SET status='queued',idempotency_key=COALESCE(idempotency_key,id),updated_at=created_at");
db.exec('CREATE UNIQUE INDEX idx_outbox_idempotency ON sync_outbox(idempotency_key) WHERE idempotency_key IS NOT NULL');
db.exec("CREATE UNIQUE INDEX idx_checks_single_active ON checks(status) WHERE status='active'");
db.exec('ALTER TABLE warehouses ADD COLUMN server_id TEXT');
db.exec('CREATE UNIQUE INDEX idx_warehouses_server_id ON warehouses(server_id) WHERE server_id IS NOT NULL');
db.exec('PRAGMA user_version = 5');

assert.equal(db.prepare("SELECT name FROM products WHERE id='p-1'").get().name, 'Drill');
assert.equal(db.prepare("SELECT quantity FROM inventory WHERE product_id='p-1' AND warehouse_id='wh-1'").get().quantity, 10);
assert.equal(db.prepare("SELECT quantity,type FROM stock_movements WHERE id='m-1'").get().quantity, 10);
assert.equal(db.prepare("SELECT status,attempts FROM sync_outbox WHERE id='o-1'").get().status, 'queued');
assert.equal(db.prepare('PRAGMA user_version').get().user_version, 5);
assert.ok(db.prepare('PRAGMA table_info(warehouses)').all().some(column => column.name === 'server_id'));

db.prepare("INSERT INTO checks(id,check_number,status,grand_total_minor,initial_payment_type,customer_id,created_at,updated_at,idempotency_key,completed_idempotency_key) VALUES('c-1','C-1','completed',5000,'credit',NULL,'2026-01-02T00:00:00Z','2026-01-02T00:00:00Z','check-1','check-1')").run();
db.prepare("INSERT INTO stock_movements(id,idempotency_key,product_id,warehouse_id,check_id,type,quantity,created_at,updated_at) VALUES('m-sale','m-sale','p-1','wh-1','c-1','sale',-2,'2026-01-02T00:00:00Z','2026-01-02T00:00:00Z')").run();
assert.throws(() => db.prepare("INSERT INTO stock_movements(id,idempotency_key,product_id,warehouse_id,type,quantity,created_at) VALUES('m-bad','m-bad','p-1','wh-1','out',-1,'2026-01-02T00:00:00Z')").run());

db.exec('BEGIN');
assert.throws(() => db.prepare("UPDATE inventory SET quantity=-1 WHERE product_id='p-1' AND warehouse_id='wh-1'").run());
db.exec('ROLLBACK');
assert.equal(db.prepare("SELECT quantity FROM inventory WHERE product_id='p-1'").get().quantity, 10);
assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stock_movements').get().count, 2);

db.close();
console.log('SQLite migration, retained rows, sale movement constraints, and rollback checks passed.');
