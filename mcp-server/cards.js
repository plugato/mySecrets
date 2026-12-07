/**
 * MySecrets - Cartões de crédito pedidos pela extensão do navegador.
 *
 * Métodos fora do MCP, só para pedidos com Origin de extensão pareada
 * (agentes nunca chegam aqui, e loadEntries() não devolve cartões):
 *   mysecrets/card_list   cartões do cofre, só com o final do número
 *   mysecrets/card_get    dados para preencher um formulário de pagamento
 *   mysecrets/card_known  o cartão digitado já está no cofre? (sim/não)
 *   mysecrets/card_save   salva o cartão digitado (o usuário aceitou na página);
 *                         quem grava a entrada é o app
 *
 * O preenchimento só acontece depois de o usuário escolher o cartão na página
 * (a extensão pede card_get com o id escolhido). Cada card_get entra no
 * registro de atividade.
 */

const vault = require('./vault');
const audit = require('./audit');

const METHODS = new Set(['mysecrets/card_list', 'mysecrets/card_get', 'mysecrets/card_known', 'mysecrets/card_save']);
const SAVE_TIMEOUT = 60000;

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

function validNumber(params) {
  const n = digits(params && params.number);
  if (n.length < 12 || n.length > 19) throw new Error('Número de cartão inválido.');
  return n;
}

/** Só sim/não: a extensão não descobre nada do cofre além disso. */
function known(params) {
  const n = validNumber(params);
  return { known: vault.loadCards().some((c) => digits(c.cardNumber) === n) };
}

const curto = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Dados para o app gravar: só o que um cartão tem, em formato conhecido. */
function saveParams(params) {
  const number = validNumber(params);
  const mes = curto(params.expMonth, 2);
  const ano = curto(params.expYear, 4);
  let url = '';
  try {
    const u = new URL(String(params.url || ''));
    if (u.protocol === 'https:' || u.protocol === 'http:') url = u.origin;
  } catch (_) { /* sem site */ }
  return {
    number,
    holder: curto(params.holder, 200),
    expMonth: /^(0[1-9]|1[0-2])$/.test(mes) ? mes : '',
    expYear: /^\d{4}$/.test(ano) ? ano : '',
    cvv: /^\d{3,4}$/.test(curto(params.cvv, 5)) ? curto(params.cvv, 5) : '',
    url
  };
}

/**
 * Atende um método de cartão. Devolve { result } ou { error }. askApp(type,
 * payload, timeout): só card_save sobe ao app.
 */
async function handle(method, params, askApp) {
  try {
    if (method === 'mysecrets/card_list') return { result: list() };
    if (method === 'mysecrets/card_known') return { result: known(params) };
    if (method === 'mysecrets/card_save') {
      const dados = saveParams(params);
      if (known(dados).known) return { result: { success: true, mode: 'exists' } };
      const r = await askApp('save_card', dados, SAVE_TIMEOUT);
      if (!r || !r.success) return { error: { code: -32000, message: (r && r.error) || 'Não foi possível salvar' } };
      return { result: { success: true, id: r.id, mode: 'new' } };
    }
    return { result: get(params) };
  } catch (e) {
    if (e instanceof vault.VaultLockedError) return { error: { code: -32002, message: e.message } };
    return { error: { code: -32000, message: e.message } };
  }
}

module.exports = { METHODS, handle, list, get, known, saveParams, publicCard };
