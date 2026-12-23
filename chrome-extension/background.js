// MySecrets Chrome Extension — Background Service Worker
//
// Conversa com o app desktop pelo servidor local que o próprio app sobe
// (127.0.0.1, token bearer). O token chega aqui por pareamento automático: a
// extensão pede em POST /pair e o app aprova (pergunta ao usuário só na primeira
// vez). Colar o código do app (MCP > Extensão) continua como alternativa.
//
// Consequência: sem app aberto e cofre desbloqueado a extensão não tem dados.
// Nada de senha mestra nem cópia do cofre no navegador.

import { msg, parsePairingCode, validConn, pairUrl, saveDecision, displayHost, cardFromParts } from './lib.mjs';

const CONN_KEY = 'mysecrets_conn'; // { url, token }
const UNPAIRED_KEY = 'mysecrets_unpaired'; // usuário desconectou: não reconectar sozinho
const DEFAULT_URL = 'http://127.0.0.1:8765/mcp';
let rpcId = 0;

// ===== Pareamento =====

async function getConn() {
  const stored = await chrome.storage.local.get(CONN_KEY);
  return stored[CONN_KEY] || null;
}

async function savePairing(conn) {
  await chrome.storage.local.set({ [CONN_KEY]: conn });
  await chrome.storage.local.remove(UNPAIRED_KEY);
  return status();
}

async function pair(code) {
  return savePairing(parsePairingCode(code));
}

