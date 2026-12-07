/**
 * MySecrets - Cartões de crédito pedidos pela extensão do navegador.
 *
 * Métodos fora do MCP, só para pedidos com Origin de extensão pareada
 * (agentes nunca chegam aqui, e loadEntries() não devolve cartões):
 *   mysecrets/card_list   cartões do cofre, só com o final do número
 *   mysecrets/card_get    dados para preencher um formulário de pagamento
 *
 * O preenchimento só acontece depois de o usuário escolher o cartão na página
 * (a extensão pede card_get com o id escolhido). Cada card_get entra no
 * registro de atividade.
 */

const vault = require('./vault');
const audit = require('./audit');

const METHODS = new Set(['mysecrets/card_list', 'mysecrets/card_get']);

const digits = (v) => String(v || '').replace(/\D/g, '');

function expired(c, now = new Date()) {
  const m = parseInt(c.cardExpMonth, 10);
  const a = parseInt(c.cardExpYear, 10);
  return !!(m && a) && new Date(a, m, 1) <= now;
}

/** O que a lista mostra: nunca o número inteiro, o CVV nem o PIN. */
function publicCard(c) {
  const n = digits(c.cardNumber);
  return {
    id: c.id,
    title: c.title || '',
    brand: c.cardBrand || 'other',
    last4: n.length >= 4 ? n.slice(-4) : '',
    holder: c.cardHolder || '',
    expMonth: c.cardExpMonth || '',
    expYear: c.cardExpYear || '',
    expired: expired(c),
    favorite: !!c.favorite
  };
}

function list() {
  const cards = vault.loadCards().filter((c) => digits(c.cardNumber));
  // Favoritos e válidos primeiro
  cards.sort((a, b) => (expired(a) - expired(b)) || (!!b.favorite - !!a.favorite) ||
    String(a.title || '').localeCompare(String(b.title || '')));
  return { cards: cards.map(publicCard) };
}

function get(params) {
  const id = params && params.id;
  if (typeof id !== 'string' || !id || id.length > 200) throw new Error('Informe "id".');
  const c = vault.loadCards().find((e) => e.id === id);
  if (!c) throw new Error('Cartão não encontrado.');
  try { audit.record(vault.USER_DATA_PATH, { tool: 'card_get', client: 'extensao', data: { id: c.id } }); } catch (_) { /* opcional */ }
  return {
    ...publicCard(c),
    number: digits(c.cardNumber),
    cvv: c.cardCvv || ''
  };
}

/** Atende um método de cartão. Devolve { result } ou { error }. */
function handle(method, params) {
  try {
    if (method === 'mysecrets/card_list') return { result: list() };
    return { result: get(params) };
  } catch (e) {
    if (e instanceof vault.VaultLockedError) return { error: { code: -32002, message: e.message } };
    return { error: { code: -32000, message: e.message } };
  }
}

module.exports = { METHODS, handle, list, get, publicCard };
