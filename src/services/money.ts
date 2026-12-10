export function moneyToMinor(amount: number): number {
  if (!Number.isFinite(amount) || amount < 0) throw new Error('Geçersiz para tutarı.');
  const minor = Math.round((amount + Number.EPSILON) * 100);
  if (!Number.isSafeInteger(minor)) throw new Error('Para tutarı güvenli hesaplama sınırını aşıyor.');
  return minor;
}

export function quantityToMilli(quantity: number): number {
  if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('Miktar sıfırdan büyük olmalıdır.');
  const milli = Math.round((quantity + Number.EPSILON) * 1000);
  if (!Number.isSafeInteger(milli) || milli <= 0) throw new Error('Miktar en az 0,001 olmalı ve güvenli hesaplama sınırını aşmamalıdır.');
  return milli;
}

export function lineTotalMinor(quantityMilli: number, unitPriceMinor: number): number {
  const total = (BigInt(quantityMilli) * BigInt(unitPriceMinor) + 500n) / 1000n;
  const value = Number(total);
  if (!Number.isSafeInteger(value)) throw new Error('Satır toplamı güvenli hesaplama sınırını aşıyor.');
  return value;
}

export function formatMoney(minor: number): string {
  return (minor / 100).toLocaleString('az-AZ', { style: 'currency', currency: 'AZN' });
}
