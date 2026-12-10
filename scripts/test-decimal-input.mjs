import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(new URL('../src/services/decimalInput.ts', import.meta.url), 'utf8');
const javascript = ts.transpile(source, { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 });
const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(javascript).toString('base64');
const { parseDecimalInput, parseMoneyToMinor } = await import(moduleUrl);

for (const [input, expected] of [['1', 1], ['1,5', 1.5], ['1.5', 1.5], ['0,25', 0.25], ['0.25', 0.25], ['2,75', 2.75], ['2.75', 2.75]]) {
  assert.equal(parseDecimalInput(input, { decimals: 3, allowZero: false }), expected, `${input} quantity`);
}
assert.equal(parseDecimalInput('0', { decimals: 3, allowZero: true }), 0);
assert.throws(() => parseDecimalInput('-1,5', { decimals: 3, allowZero: true }));
assert.throws(() => parseDecimalInput('1,2345', { decimals: 3, allowZero: true }));
assert.equal(parseMoneyToMinor('1,5'), 150);
assert.equal(parseMoneyToMinor('0.25'), 25);
assert.equal(parseMoneyToMinor('2,75'), 275);
assert.throws(() => parseMoneyToMinor('-2,75'));
assert.throws(() => parseMoneyToMinor('1,234'));
console.log('Decimal input checks passed.');