// Pede o token ao app. Pode demorar: na primeira vez o app espera o usuário
// responder se permite a conexão.
async function autoPair() {
  const conn = await getConn();
  let res;
  try {
    res = await fetch(pairUrl(conn ? conn.url : DEFAULT_URL), { method: 'POST' });
  } catch (e) {
    throw new Error(msg('errAppClosed', 'App MySecrets fechado ou servidor local parado'), { cause: e });
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Servidor respondeu ${res.status}`);
  return savePairing(validConn(body));
}

// Sem pareamento ou com token trocado: tenta parear sozinho, a menos que o
// usuário tenha desconectado de propósito. Devolve o erro, se houver.
async function ensurePaired() {
  if ((await chrome.storage.local.get(UNPAIRED_KEY))[UNPAIRED_KEY]) return null;
  const st = await status();
  if (st.paired && !st.badToken) return null;
  try {
    await autoPair();
    return null;
  } catch (err) {
    return err.message;
  }
}

async function unpair() {
  await chrome.storage.local.remove(CONN_KEY);
  await chrome.storage.local.set({ [UNPAIRED_KEY]: true });
}

// ===== Abrir o app fechado =====
//
// O app registra o link mysecrets://open no sistema. Abrir esse link numa aba
// faz o navegador chamar o app (na primeira vez ele pergunta ao usuário). O link
// não carrega dados: só abre ou traz a janela. Depois esperamos o servidor local
// responder; qualquer resposta HTTP significa que o app subiu.

const APP_LINK = 'mysecrets://open';

async function appUp() {
  const conn = await getConn();
  try {
    await fetch(conn ? conn.url : DEFAULT_URL, { method: 'GET' });
    return true;
  } catch (_) {
    return false;
  }
}

async function openApp() {
  if (await appUp()) return { success: true };
  let tab;
  try {
    tab = await chrome.tabs.create({ url: APP_LINK, active: true });
  } catch (e) {
    return { success: false, error: e.message };
  }
  // A aba fica aberta enquanto o navegador pode estar perguntando ao usuário
  let up = false;
  for (let i = 0; i < 40 && !up; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    up = await appUp();
  }
  if (tab && tab.id != null) chrome.tabs.remove(tab.id).catch(() => {});
  return up
    ? { success: true }
    : { success: false, error: msg('errOpenApp', 'Não foi possível abrir o app. Abra o MySecrets manualmente.') };
}

// Pedido de login numa página com o app fechado ou o cofre bloqueado: chama o
// app pelo mesmo link e espera o usuário desbloquear. Só depois de um gesto do
// usuário (botão no campo, atalho ou menu). O limite total fica abaixo dos 5
// minutos que o navegador dá a um service worker para responder.
const OPEN_WAIT = 40 * 1000;
const UNLOCK_WAIT = 4 * 60 * 1000;

async function openAndUnlock(tab) {
  let st = await status();
  if (st.unlocked) return;
  if (!st.paired) throw new Error(msg('errNotPaired', 'Extensão não pareada com o app'));

  const wasClosed = st.appClosed;
  let link = null;
  // Fecha a aba do link e volta à página, se o usuário não foi para outra aba
  const closeLink = async () => {
    if (!link) return;
    const { id } = link;
    link = null;
    const now = await chrome.tabs.get(id).catch(() => null);
    if (!now) return;
    if (now.active) await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    await chrome.tabs.remove(id).catch(() => {});
  };

  const start = Date.now();
  let repaired = false;
  try {
    link = await chrome.tabs.create({ url: APP_LINK, active: true, openerTabId: tab.id });
    while (Date.now() - start < UNLOCK_WAIT) {
      await new Promise((r) => setTimeout(r, 1000));
      st = await status();
      if (st.unlocked) return;
      if (st.appClosed) {
        if (Date.now() - start > OPEN_WAIT) throw new Error(msg('errOpenApp', 'Não foi possível abrir o app. Abra o MySecrets manualmente.'));
        continue;
      }
      // App no ar: a aba do link já cumpriu o papel
      if (wasClosed) await closeLink();
      if (st.badToken) {
        if (repaired) throw new Error(st.error);
        repaired = true;
        const pairError = await ensurePaired();
        if (pairError) throw new Error(pairError);
      }
    }
    throw new Error(msg('errUnlockTimeout', 'O MySecrets continua bloqueado. Desbloqueie o cofre e tente de novo.'));
  } finally {
    await closeLink();
  }
}

// ===== Chamada ao cofre =====

async function postJsonRpc(method, params) {
  const conn = await getConn();
  if (!conn) throw new Error(msg('errNotPaired', 'Extensão não pareada com o app'));

  let res;
  try {
    res = await fetch(conn.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${conn.token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params })
    });
  } catch (e) {
    throw Object.assign(new Error(msg('errAppClosed', 'App MySecrets fechado ou servidor local parado'), { cause: e }), { appClosed: true });
  }

  if (res.status === 401) {
    const err = new Error(msg('errBadToken', 'Token inválido — refaça o pareamento'));
    err.badToken = true;
    throw err;
  }
  if (!res.ok) throw new Error(`Servidor respondeu ${res.status}`);

  const body = await res.json();
  if (body.error) {
    const err = new Error(body.error.message);
    // Passkeys: nome do DOMException que a página deve receber
    if (body.error.data && typeof body.error.data.name === 'string') err.domName = body.error.data.name;
    throw err;
  }
  return body;
}

// ===== Passkeys =====
//
// A origem é a da aba que mandou a mensagem (frame principal), nunca um valor
// vindo da página. O app confere de novo o rpId contra ela.

function passkeyOrigin(sender) {
  if (!sender || !sender.tab || sender.frameId !== 0) throw Object.assign(new Error('Só no frame principal'), { domName: 'NotAllowedError' });
  const u = new URL(sender.url || sender.tab.url);
  return u.origin;
}

async function passkeyCall(method, params) {
  return (await postJsonRpc(method, params)).result;
}

async function rpc(tool, args = {}) {
  const body = await postJsonRpc('tools/call', { name: tool, arguments: args });

  const text = body.result && body.result.content && body.result.content[0]
    ? body.result.content[0].text
    : null;
  const data = text ? JSON.parse(text) : {};

  if (body.result && body.result.isError) {
    const err = new Error(data.error || msg('errVault', 'Erro no cofre'));
    err.locked = !!data.locked;
    throw err;
  }
  return data;
}

async function status() {
  const conn = await getConn();
  if (!conn) return { paired: false, unlocked: false };
  try {
    const s = await rpc('vault_status');
    return { paired: true, unlocked: !!s.accessible, message: s.message };
  } catch (err) {
    return { paired: true, unlocked: false, error: err.message, badToken: !!err.badToken, appClosed: !!err.appClosed };
  }
}

// Entradas do MESMO site da URL (host ou domínio registrável), só metadados.
// O app compara pela Public Suffix List: nada de busca textual aqui.
async function entriesForUrl(url, types = ['login']) {
  if (!displayHost(url)) return [];
  const r = await rpc('match_url', { url, types });
  return r.results || [];
}

function sameOrigin(a, b) {
  try { return new URL(a).origin === new URL(b).origin; } catch (_) { return false; }
}

// Senha e OTP são buscados só no momento de preencher (OTP precisa estar fresco).
// expectedUrl: a página que o usuário via ao pedir o preenchimento. Se a aba
// navegou para outro lugar, ou a entrada não é deste site, nada é enviado.
async function fillTab(tabId, id, expectedUrl) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab || !tab.url || (expectedUrl && !sameOrigin(tab.url, expectedUrl))) {
    throw new Error(msg('errPageChanged', 'A página mudou. Abra o MySecrets de novo nesta página.'));
  }
  const doSite = await entriesForUrl(tab.url);
  if (!doSite.some((e) => e.id === id)) {
    throw new Error(msg('errOtherSite', 'Esta entrada não é deste site.'));
  }

  const c = await rpc('get_credentials', { id });

  // Se o login não tem MFA vinculado, ainda procura uma entrada MFA do site:
  // muita gente guarda o login e o 2FA como entradas separadas.
  let otp = c.otp || null;
  if (!otp) {
    const mfa = await entriesForUrl(tab.url, ['mfa']).catch(() => []);
    if (mfa.length) {
      try { otp = await rpc('get_otp', { id: mfa[0].id }); } catch (_) { /* sem OTP */ }
    }
  }

  // Confere de novo: as chamadas acima são assíncronas e a aba pode ter navegado
  const now = await chrome.tabs.get(tabId);
  if (!now || !sameOrigin(now.url, tab.url)) {
    throw new Error(msg('errPageChanged', 'A página mudou. Abra o MySecrets de novo nesta página.'));
  }

  await chrome.tabs.sendMessage(tabId, {
    type: 'fill_fields',
    entry: {
      id: c.id,
      title: c.title,
      username: c.username,
      password: c.password,
      url: c.url,
      mfaCode: (otp && otp.code) || null
    }
  }, { frameId: 0 });
}

async function fillFirstMatch(tab) {
  if (!tab || !tab.url || !displayHost(tab.url)) return;
  await openAndUnlock(tab);
  const matches = await entriesForUrl(tab.url);
  if (matches.length) await fillTab(tab.id, matches[0].id, tab.url);
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

// ===== Oferecer para salvar logins =====
//
// O content script avisa quando um formulário com senha é enviado. Se o login
// não está no cofre (ou a senha mudou), guarda um "pendente" por aba em
// chrome.storage.session (só memória, inacessível às páginas) e a página
// mostra a pergunta — inclusive depois do redirecionamento do login.

const PENDING_KEY = 'mysecrets_pending_save';  // session: { [tabId]: pendente }
const USER_HINT_KEY = 'mysecrets_user_hint';   // session: { [host]: { username, at } }
const NEVER_KEY = 'mysecrets_never_save';      // local: [hosts]
const PENDING_TTL = 3 * 60 * 1000;

async function sessionGet(key) {
  return (await chrome.storage.session.get(key))[key] || {};
}

async function getPending(tabId) {
  const all = await sessionGet(PENDING_KEY);
  const p = all[tabId];
  return p && Date.now() - p.at < PENDING_TTL ? p : null;
}

async function setPending(tabId, pending) {
  const all = await sessionGet(PENDING_KEY);
  if (pending) all[tabId] = pending; else delete all[tabId];
  await chrome.storage.session.set({ [PENDING_KEY]: all });
}

// O que a página pode ver: nunca a senha
function promptView(p) {
  return { mode: p.mode, host: p.host, username: p.username || '', title: p.title || '', afterLogin: !!p.afterLogin };
}

async function neverList() {
  return (await chrome.storage.local.get(NEVER_KEY))[NEVER_KEY] || [];
}

// Login em duas etapas: o usuário é digitado numa tela e a senha na seguinte
async function rememberUsername(url, username) {
  const host = displayHost(url);
  if (!host || !username) return;
  const hints = await sessionGet(USER_HINT_KEY);
  hints[host] = { username: String(username).slice(0, 512), at: Date.now() };
  await chrome.storage.session.set({ [USER_HINT_KEY]: hints });
}

async function usernameHint(host) {
  const h = (await sessionGet(USER_HINT_KEY))[host];
  return h && Date.now() - h.at < PENDING_TTL ? h.username : '';
}

async function loginSubmitted(msg, sender) {
  const tab = sender.tab;
  const host = displayHost(msg.url);
  const password = typeof msg.password === 'string' ? msg.password : '';
  if (!tab || !host || !password || password.length > 4096) return {};
  // Um envio novo substitui o anterior: se este já está salvo, uma pergunta
  // velha (ex.: senha pela metade capturada num clique) não pode sobrar.
  await setPending(tab.id, null);
  if ((await neverList()).includes(host)) return {};

  const st = await status();
  if (!st.unlocked) return {}; // sem cofre aberto não há como salvar

  const username = String(msg.username || '').trim().slice(0, 512) || await usernameHint(host);
  const decision = saveDecision(await entriesForUrl(msg.url), username);

  let pending;
  if (decision.mode === 'check' || decision.mode === 'compare') {
    // Mesma senha de qualquer entrada do usuário (ou do site, sem usuário): já está salva
    let target = null;
    for (const id of decision.ids) {
      const saved = await rpc('get_credentials', { id });
      if (saved.password === password) return {};
      if (id === decision.id) target = saved;
    }
    pending = decision.mode === 'check'
      ? { mode: 'update', id: decision.id, title: target.title, username: username || target.username || '' }
      : { mode: 'new', username };
  } else {
    pending = { mode: 'new', username };
  }
  // Senha diferente num formulário de login comum pode ser só erro de digitação:
  // só pergunta se o login deu certo (o formulário de senha sumiu). Em tela de
  // troca de senha (senha nova / confirmação) pergunta na hora.
  const afterLogin = pending.mode === 'update' && msg.kind !== 'change';
  pending = { ...pending, url: msg.url, host, password, afterLogin, at: Date.now() };
  await setPending(tab.id, pending);
  if (afterLogin) return { deferred: true };

  // Página de uma tela só (SPA) segue aberta: pergunta já. Se ela navegar, a
  // próxima página pede o pendente ao carregar.
  chrome.tabs.sendMessage(tab.id, { type: 'show_save_prompt', prompt: promptView(pending) }).catch(() => {});
  return {};
}

async function saveDecided(msg, sender) {
  const tab = sender.tab;
  if (!tab) return {};
  const pending = await getPending(tab.id);
  await setPending(tab.id, null);
  if (!pending) return {};

  if (msg.action === 'never') {
    const list = await neverList();
    if (!list.includes(pending.host)) {
      await chrome.storage.local.set({ [NEVER_KEY]: [...list, pending.host] });
    }
    return {};
  }
  if (msg.action !== 'save') return {};

  const body = await postJsonRpc('mysecrets/save_login', {
    id: pending.mode === 'update' ? pending.id : undefined,
    url: pending.url,
    username: pending.username,
    password: pending.password
  });
  return { saved: true, mode: (body.result && body.result.mode) || pending.mode };
}

// ===== Cartões de crédito =====
//
// card-content.js roda em todos os frames. Os frames com campos de cartão se
// registram aqui; a lista abre no frame principal; o cartão escolhido vai só
// para os frames registrados desta aba que são da origem da página ou da
// origem do frame onde o usuário pediu a lista (o iframe do processador de
// pagamento). Um iframe de terceiros com campos falsos não recebe nada. O app
// nunca manda o PIN.

const CARD_FRAMES_KEY = 'mysecrets_card_frames'; // session: { [tabId]: [{ frameId, origin }] }
const CARD_PICK_KEY = 'mysecrets_card_pick';     // session: { [tabId]: origem de quem pediu a lista }

// Cartão só em página segura (ou localhost, para desenvolvimento)
function cardPageOk(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || (u.protocol === 'http:' && /^(localhost|127\.0\.0\.1|.*\.localhost)$/.test(u.hostname));
  } catch (_) {
    return false;
  }
}

async function cardFrames(tabId) {
  return (await sessionGet(CARD_FRAMES_KEY))[tabId] || [];
}

async function setCardFrames(tabId, frames) {
  const all = await sessionGet(CARD_FRAMES_KEY);
  if (frames && frames.length) all[tabId] = frames; else delete all[tabId];
  await chrome.storage.session.set({ [CARD_FRAMES_KEY]: all });
}

function originOf(url) {
  try { return new URL(url).origin; } catch (_) { return ''; }
}

async function cardRegister(sender) {
  if (!sender.tab || typeof sender.frameId !== 'number' || !cardPageOk(sender.url || '')) return {};
  const origin = originOf(sender.url);
  const frames = (await cardFrames(sender.tab.id)).filter((f) => f.frameId !== sender.frameId);
  await setCardFrames(sender.tab.id, [...frames, { frameId: sender.frameId, origin }].slice(-20));
  return {};
}

async function cardCall(method, params) {
  return (await postJsonRpc(method, params)).result;
}

// Abre a lista de cartões no frame principal da aba. fromUrl: o frame onde o
// usuário clicou (botão no campo ou menu de contexto).
async function cardPick(tab, fromUrl) {
  if (!tab || !cardPageOk(tab.url || '')) throw new Error(msg('cardInsecure', 'Cartões só são preenchidos em páginas seguras (https).'));
  const pick = await sessionGet(CARD_PICK_KEY);
  pick[tab.id] = cardPageOk(fromUrl || '') ? originOf(fromUrl) : originOf(tab.url);
  await chrome.storage.session.set({ [CARD_PICK_KEY]: pick });
  const st = await status();
  if (!st.unlocked) throw new Error(st.error || msg('cardLocked', 'Abra e desbloqueie o app MySecrets.'));
  const { cards } = await cardCall('mysecrets/card_list', {});
  await chrome.tabs.sendMessage(tab.id, { type: 'show_card_picker', cards }, { frameId: 0 });
  return {};
}

async function cardFill(msgIn, sender) {
  // A escolha vem da lista, que só existe no frame principal
  if (!sender.tab || sender.frameId !== 0) throw new Error(msg('cardWrongFrame', 'Pedido de cartão fora da página principal'));
  const tab = await chrome.tabs.get(sender.tab.id);
  if (!tab || !cardPageOk(tab.url || '') || !sameOrigin(tab.url, sender.url || tab.url)) {
    throw new Error(msg('errPageChanged', 'A página mudou. Abra o MySecrets de novo nesta página.'));
  }
  const permitidas = new Set([originOf(tab.url), (await sessionGet(CARD_PICK_KEY))[tab.id]].filter(Boolean));
  const frames = (await cardFrames(tab.id)).filter((f) => permitidas.has(f.origin));
  if (!frames.length) return { filled: 0 };
  const c = await cardCall('mysecrets/card_get', { id: msgIn.id });
  const card = { number: c.number, holder: c.holder, expMonth: c.expMonth, expYear: c.expYear, cvv: c.cvv };
  let filled = 0;
  for (const { frameId, origin } of frames) {
    try {
      // origin: o frame confere que ainda está na mesma origem antes de preencher
      const r = await chrome.tabs.sendMessage(tab.id, { type: 'fill_card', card, origin }, { frameId });
      filled += (r && r.filled) || 0;
    } catch (_) { /* frame que já não existe */ }
  }
  return { filled };
}

// ===== Salvar o cartão digitado =====
//
// Cada frame com campos de cartão manda o que foi digitado nele (card_typed);
// no envio do pagamento (card_submitted) o background junta as partes, confere
// se o número já está no cofre e, se não, a página principal pergunta se quer
// salvar. Tudo fica em chrome.storage.session (só memória, fora do alcance das
// páginas) e some em poucos minutos.

const CARD_TYPED_KEY = 'mysecrets_card_typed';     // session: { [tabId]: { [frameId]: { at, ...campos } } }
const CARD_PENDING_KEY = 'mysecrets_card_pending'; // session: { [tabId]: { at, host, card } }
const CARD_FIELDS = ['number', 'holder', 'exp', 'expMonth', 'expYear', 'cvv'];

// Vários frames mandam ao mesmo tempo: ler-alterar-gravar um de cada vez
let cardTypedFila = Promise.resolve();
function emFila(fn) {
  const p = cardTypedFila.then(fn, fn);
  cardTypedFila = p.catch(() => {});
  return p;
}

function cardTyped(m, sender) {
  if (!sender.tab || typeof sender.frameId !== 'number' || !cardPageOk(sender.url || '')) return Promise.resolve({});
  return emFila(() => saveTypedPart(m, sender));
}

async function saveTypedPart(m, sender) {
  const parte = { at: Date.now(), origin: originOf(sender.url) };
  for (const k of CARD_FIELDS) if (typeof m[k] === 'string' && m[k].trim()) parte[k] = m[k].trim().slice(0, 200);
  const all = await sessionGet(CARD_TYPED_KEY);
  const tab = all[sender.tab.id] || {};
  tab[sender.frameId] = parte;
  all[sender.tab.id] = tab;
  await chrome.storage.session.set({ [CARD_TYPED_KEY]: all });
  // A página principal passa a avisar quando o pagamento for enviado
  if (sender.frameId !== 0) chrome.tabs.sendMessage(sender.tab.id, { type: 'card_armed' }, { frameId: 0 }).catch(() => {});
  return {};
}

function cardPromptView(p) {
  const c = p.card;
  return { host: p.host, last4: c.number.slice(-4), expMonth: c.expMonth, expYear: c.expYear };
}

async function setCardPending(tabId, pending) {
  const all = await sessionGet(CARD_PENDING_KEY);
  if (pending) all[tabId] = pending; else delete all[tabId];
  await chrome.storage.session.set({ [CARD_PENDING_KEY]: all });
}

async function getCardPending(tabId) {
  const p = (await sessionGet(CARD_PENDING_KEY))[tabId];
  return p && Date.now() - p.at < PENDING_TTL ? p : null;
}

async function cardSubmitted(m, sender) {
  if (!sender.tab) return {};
  const tab = await chrome.tabs.get(sender.tab.id);
  if (!tab || !cardPageOk(tab.url || '')) return {};
  const card = await emFila(async () => {
    const all = await sessionGet(CARD_TYPED_KEY);
    // O mais recente primeiro: é o que o usuário acabou de digitar
    const partes = Object.values(all[tab.id] || {}).filter((p) => Date.now() - p.at < PENDING_TTL).sort((a, b) => b.at - a.at);
    const c = cardFromParts(partes);
    if (c) {
      delete all[tab.id];
      await chrome.storage.session.set({ [CARD_TYPED_KEY]: all });
    }
    return c;
  });
  if (!card) return {};

  const st = await status();
  if (!st.unlocked) return {};
  const { known } = await cardCall('mysecrets/card_known', { number: card.number });
  if (known) return {};
  const pending = { at: Date.now(), host: displayHost(tab.url), url: tab.url, card };
  await setCardPending(tab.id, pending);
  chrome.tabs.sendMessage(tab.id, { type: 'show_card_save', prompt: cardPromptView(pending) }, { frameId: 0 }).catch(() => {});
  return {};
}

async function cardSaveDecided(m, sender) {
  // A pergunta só existe na página principal
  if (!sender.tab || sender.frameId !== 0) return {};
  const pending = await getCardPending(sender.tab.id);
  await setCardPending(sender.tab.id, null);
  if (!pending || m.action !== 'save') return {};
  const r = await cardCall('mysecrets/card_save', { ...pending.card, url: pending.url });
  return { saved: !!(r && r.success) };
}

// ===== Mensagens do popup / content script =====

const handlers = {
  check_status: async () => {
    const pairError = await ensurePaired();
    const st = await status();
    return { ...st, pairError, appClosed: st.appClosed || (!!pairError && !(await appUp())) };
  },
  connect: async () => {
    await chrome.storage.local.remove(UNPAIRED_KEY);
    try {
      return await autoPair();
    } catch (err) {
      return { ...(await status()), pairError: err.message, appClosed: !(await appUp()) };
    }
  },
  open_app: () => openApp(),
  // Botão no campo de senha: abre/desbloqueia o app e devolve os logins do site.
  // A URL é a da aba, nunca um valor da mensagem.
  unlock_and_find: async (_m, sender) => {
    if (!sender.tab || sender.frameId !== 0) throw new Error('Só no frame principal');
    await openAndUnlock(sender.tab);
    const tab = await chrome.tabs.get(sender.tab.id);
    return { entries: await entriesForUrl(tab.url) };
  },
  pair: (msg) => pair(msg.code),
  unpair: () => unpair().then(() => ({ success: true })),
  find_entries_for_url: async (msg) => ({ entries: await entriesForUrl(msg.url) }),
  login_submitted: (msg, sender) => loginSubmitted(msg, sender),
  remember_username: (msg) => rememberUsername(msg.url, msg.username).then(() => ({})),
  get_pending_save: async (msg, sender) => {
    const p = sender.tab ? await getPending(sender.tab.id) : null;
    return { prompt: p ? promptView(p) : null };
  },
  save_decision: (msg, sender) => saveDecided(msg, sender),
  get_never_save: async () => ({ hosts: await neverList() }),
  remove_never_save: async (msg) => {
    await chrome.storage.local.set({ [NEVER_KEY]: (await neverList()).filter((h) => h !== msg.host) });
    return {};
  },
  passkey_list: async (m, sender) => passkeyCall('mysecrets/passkey_list',
    { origin: passkeyOrigin(sender), rpId: m.rpId, allowCredentials: m.allowCredentials }),
  passkey_get: async (m, sender) => passkeyCall('mysecrets/passkey_get',
    { origin: passkeyOrigin(sender), rpId: m.rpId, challenge: m.challenge, credentialId: m.credentialId }),
  passkey_create: async (m, sender) => passkeyCall('mysecrets/passkey_create', {
    origin: passkeyOrigin(sender), rpId: m.rp && m.rp.id, rpName: m.rp && m.rp.name,
    user: m.user, challenge: m.challenge, excludeCredentials: m.excludeCredentials
  }),
  card_frame: (m, sender) => cardRegister(sender),
  card_pick: async (m, sender) => cardPick(sender.tab ? await chrome.tabs.get(sender.tab.id) : await activeTab(), sender.url),
  card_fill: (m, sender) => cardFill(m, sender),
  card_typed: (m, sender) => cardTyped(m, sender),
  card_submitted: (m, sender) => cardSubmitted(m, sender),
  get_pending_card: async (m, sender) => {
    const p = sender.tab && sender.frameId === 0 ? await getCardPending(sender.tab.id) : null;
    return { prompt: p ? cardPromptView(p) : null };
  },
  card_save_decision: (m, sender) => cardSaveDecided(m, sender),
  autofill: async (msg, sender) => {
    const tab = msg.tabId ? { id: msg.tabId, url: msg.url } : (sender.tab || await activeTab());
    await fillTab(tab.id, msg.id, msg.url || tab.url || '');
    return { success: true };
  }
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handler = handlers[message && message.type];
  if (!handler) {
    sendResponse({ success: false, error: msg('errUnknownMessage', 'Tipo de mensagem desconhecido') });
    return false;
  }
  handler(message, sender)
    .then((result) => sendResponse({ success: true, ...result }))
    .catch((err) => sendResponse({ success: false, error: err.message, locked: !!err.locked, appClosed: !!err.appClosed, name: err.domName }));
  return true; // resposta assíncrona
});

// ===== Menu de contexto e atalho =====

chrome.runtime.onInstalled.addListener(() => {
  // Recém-instalada: já pede a conexão ao app (se estiver aberto)
  ensurePaired().catch(() => {});
  chrome.contextMenus.create({
    id: 'mysecrets-autofill',
    title: msg('menuFill', 'Preencher com MySecrets'),
    contexts: ['editable']
  }, () => chrome.runtime.lastError /* já existe */);
  chrome.contextMenus.create({
    id: 'mysecrets-card',
    title: msg('menuCard', 'Preencher cartão com MySecrets'),
    contexts: ['editable']
  }, () => chrome.runtime.lastError /* já existe */);
});

// Aba fechada: descarta o login pendente dela
chrome.tabs.onRemoved.addListener((tabId) => {
  setPending(tabId, null).catch(() => {});
  setCardFrames(tabId, null).catch(() => {});
  setCardPending(tabId, null).catch(() => {});
  sessionGet(CARD_TYPED_KEY).then((t) => { delete t[tabId]; return chrome.storage.session.set({ [CARD_TYPED_KEY]: t }); }).catch(() => {});
  sessionGet(CARD_PICK_KEY).then((p) => { delete p[tabId]; return chrome.storage.session.set({ [CARD_PICK_KEY]: p }); }).catch(() => {});
});
// Sem limpar ao navegar: navegação de SPA também avisa, e um frame da lista
// que não tem mais campos de cartão simplesmente não preenche nada.

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'mysecrets-autofill') {
    fillFirstMatch(tab).catch((err) => console.warn('Autofill:', err.message));
  }
  if (info.menuItemId === 'mysecrets-card') {
    cardPick(tab, info.frameUrl || info.pageUrl).catch((err) => console.warn('Cartão:', err.message));
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  try {
    if (command === 'autofill') await fillFirstMatch(await activeTab());
    if (command === 'lock') await unpair();
  } catch (err) {
    console.warn('Comando', command, '→', err.message);
  }
});
