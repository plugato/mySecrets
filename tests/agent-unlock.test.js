// Login pedido por agente (request_unlock): src/main/agent-access.js com
// Electron, celular e bandeja simulados, e a ferramenta em mcp-server/core.js.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mysecrets-unlock-'));
process.env.MYSECRETS_DATA_DIR = DATA_DIR;
process.on('exit', () => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

// ===== Simulações =====

const handlers = {};
let enviados = [];
const fakeWindow = {
  isDestroyed: () => false, isMinimized: () => false, restore() {}, show() {}, focus() {},
  webContents: { send: (canal, dados) => enviados.push({ canal, dados }) }
};
const fakeElectron = {
  ipcMain: { handle: (canal, fn) => { handlers[canal] = fn; }, on() {} },
  app: { getPath: () => DATA_DIR, getLocale: () => 'pt-BR', on() {} }
};
const celular = { phones: true };
const fakePhone = { hasPhones: () => celular.phones, requestRemoteApproval: () => new Promise(() => {}) };
const fakeTray = { setReadWindow() {} };
const fakeI18n = { t: (s, v) => (v ? s.replace(/\{(\w+)\}/g, (m, k) => (k in v ? String(v[k]) : m)) : s) };

const MAIN = path.join(__dirname, '..', 'src', 'main');
const origLoad = Module._load;
Module._load = function (request, parent, ...rest) {
  if (request === 'electron') return fakeElectron;
  if (parent && parent.filename && parent.filename.startsWith(MAIN)) {
    if (request === './phone') return fakePhone;
    if (request === './tray') return fakeTray;
    if (request === './i18n') return fakeI18n;
  }
  return origLoad.call(this, request, parent, ...rest);
};
const access = require('../src/main/agent-access');
Module._load = origLoad;
const core = require('../mcp-server/core');

const PASSWORD = 'senha-mestra-de-teste-123!';
const app = { password: null };
access.register({
  getWindow: () => fakeWindow,
  userDataPath: DATA_DIR,
  currentSessionPassword: () => app.password,
  readEntries: async () => [],
  openAgentSession: async () => {},
  closeAgentSession: () => {}
});

/** O renderer abriu o cofre (login pelo celular ou senha digitada). */
function desbloquear() {
  app.password = PASSWORD;
  access.onUnlock();
}

function reset() {
  app.password = null;
  celular.phones = true;
  enviados = [];
}

async function esperarCanal(canal, n = 1) {
  for (let i = 0; i < 200; i++) {
    const achados = enviados.filter((e) => e.canal === canal);
    if (achados.length >= n) return achados[n - 1].dados;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`renderer não recebeu ${canal}`);
}

const responderRenderer = (jobId, result) => handlers['agent-unlock-result']({}, jobId, result);

// ===== Processo principal =====

test('cofre já aberto: volta na hora, sem pedir nada ao renderer', async () => {
  reset();
  app.password = PASSWORD;
  const r = await access.handleUnlock('u0', { client: 'claude-code' });
  assert.deepStrictEqual(r, { success: true, alreadyUnlocked: true });
  assert.strictEqual(enviados.length, 0);
});

test('sem celular pareado: erro "bloqueado" na hora', async () => {
  reset();
  celular.phones = false;
  const r = await access.handleUnlock('u1', { client: 'claude-code' });
  assert.strictEqual(r.success, false);
  assert.strictEqual(r.locked, true);
  assert.match(r.error, /Nenhum celular pareado/);
  assert.strictEqual(enviados.length, 0);
});

test('aprovado no celular: a tela de login abre o cofre e o agente recebe "desbloqueado"', async () => {
  reset();
  const p = access.handleUnlock('u2', { client: 'claude-code', reason: 'atualizar\no token' });
  const pedido = await esperarCanal('agent-unlock-request');
  assert.strictEqual(pedido.client, 'claude-code');
  assert.strictEqual(pedido.reason, 'atualizar o token', 'uma linha só');
  // O renderer faz o login (createSession dispara onUnlock) e depois responde
  desbloquear();
  await responderRenderer(pedido.jobId, { success: true });
  const r = await p;
  assert.strictEqual(r.success, true);
  assert.strictEqual(r.via, 'phone', 'aprovado no celular, mesmo com a sessão aberta antes da resposta');
});

test('senha digitada no PC também libera; o pedido ao celular é cancelado', async () => {
  reset();
  const p = access.handleUnlock('u3', { client: 'codex' });
  const pedido = await esperarCanal('agent-unlock-request');
  desbloquear();
  const r = await p;
  assert.strictEqual(r.success, true);
  assert.strictEqual(r.via, 'pc');
  assert.strictEqual(await esperarCanal('agent-unlock-cancel'), pedido.jobId);
});

test('negado no celular: o agente recebe "declined"', async () => {
  reset();
  const p = access.handleUnlock('u4', { client: 'claude-code' });
  const pedido = await esperarCanal('agent-unlock-request');
  await responderRenderer(pedido.jobId, { success: false, declined: true, error: 'Pedido negado no celular' });
  const r = await p;
  assert.strictEqual(r.success, false);
  assert.strictEqual(r.declined, true);
  assert.strictEqual(app.password, null);
});

test('"Cancelar pedido ao celular" no PC: o agente fica sabendo na hora', async () => {
  reset();
  const p = access.handleUnlock('u5', { client: 'claude-code' });
  const pedido = await esperarCanal('agent-unlock-request');
  await responderRenderer(pedido.jobId, { success: false, cancelled: true });
  const r = await p;
  assert.strictEqual(r.success, false);
  assert.strictEqual(r.cancelled, true);
});

test('dois agentes ao mesmo tempo: um pedido só ao celular, os dois liberados', async () => {
  reset();
  const a = access.handleUnlock('u6', { client: 'claude-code' });
  const b = access.handleUnlock('u7', { client: 'codex' });
  const pedido = await esperarCanal('agent-unlock-request');
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(enviados.filter((e) => e.canal === 'agent-unlock-request').length, 1);
  desbloquear();
  await responderRenderer(pedido.jobId, { success: true });
  const [ra, rb] = await Promise.all([a, b]);
  assert.strictEqual(ra.success, true);
  assert.strictEqual(rb.success, true);
});

test('agente desistiu (conexão fechada): cancela o pedido ao celular que ele começou', async () => {
  reset();
  const p = access.handleUnlock('u8', { client: 'claude-code' });
  const pedido = await esperarCanal('agent-unlock-request');
  access.cancelUnlock('u8');
  const r = await p;
  assert.strictEqual(r.success, false);
  assert.strictEqual(r.cancelled, true);
  assert.strictEqual(await esperarCanal('agent-unlock-cancel'), pedido.jobId);
});

// ===== Ferramenta MCP =====

function chamar(ctx, args = {}) {
  return core.dispatch({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'request_unlock', arguments: args } }, ctx)
    .then((r) => ({ isError: !!r.result.isError, body: JSON.parse(r.result.content[0].text) }));
}

