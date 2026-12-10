import type { BarcodeType } from 'expo-camera';
import * as Crypto from 'expo-crypto';

export const PRODUCT_BARCODE_TYPES = [
  'ean13',
  'ean8',
  'upc_a',
  'upc_e',
  'code128',
  'qr',
] as const satisfies readonly BarcodeType[];

export function generateInternalBarcode(): string {
  return 'HW:' + Crypto.randomUUID().replaceAll('-', '').toUpperCase();
}

export type ProductScanType = (typeof PRODUCT_BARCODE_TYPES)[number];

export type BarcodeValidation =
  | { valid: true }
  | { valid: false; message: string };

export function resolveProductScanType(type: BarcodeType, data: string): BarcodeType {
  // Expo Camera's iOS adapter reports UPC-A as EAN-13 after removing its extra leading zero.
  if (type === 'ean13' && /^\d{12}$/.test(data)) return 'upc_a';
  return type;
}

function hasValidCheckDigit(value: string): boolean {
  const digits = value.slice(0, -1);
  let sum = 0;
  let weight = 3;

  for (let index = digits.length - 1; index >= 0; index -= 1) {
    sum += Number(digits[index]) * weight;
    weight = weight === 3 ? 1 : 3;
  }

  return (10 - (sum % 10)) % 10 === Number(value[value.length - 1]);
}

function expandUpcE(value: string): string | null {
  if (!/^\d{8}$/.test(value) || !['0', '1'].includes(value[0])) return null;

  const [numberSystem, a, b, c, d, e, last, check] = value;
  let body: string;

  if (last === '0' || last === '1' || last === '2') {
    body = numberSystem + a + b + last + '0000' + c + d + e;
  } else if (last === '3') {
    body = numberSystem + a + b + c + '00000' + d + e;
  } else if (last === '4') {
    body = numberSystem + a + b + c + d + '00000' + e;
  } else {
    body = numberSystem + a + b + c + d + e + '0000' + last;
  }

  return body + check;
}

function isValidProductBarcode(type: ProductScanType, value: string): boolean {
  if (type === 'code128' || type === 'qr') return true;
  if (!/^\d+$/.test(value)) return false;

  switch (type) {
    case 'ean13':
      return value.length === 13 && hasValidCheckDigit(value);
    case 'ean8':
      return value.length === 8 && hasValidCheckDigit(value);
    case 'upc_a':
      return value.length === 12 && hasValidCheckDigit(value);
    case 'upc_e': {
      const expanded = expandUpcE(value);
      return expanded !== null && hasValidCheckDigit(expanded);
    }
  }
}

export function validateProductBarcode(
  data: unknown,
  type: BarcodeType | null,
): BarcodeValidation {
  if (typeof data !== 'string' || data.length === 0 || data.trim().length === 0) {
    return { valid: false, message: 'Okuyucudan boş bir sonuç geldi. Barkodu yeniden okutun.' };
  }

  if (type === null) return { valid: true };
  if (!PRODUCT_BARCODE_TYPES.includes(type as ProductScanType)) {
    return { valid: false, message: 'Bu barkod formatı desteklenmiyor.' };
  }

  if (!isValidProductBarcode(type as ProductScanType, data)) {
    return {
      valid: false,
      message: 'Okunan değer barkod formatıyla eşleşmiyor. Barkodu netleştirip yeniden okutun.',
    };
  }

  return { valid: true };
}
