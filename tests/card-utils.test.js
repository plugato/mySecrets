// Cartões de crédito: bandeira, Luhn, máscara, validade e importação.
const test = require('node:test');
const assert = require('node:assert');
const c = require('../src/renderer/card-utils');

test('bandeira pelo número (Elo e Hipercard antes de Visa/Discover)', () => {
  const casos = {
    '4111 1111 1111 1111': 'visa',
    '5555555555554444': 'mastercard',
    '2221000000000009': 'mastercard',
    '378282246310005': 'amex',
    '6362970000457013': 'elo',
    '4011780000000000': 'elo',
    '5067000000000000': 'elo',
    '6062825624254001': 'hipercard',
    '30569309025904': 'diners',
    '6011111111111117': 'discover',
    '3530111333300000': 'jcb',
    '9999': 'other',
    '': 'other'
  };
  for (const [n, marca] of Object.entries(casos)) assert.strictEqual(c.detectCardBrand(n), marca, n);
});

test('Luhn, formatação e máscara', () => {
  assert.ok(c.luhnValid('4111 1111 1111 1111'));
  assert.ok(!c.luhnValid('4111111111111112'));
  assert.ok(!c.luhnValid('123'));
  assert.strictEqual(c.formatCardNumber('4111111111111111'), '4111 1111 1111 1111');
  assert.strictEqual(c.formatCardNumber('378282246310005'), '3782 822463 10005');
  assert.strictEqual(c.maskCardNumber('4111111111111234'), '•••• 1234');
  assert.strictEqual(c.maskCardNumber(''), '');
});

test('validade: normaliza, rótulo e vencimento no fim do mês', () => {
  assert.deepStrictEqual(c.normalizeCardExpiry('3', '30'), { month: '03', year: '2030' });
  assert.deepStrictEqual(c.normalizeCardExpiry('07/29'), { month: '07', year: '2029' });
  assert.deepStrictEqual(c.normalizeCardExpiry('13', '2030'), { month: '', year: '2030' });
  const e = { cardExpMonth: '05', cardExpYear: '2026' };
  assert.strictEqual(c.cardExpiryLabel(e), '05/26');
  assert.ok(!c.cardExpired(e, new Date(2026, 4, 31)), 'vale até o último dia de maio');
  assert.ok(c.cardExpired(e, new Date(2026, 5, 1)));
  assert.ok(!c.cardExpired({}, new Date()));
});

test('resumo nunca mostra o número inteiro; importação monta os campos', () => {
  assert.strictEqual(c.cardSummary({ cardBrand: 'visa', cardNumber: '4111111111111111' }), 'Visa •••• 1111');
  assert.deepStrictEqual(c.cardFieldsFrom({ holder: ' Ana ', number: '5555-5555-5555-4444', expiry: '2031-2', cvv: '321' }), {
    cardHolder: 'Ana', cardNumber: '5555555555554444', cardBrand: 'mastercard',
    cardExpMonth: '02', cardExpYear: '2031', cardCvv: '321', cardPin: ''
  });
  assert.deepStrictEqual(
    [c.cardFieldsFrom({ expMonth: '4', expYear: '2029' }).cardExpMonth, c.cardFieldsFrom({ expMonth: '4', expYear: '2029' }).cardExpYear],
    ['04', '2029']);
});