test('request_unlock aparece para agentes e não para a extensão', async () => {
  const lista = (ctx) => core.dispatch({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, ctx).then((r) => r.result.tools.map((t) => t.name));
  assert.ok((await lista({})).includes('request_unlock'));
  assert.ok(!(await lista({ allowWrite: false })).includes('request_unlock'));
  const r = await chamar({ allowWrite: false });
  assert.strictEqual(r.isError, true);
});

test('request_unlock: leva o motivo ao app e devolve "desbloqueado"', async () => {
  let recebido = null;
  const r = await chamar({ requestUnlock: async (p) => { recebido = p; return { success: true, via: 'phone' }; } }, { reason: '  trocar   a senha ' });
  assert.deepStrictEqual(recebido, { reason: 'trocar a senha' });
  assert.strictEqual(r.isError, false);
  assert.strictEqual(r.body.unlocked, true);
  assert.strictEqual(r.body.via, 'phone');
});

test('request_unlock negado: erro com "declined" para o agente', async () => {
  const r = await chamar({ requestUnlock: async () => ({ success: false, declined: true, error: 'Pedido negado no celular' }) });
  assert.strictEqual(r.isError, true);
  assert.strictEqual(r.body.declined, true);
  assert.match(r.body.error, /negado/);
});

test('request_unlock no stdio: repassa ao servidor do app', async () => {
  const chamadas = [];
  const r = await chamar({ forward: async (nome, args) => { chamadas.push([nome, args]); return { unlocked: true }; } }, { reason: 'x' });
  assert.deepStrictEqual(chamadas, [['request_unlock', { reason: 'x' }]]);
  assert.strictEqual(r.body.unlocked, true);
});

test('vault_status bloqueado indica que dá para pedir o login', async () => {
  const r = await core.dispatch({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'vault_status', arguments: {} } }, { requestUnlock: async () => ({}) });
  const body = JSON.parse(r.result.content[0].text);
  assert.strictEqual(body.accessible, false);
  assert.strictEqual(body.unlockAvailable, true);
});
