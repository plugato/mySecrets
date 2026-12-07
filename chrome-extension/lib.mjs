// Funções puras usadas pelo background e cobertas por tests/autofill.test.js.
// O casamento de domínio (qual login é de qual site) é feito no app, pela
// ferramenta match_url (mcp-server/core.js), com a Public Suffix List.

// Textos: tradução do navegador (_locales/*/messages.json) com o português
// do próprio código como reserva (fora do navegador, nos testes).
export function msg(chave, pt, subs) {
  const lista = subs === undefined ? [] : [].concat(subs).map(String);
  let s;
  try { s = (globalThis.chrome && chrome.i18n && chrome.i18n.getMessage(chave, lista)) || ''; } catch (_) { s = ''; }
  return s || pt.replace(/\$(\d)/g, (m, n) => (lista[n - 1] !== undefined ? lista[n - 1] : m));
}

// O código de pareamento vem colado pelo usuário: decodifica e valida.
export function parsePairingCode(code) {
  let conn;
  try {
    conn = JSON.parse(atob(String(code).trim()));
  } catch (e) {
    throw new Error(msg('pairInvalidCode', 'Código inválido'), { cause: e });
  }
  return validConn(conn);
}

// Só aceita loopback, senão um código (ou resposta) malicioso apontaria a
// extensão (e o token) para um servidor remoto.
export function validConn(conn) {
  if (!conn || typeof conn.url !== 'string' || typeof conn.token !== 'string' || !conn.token) {
    throw new Error(msg('pairIncompleteCode', 'Código incompleto'));
  }
  let u;
  try {
    u = new URL(conn.url);
  } catch (e) {
    throw new Error(msg('pairInvalidCode', 'Código inválido'), { cause: e });
  }
  if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(u.hostname)) {
    throw new Error(msg('pairNotLocal', 'Código aponta para fora do seu computador'));
  }
  return { url: conn.url, token: conn.token };
}

// Endereço do pareamento automático: mesmo servidor do /mcp.
export function pairUrl(mcpUrl) {
  return String(mcpUrl).replace(/\/mcp$/, '/pair');
}

// ===== Oferecer para salvar logins =====

// Decide o que fazer com um login enviado numa página, dado o que já existe
// no cofre para o site (metadados de search_secrets, sem senha):
//   { mode: 'new' }            nada salvo para esse usuário → oferecer salvar
//   { mode: 'check', id, ids } já existe → o background compara a senha com
//                              todas as `ids`; se nenhuma bate, oferece
//                              atualizar a `id`
//   { mode: 'compare', ids }   sem usuário e vários logins: se a senha bate com
//                              algum, nada a fazer; senão, oferecer salvar
export function saveDecision(matches, username) {
  const user = String(username || '').trim().toLowerCase();
  const list = Array.isArray(matches) ? matches : [];
  if (user) {
    // Pode haver mais de uma entrada com o mesmo usuário (duplicada, antiga):
    // a senha digitada é comparada com todas antes de oferecer atualizar.
    const same = list.filter((m) => String(m.username || '').trim().toLowerCase() === user);
    return same.length ? { mode: 'check', id: same[0].id, ids: same.map((m) => m.id) } : { mode: 'new' };
  }
  // Sem usuário (ex.: tela só de senha): compara com todos os logins do site;
  // atualizar só faz sentido se houver um único.
  if (list.length === 0) return { mode: 'new' };
  return { mode: list.length === 1 ? 'check' : 'compare', id: list[0].id, ids: list.map((m) => m.id) };
}

// Host para mostrar/guardar (sem www), ou '' para páginas que não são web.
export function displayHost(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.hostname.toLowerCase().replace(/^www\./, '');
  } catch (_) {
    return '';
  }
}

// ===== Cartão digitado numa página =====

export function luhnValid(numero) {
  const d = String(numero || '').replace(/\D/g, '');
  if (d.length < 12 || d.length > 19) return false;
  let soma = 0;
  for (let i = 0; i < d.length; i++) {
    let n = d.charCodeAt(d.length - 1 - i) - 48;
    if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9; }
    soma += n;
  }
  return soma % 10 === 0;
}

const MESES = [
  ['jan', 'janeiro', 'january'], ['fev', 'feb', 'fevereiro', 'february'], ['mar', 'março', 'marco', 'march'],
  ['abr', 'apr', 'abril', 'april'], ['mai', 'may', 'maio'], ['jun', 'junho', 'june'], ['jul', 'julho', 'july'],
  ['ago', 'aug', 'agosto', 'august'], ['set', 'sep', 'sept', 'setembro', 'september'], ['out', 'oct', 'outubro', 'october'],
  ['nov', 'novembro', 'november'], ['dez', 'dec', 'dezembro', 'december']
];

function mesDe(v) {
  const s = String(v || '').trim().toLowerCase();
  const num = s.match(/^(\d{1,2})\b/);
  if (num) { const n = parseInt(num[1], 10); return n >= 1 && n <= 12 ? String(n).padStart(2, '0') : ''; }
  const palavra = s.match(/[a-zà-ú]+/);
  const i = palavra ? MESES.findIndex((m) => m.includes(palavra[0])) : -1;
  return i >= 0 ? String(i + 1).padStart(2, '0') : '';
}

function anoDe(v) {
  const s = String(v || '').replace(/\D/g, '');
  if (s.length === 4 && s.startsWith('20')) return s;
  if (s.length === 2) return `20${s}`;
  return '';
}

/**
 * Junta o que cada frame da página mandou (número num iframe, validade em
 * outro...) num cartão só, já normalizado. null se não há número válido
 * (Luhn): campo de cartão de presente, cupom ou número pela metade.
 */
export function cardFromParts(parts) {
  const pega = (k) => {
    for (const p of parts || []) {
      const v = p && typeof p[k] === 'string' ? p[k].trim() : '';
      if (v) return v.slice(0, 200);
    }
    return '';
  };
  const number = pega('number').replace(/[\s.-]/g, '');
  if (!/^\d+$/.test(number) || !luhnValid(number)) return null;
  let expMonth = mesDe(pega('expMonth'));
  let expYear = anoDe(pega('expYear'));
  const exp = pega('exp').match(/^\s*(\d{1,2})\s*[/\-. ]?\s*(\d{4}|\d{2})\s*$/);
  if (exp && (!expMonth || !expYear)) { expMonth = mesDe(exp[1]); expYear = anoDe(exp[2]); }
  if (!expMonth || !expYear) { expMonth = ''; expYear = ''; }
  const cvv = pega('cvv');
  return {
    number,
    holder: pega('holder'),
    expMonth,
    expYear,
    cvv: /^\d{3,4}$/.test(cvv) ? cvv : ''
  };
}
