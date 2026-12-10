import type { BarcodeType } from 'expo-camera';

export type Role = 'admin' | 'manager' | 'staff';
export type ProductBarcodeType = Extract<
  BarcodeType,
  'ean13' | 'ean8' | 'upc_a' | 'upc_e' | 'code128' | 'qr'
>;

export type Product = {
  id: string;
  name: string;
  code: string;
  barcode: string | null;
  barcodeType: ProductBarcodeType | null;
  category: string;
  brand: string;
  description: string;
  unit: string;
  purchasePrice: number;
  salePrice: number;
  minStock: number;
  imageUri: string | null;
  active: number;
  createdAt: string;
  updatedAt: string;
};

export type StockMovement = {
  id: string;
  productId: string;
  productName: string;
  warehouseId: string;
  warehouseName: string;
  type: 'in' | 'out' | 'adjustment' | 'transfer' | 'sale';
  quantity: number;
  note: string;
  userName: string;
  createdAt: string;
};

export type DashboardStats = {
  productCount: number;
  stockTotal: number;
  criticalCount: number;
  todayIn: number;
  todayOut: number;
  todaySalesMinor: number;
  receivableMinor: number;
  syncWaiting: number;
};

export type CustomerSummary = {
  id: string;
  name: string;
  phone: string;
  notes: string;
  balanceMinor: number;
  checkCount: number;
  createdAt: string;
};
