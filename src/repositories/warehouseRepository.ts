import { getDb, uid } from '@/database/db';
import { requirePermission } from '@/services/permissions';
import type { Role } from '@/types/models';

export type Warehouse = {
  id: string;
  name: string;
  code: string;
  address: string;
  description: string;
};

export type WarehouseInput = Omit<Warehouse, 'id'>;

export const warehouseRepository = {
  async listActive(): Promise<Warehouse[]> {
    const db = await getDb();
    return db.getAllAsync<Warehouse>(
      'SELECT id,name,code,address,description FROM warehouses WHERE active=1 AND deleted_at IS NULL ORDER BY name COLLATE NOCASE',
    );
  },

  async create(input: WarehouseInput, role: Role): Promise<void> {
    requirePermission(role, 'warehouse.write');
    const name = input.name.trim();
    const code = input.code.trim().toUpperCase();
    if (!name || !code) throw new Error('Depo adı ve kodu zorunludur.');

    const db = await getDb();
    const now = new Date().toISOString();
    const id = uid();
    const payload = { id, name, code, address: input.address.trim(), description: input.description.trim(), active: true };
    await db.withExclusiveTransactionAsync(async tx => {
      await tx.runAsync('INSERT INTO warehouses(id,name,code,address,description,active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)', id, name, code, payload.address, payload.description, now, now);
      await tx.runAsync("INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at,updated_at,status,idempotency_key,entity_type_order) VALUES(?,?,?,'create',?,?,?,'queued',?,5)", uid(), 'warehouse', id, JSON.stringify(payload), now, now, id);
    });
  },
};
