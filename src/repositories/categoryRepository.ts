import { getDb, uid } from '@/database/db';
import { requirePermission } from '@/services/permissions';
import type { Role } from '@/types/models';

export type Category = {
  id: string;
  name: string;
};

export const categoryRepository = {
  async list(): Promise<Category[]> {
    const db = await getDb();
    return db.getAllAsync<Category>(
      "SELECT id,name FROM categories UNION SELECT 'legacy:' || category AS id,category AS name FROM products WHERE category IS NOT NULL AND category<>'' AND category_id IS NULL AND category COLLATE NOCASE NOT IN (SELECT name COLLATE NOCASE FROM categories) ORDER BY name COLLATE NOCASE",
    );
  },

  async create(name: string, role: Role): Promise<void> {
    requirePermission(role, 'product.write');
    const trimmedName = name.trim();
    if (!trimmedName) throw new Error('Kategori adı zorunludur.');

    const db = await getDb();
    const existing = await db.getFirstAsync<{ id: string }>(
      'SELECT id FROM categories WHERE name=? COLLATE NOCASE UNION ALL SELECT id FROM products WHERE category=? COLLATE NOCASE LIMIT 1',
      [trimmedName, trimmedName],
    );
    if (existing) throw new Error('Bu kategori zaten kayıtlı.');

    const id = uid(); const now = new Date().toISOString();
    await db.withExclusiveTransactionAsync(async tx => {
      await tx.runAsync('INSERT INTO categories(id,name,created_at) VALUES(?,?,?)', id, trimmedName, now);
      await tx.runAsync("INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at,updated_at,status,idempotency_key,entity_type_order) VALUES(?,?,?,'create',?,?,?,'queued',?,10)", uid(), 'category', id, JSON.stringify({ id, name: trimmedName }), now, now, id);
    });
  },
};


