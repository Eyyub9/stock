import { getDb } from '@/database/db';
import type { Warehouse } from '@/repositories/warehouseRepository';

export type StockReportMovement = {
  id: string;
  product_name: string;
  warehouse_name: string;
  type: string;
  quantity: number;
  note: string;
  user_name: string;
  created_at: string;
};

export type StockReport = {
  warehouses: Warehouse[];
  summary: { products: number; stock: number; critical: number };
  movements: StockReportMovement[];
};

export async function loadStockReport(filters: {
  from: string;
  to: string;
  warehouseId: string;
}): Promise<StockReport> {
  const db = await getDb();
  const warehouses = await db.getAllAsync<Warehouse>(
    'SELECT id,name,code,address,description FROM warehouses WHERE active=1 AND deleted_at IS NULL ORDER BY name COLLATE NOCASE',
  );

  const summary = await db.getFirstAsync<StockReport['summary']>(
    "SELECT COUNT(DISTINCT p.id) products, " +
      "COALESCE((SELECT SUM(i.quantity) FROM inventory i JOIN warehouses w ON w.id=i.warehouse_id WHERE i.product_id IN (SELECT id FROM products WHERE active=1 AND deleted_at IS NULL) AND w.active=1 AND w.deleted_at IS NULL AND (?='' OR w.id=?)),0) stock, " +
      "COUNT(DISTINCT CASE WHEN p.min_stock>0 AND COALESCE(stock.quantity,0)<=p.min_stock THEN p.id END) critical " +
      "FROM products p LEFT JOIN (SELECT i.product_id,SUM(i.quantity) quantity FROM inventory i JOIN warehouses w ON w.id=i.warehouse_id WHERE w.active=1 AND w.deleted_at IS NULL AND (?='' OR w.id=?) GROUP BY i.product_id) stock ON stock.product_id=p.id " +
      "WHERE p.active=1 AND p.deleted_at IS NULL",
    filters.warehouseId,
    filters.warehouseId,
    filters.warehouseId,
    filters.warehouseId,
  );

  const movements = await db.getAllAsync<StockReportMovement>(
    "SELECT m.id,p.name product_name,w.name warehouse_name,m.type,m.quantity,m.note,m.user_name,m.created_at " +
      "FROM stock_movements m JOIN products p ON p.id=m.product_id JOIN warehouses w ON w.id=m.warehouse_id " +
      "WHERE date(m.created_at)>=date(?) AND date(m.created_at)<=date(?) AND (?='' OR m.warehouse_id=?) " +
      "ORDER BY m.created_at DESC LIMIT 1000",
    filters.from,
    filters.to,
    filters.warehouseId,
    filters.warehouseId,
  );

  return {
    warehouses,
    summary: summary ?? { products: 0, stock: 0, critical: 0 },
    movements,
  };
}
