import { getDb, uid } from '@/database/db';
import type { Product, ProductBarcodeType, Role } from '@/types/models';
import { z } from 'zod';
import { requirePermission } from '@/services/permissions';

export const productInputSchema = z.object({
  name: z.string().trim().min(1, 'Ürün adı zorunludur.'),
  code: z.string().trim().min(1, 'Ürün kodu zorunludur.'),
  // Barkod içeriği ham metin olarak korunur; özellikle baştaki sıfırlar değiştirilmez.
  barcode: z.string().nullable().optional(),
  barcodeType: z.enum(['ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'qr']).nullable().optional(),
  category: z.string().trim().min(1, 'Kategori zorunludur.').default('Genel'),
  brand: z.string().trim().default(''),
  description: z.string().trim().default(''),
  unit: z.string().trim().min(1),
  purchasePrice: z.number().min(0),
  salePrice: z.number().min(0),
  minStock: z.number().min(0),
  imageUri: z.string().nullable().optional(),
});

export type ProductInput = z.infer<typeof productInputSchema>;

const mapProduct = (row: any): Product => ({
  id: row.id,
  name: row.name,
  code: row.code,
  barcode: row.barcode,
  barcodeType: (row.barcode_type ?? null) as ProductBarcodeType | null,
  category: row.category,
  brand: row.brand,
  description: row.description,
  unit: row.unit,
  purchasePrice: row.purchase_price,
  salePrice: row.sale_price,
  minStock: row.min_stock,
  imageUri: row.image_uri ?? null,
  active: row.active,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export const productRepository = {
  async list(search = ''): Promise<Product[]> {
    const db = await getDb();
    const query = '%' + search.trim() + '%';
    const rows = await db.getAllAsync<any>(
      'SELECT * FROM products WHERE deleted_at IS NULL AND active=1 AND (name LIKE ? OR code LIKE ? OR barcode LIKE ?) ORDER BY name COLLATE NOCASE',
      [query, query, query],
    );
    return rows.map(mapProduct);
  },

  async findByBarcode(barcode: string): Promise<Product | null> {
    if (barcode.length === 0 || barcode.trim().length === 0) return null;

    const db = await getDb();
    const rows = await db.getAllAsync<any>(
      'SELECT * FROM products WHERE barcode=? AND deleted_at IS NULL AND active=1 LIMIT 2',
      [barcode],
    );
    if (rows.length > 1) {
      throw new Error('Bu barkod birden fazla eski üründe kayıtlı. Ürün kayıtlarını kontrol edin.');
    }
    return rows[0] ? mapProduct(rows[0]) : null;
  },

  async get(id: string): Promise<Product | null> {
    const db = await getDb();
    const row = await db.getFirstAsync<any>(
      'SELECT * FROM products WHERE id=? AND deleted_at IS NULL',
      [id],
    );
    return row ? mapProduct(row) : null;
  },

  async save(input: ProductInput, role: Role, id?: string, openingStock?: { quantity: number; warehouseId: string; userName: string }): Promise<Product> {
    requirePermission(role, 'product.write');
    const value = productInputSchema.parse(input);
    const db = await getDb();
    const now = new Date().toISOString();
    const productId = id ?? uid();
    const barcode = value.barcode === '' ? null : (value.barcode ?? null);
    const barcodeType = barcode === null ? null : (value.barcodeType ?? null);
    const categoryName = value.category.trim() || 'Genel';
    const rawOpeningQuantity = !id && openingStock ? openingStock.quantity : 0;
    if (!Number.isFinite(rawOpeningQuantity) || rawOpeningQuantity < 0) throw new Error('Açılış stoğu geçerli bir sayı olmalıdır.');
    const openingQuantityMilli = Math.round((rawOpeningQuantity + Number.EPSILON) * 1000);
    if (!Number.isSafeInteger(openingQuantityMilli) || Math.abs(openingQuantityMilli / 1000 - rawOpeningQuantity) > 1e-8) {
      throw new Error('Açılış stoğu en fazla üç ondalık basamak içerebilir.');
    }
    const openingQuantity = openingQuantityMilli / 1000;

    await db.withExclusiveTransactionAsync(async (tx) => {
      let category = await tx.getFirstAsync<{ id: string; name: string }>(
        'SELECT id,name FROM categories WHERE name=? COLLATE NOCASE',
        categoryName,
      );
      if (!category) {
        const categoryId = uid();
        await tx.runAsync(
          'INSERT INTO categories(id,name,created_at) VALUES(?,?,?)',
          categoryId,
          categoryName,
          now,
        );
        category = { id: categoryId, name: categoryName };
        await tx.runAsync(
          "INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at,updated_at,status,idempotency_key,entity_type_order) VALUES(?,?,?,'create',?,?,?,'queued',?,10)",
          uid(), 'category', categoryId, JSON.stringify({ id: categoryId, name: categoryName }), now, now, categoryId,
        );
      }

      const duplicate = barcode === null
        ? null
        : await tx.getFirstAsync<{ id: string }>(
            'SELECT id FROM products WHERE barcode=? AND id<>? LIMIT 1',
            barcode,
            productId,
          );
      if (duplicate) throw new Error('Bu barkod başka bir üründe kayıtlı.');

      if (id) {
        const existing = await tx.getFirstAsync<{ id: string }>(
          'SELECT id FROM products WHERE id=? AND deleted_at IS NULL',
          productId,
        );
        if (!existing) throw new Error('Düzenlenecek ürün bulunamadı.');

        await tx.runAsync(
          "UPDATE products SET name=?,code=?,barcode=?,barcode_type=?,category_id=?,category=?,brand=?,description=?,unit=?,purchase_price=?,sale_price=?,min_stock=?,image_uri=?,updated_at=?,sync_status='pending' WHERE id=? AND deleted_at IS NULL",
          value.name,
          value.code,
          barcode,
          barcodeType,
          category.id,
          category.name,
          value.brand,
          value.description,
          value.unit,
          value.purchasePrice,
          value.salePrice,
          value.minStock,
          value.imageUri ?? null,
          now,
          productId,
        );
      } else {
        await tx.runAsync(
          'INSERT INTO products(id,name,code,barcode,barcode_type,category_id,category,brand,description,unit,purchase_price,sale_price,min_stock,image_uri,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          productId,
          value.name,
          value.code,
          barcode,
          barcodeType,
          category.id,
          category.name,
          value.brand,
          value.description,
          value.unit,
          value.purchasePrice,
          value.salePrice,
          value.minStock,
          value.imageUri ?? null,
          1,
          now,
          now,
        );
        if (openingQuantity > 0) {
          if (!openingStock?.warehouseId) throw new Error('Açılış stoku için depo seçin.');
          const warehouse = await tx.getFirstAsync<{ id: string }>(
            'SELECT id FROM warehouses WHERE id=? AND active=1 AND deleted_at IS NULL',
            openingStock.warehouseId,
          );
          if (!warehouse) throw new Error('Açılış stoku için aktif depo bulunamadı.');
          const movementId = uid();
          await tx.runAsync(
            'INSERT INTO inventory(product_id,warehouse_id,quantity,updated_at) VALUES(?,?,?,?)',
            productId, warehouse.id, openingQuantity, now,
          );
          await tx.runAsync(
            "INSERT INTO stock_movements(id,idempotency_key,product_id,warehouse_id,type,quantity,note,user_id,user_name,created_at,updated_at) VALUES(?,?,?,?,'in',?,'Açılış stoku','local-admin',?,?,?)",
            movementId, movementId, productId, warehouse.id, openingQuantity, openingStock.userName, now, now,
          );
          await tx.runAsync(
            "INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at,updated_at,status,idempotency_key,entity_type_order) VALUES(?,?,?,?,?,?,?,'queued',?,?)",
            uid(), 'stock_movement', movementId, 'create', JSON.stringify({ id: movementId, productId, warehouseId: warehouse.id, type: 'in', quantity: openingQuantity, createdAt: now }), now, now, movementId, 30,
          );
        }
      }

      const row = await tx.getFirstAsync<any>('SELECT * FROM products WHERE id=?', productId);
      if (!row) throw new Error('Ürün kaydedilemedi.');
      await tx.runAsync(
        "INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at,updated_at,status,idempotency_key,entity_type_order) VALUES(?,?,?,?,?,?,?,'queued',?,20) ON CONFLICT(entity_type,entity_id,operation) DO UPDATE SET payload=excluded.payload,created_at=excluded.created_at,updated_at=excluded.updated_at,status='queued',attempts=0,next_retry_at=NULL,last_error=NULL,idempotency_key=excluded.idempotency_key",
        uid(),
        'product',
        productId,
        id ? 'update' : 'create',
        JSON.stringify(mapProduct(row)),
        now,
        now,
        uid(),
      );
      if (value.imageUri && /^(file|content):/i.test(value.imageUri)) {
        await tx.runAsync(
          "INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at,updated_at,status,idempotency_key,entity_type_order) VALUES(?,?,?,'upload',?,?,?,'queued',?,25) ON CONFLICT(entity_type,entity_id,operation) DO UPDATE SET payload=excluded.payload,created_at=excluded.created_at,updated_at=excluded.updated_at,status='queued',attempts=0,next_retry_at=NULL,last_error=NULL,idempotency_key=excluded.idempotency_key",
          uid(), 'product_photo', productId, JSON.stringify({ productId, localUri: value.imageUri }), now, now, uid(),
        );
      }
    });

    const saved = await this.get(productId);
    if (!saved) throw new Error('Kaydedilen ürün bulunamadı.');
    return saved;
  },

  async archive(id: string, role: Role): Promise<void> {
    requirePermission(role, 'product.write');
    const db = await getDb();
    const now = new Date().toISOString();

    await db.withExclusiveTransactionAsync(async (tx) => {
      const result = await tx.runAsync(
        "UPDATE products SET deleted_at=?,active=0,updated_at=?,sync_status='pending' WHERE id=? AND deleted_at IS NULL",
        now,
        now,
        id,
      );
      if (result.changes === 0) throw new Error('Arşivlenecek ürün bulunamadı.');

      await tx.runAsync(
        "INSERT INTO sync_outbox(id,entity_type,entity_id,operation,payload,created_at,updated_at,status,idempotency_key,entity_type_order) VALUES(?,?,?,?,?,?,?,'queued',?,20) ON CONFLICT(entity_type,entity_id,operation) DO UPDATE SET payload=excluded.payload,created_at=excluded.created_at,updated_at=excluded.updated_at,status='queued',attempts=0,next_retry_at=NULL,last_error=NULL,idempotency_key=excluded.idempotency_key",
        uid(),
        'product',
        id,
        'delete',
        JSON.stringify({ id, deletedAt: now }),
        now,
        now,
        uid(),
      );
    });
  },
};
