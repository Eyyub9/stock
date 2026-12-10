export type DecimalInputOptions = {
  decimals: number;
  allowZero?: boolean;
  allowEmpty?: boolean;
};

/** Convert entered currency to integer minor units without a floating-point conversion. */
export function parseMoneyToMinor(raw: string, allowZero = false, allowEmpty = false): number {
  const value = raw.trim();
  if (!value) {
    if (allowEmpty) return 0;
    throw new Error('Bir tutar girin.');
  }
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(value)) throw new Error('Para tutarını en fazla iki ondalık basamakla girin.');
  const [whole, fractional = ''] = value.replace(',', '.').split('.');
  const minor = BigInt(whole) * 100n + BigInt((fractional + '00').slice(0, 2));
  if ((!allowZero && minor <= 0n) || minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(allowZero ? 'Geçersiz para tutarı.' : 'Tutar sıfırdan büyük olmalıdır.');
  return Number(minor);
}

/** Parse user text only when committing a form; the text itself should stay untouched while typing. */
export function parseDecimalInput(raw: string, options: DecimalInputOptions): number {
  const value = raw.trim();
  if (!value) {
    if (options.allowEmpty) return 0;
    throw new Error('Bir sayı girin.');
  }
  if (!/^(?:\d+)(?:[.,]\d+)?$/.test(value)) {
    throw new Error('Sayı biçimi geçersiz. Virgül veya nokta ile ondalık yazabilirsiniz.');
  }
  const fractional = value.split(/[.,]/)[1] ?? '';
  if (fractional.length > options.decimals) {
    throw new Error(`En fazla ${options.decimals} ondalık basamak kullanın.`);
  }
  const parsed = Number(value.replace(',', '.'));
  if (!Number.isFinite(parsed) || parsed < 0 || (!options.allowZero && parsed === 0)) {
    throw new Error(options.allowZero ? 'Sıfırdan küçük değer kullanılamaz.' : 'Değer sıfırdan büyük olmalıdır.');
  }
  return parsed;
}
