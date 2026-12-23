// Service worker da extensão (chrome-extension/background.js) com chrome.* e
// fetch simulados: o preenchimento só envia a senha para a aba certa, do site
// certo, e a busca do site usa match_url (casamento pelo app, não textual).
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { matchUrl } = require('../mcp-server/core');

const VAULT = [
  { id: 'gh', type: 'login', title: 'GitHub', url: 'https://github.com', username: 'eu', password: 'senha-gh' },
  { id: 'gh2fa', type: 'mfa', title: 'GitHub 2FA', url: 'https://github.com' },
  { id: 'gl', type: 'login', title: 'GitLab', url: 'https://gitlab.com', username: 'eu', password: 'senha-gl' },
  // Duas entradas do mesmo usuário no mesmo site (uma velha, uma atual)
  { id: 'nf-velha', type: 'login', title: 'Netflix antiga', url: 'https://netflix.com', username: 'eu', password: 'antiga' },
  { id: 'nf', type: 'login', title: 'Netflix', url: 'https://netflix.com', username: 'eu', password: 'atual' }
];

function setup() {
  const tabs = new Map([[1, { id: 1, url: 'https://github.com/login' }]]);
  const sent = [];
  const rpcCalls = [];
  const listeners = {};
  const store = {};
  const ev = (name) => ({ addListener: (fn) => { listeners[name] = fn; } });
  const area = {
    get: async (k) => (typeof k === 'string' ? { [k]: store[k] } : {}),
    set: async (o) => { Object.assign(store, o); },
    remove: async (k) => { delete store[k]; }
  };
  store.mysecrets_conn = { url: 'http://127.0.0.1:8765/mcp', token: 'tk' };

  globalThis.chrome = {
    storage: { local: area, session: area },
    runtime: { onMessage: ev('message'), onInstalled: ev('installed') },
    tabs: {
      get: async (id) => ({ ...tabs.get(id) }),
      query: async () => [tabs.get(1)],
      sendMessage: async (tabId, msg, opts) => { sent.push({ tabId, msg, opts }); },
      onRemoved: ev('removed')
    },
    contextMenus: { create: () => {}, onClicked: ev('menu') },
    commands: { onCommand: ev('command') }
  };

  // Servidor do app simulado: responde as ferramentas usadas pela extensão
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.method && body.method.startsWith('mysecrets/card_')) {
      rpcCalls.push({ name: body.method, args: body.params });
      const result = body.method === 'mysecrets/card_list'
        ? { cards: [{ id: 'c1', title: 'Nubank', brand: 'mastercard', last4: '4444' }] }
        : body.method === 'mysecrets/card_known' ? { known: body.params.number === '5555555555554444' }
          : body.method === 'mysecrets/card_save' ? { success: true, id: 'novo', mode: 'new' }
            : { id: 'c1', number: '5555555555554444', holder: 'EU', expMonth: '02', expYear: '2099', cvv: '321' };
      return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: body.id, result }) };
    }
    const { name, arguments: args } = body.params;
    rpcCalls.push({ name, args });
    let data;
    if (name === 'vault_status') data = { accessible: true };
    else if (name === 'match_url') {
      const r = matchUrl(VAULT, args.url, { types: args.types });
      data = { count: r.length, results: r.map(({ id, title, type, url, username }) => ({ id, title, type, url, username })) };
    } else if (name === 'get_credentials') data = { ...VAULT.find((e) => e.id === args.id) };
    else if (name === 'get_otp') data = { id: args.id, code: '123456' };
    else data = {};
    return {
      ok: true, status: 200,
      json: async () => ({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify(data) }] } })
    };
  };

  return { tabs, sent, rpcCalls, listeners };
}

async function loadBackground() {
  const file = pathToFileURL(path.join(__dirname, '..', 'chrome-extension', 'background.js')).href;
  await import(`${file}?t=${Date.now()}${Math.random()}`);
}

function ask(listeners, message, sender = {}) {
  return new Promise((resolve) => listeners.message(message, sender, resolve));
}

test('lista do popup usa match_url e só traz logins do site', async () => {
  const env = setup();
  await loadBackground();
  const res = await ask(env.listeners, { type: 'find_entries_for_url', url: 'https://github.com/login' });
  assert.strictEqual(res.success, true);
  assert.deepStrictEqual(res.entries.map((e) => e.id), ['gh']);
  assert.ok(env.rpcCalls.every((c) => c.name !== 'search_secrets'), 'sem busca textual');

  const parecido = await ask(env.listeners, { type: 'find_entries_for_url', url: 'https://hub.com/login' });
  assert.deepStrictEqual(parecido.entries, []);
});

test('preencher: envia login + 2FA do site para o frame principal da aba', async () => {
  const env = setup();
  await loadBackground();
  const res = await ask(env.listeners, { type: 'autofill', id: 'gh', tabId: 1, url: 'https://github.com/login' });
  assert.strictEqual(res.success, true, res.error);
  assert.strictEqual(env.sent.length, 1);
  assert.strictEqual(env.sent[0].msg.entry.password, 'senha-gh');
  assert.strictEqual(env.sent[0].msg.entry.mfaCode, '123456', '2FA separado do mesmo site');
  assert.deepStrictEqual(env.sent[0].opts, { frameId: 0 });
  assert.ok(env.rpcCalls.some((c) => c.name === 'get_otp' && c.args.id === 'gh2fa'), 'OTP pelo id, não por busca');
});

test('preencher: recusa entrada de outro site', async () => {
  const env = setup();
  await loadBackground();
  const res = await ask(env.listeners, { type: 'autofill', id: 'gl', tabId: 1, url: 'https://github.com/login' });
  assert.strictEqual(res.success, false);
  assert.match(res.error, /não é deste site/);
  assert.strictEqual(env.sent.length, 0);
  assert.ok(!env.rpcCalls.some((c) => c.name === 'get_credentials'), 'nem chega a ler a senha');
});

test('preencher: recusa se a aba navegou para outro site depois do popup abrir', async () => {
  const env = setup();
  await loadBackground();
  env.tabs.set(1, { id: 1, url: 'https://evil.example.com/' });
  const res = await ask(env.listeners, { type: 'autofill', id: 'gh', tabId: 1, url: 'https://github.com/login' });
  assert.strictEqual(res.success, false);
  assert.match(res.error, /página mudou/);
  assert.strictEqual(env.sent.length, 0);
});

test('preencher: recusa se a aba navega durante a busca da senha', async () => {
  const env = setup();
  await loadBackground();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const r = await realFetch(url, init);
    if (JSON.parse(init.body).params.name === 'get_credentials') env.tabs.set(1, { id: 1, url: 'https://evil.example.com/' });
    return r;
  };
  const res = await ask(env.listeners, { type: 'autofill', id: 'gh', tabId: 1, url: 'https://github.com/login' });
  assert.strictEqual(res.success, false);
  assert.match(res.error, /página mudou/);
  assert.strictEqual(env.sent.length, 0);
});

// ===== Passkeys =====

function comPasskeys(env, resposta) {
  const anterior = globalThis.fetch;
  env.passkeyCalls = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (!String(body.method).startsWith('mysecrets/passkey')) return anterior(url, init);
    env.passkeyCalls.push(body);
    const r = resposta(body);
    return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: body.id, ...r }) };
  };
}

test('passkeys: a origem vem da aba (sender), nunca da mensagem; só o frame principal', async () => {
  const env = setup();
  await loadBackground();
  comPasskeys(env, () => ({ result: { rpId: 'github.com', passkeys: [] } }));
  const sender = { tab: { id: 1, url: 'https://github.com/login' }, frameId: 0, url: 'https://github.com/login?next=/x' };
  const r = await ask(env.listeners, { type: 'passkey_list', rpId: 'github.com', origin: 'https://evil.com' }, sender);
  assert.strictEqual(r.success, true, r.error);
  assert.strictEqual(env.passkeyCalls[0].params.origin, 'https://github.com');

  const iframe = await ask(env.listeners, { type: 'passkey_get', rpId: 'github.com', challenge: 'x', credentialId: 'y' }, { ...sender, frameId: 3 });
  assert.strictEqual(iframe.success, false);
  assert.strictEqual(iframe.name, 'NotAllowedError');
  const semAba = await ask(env.listeners, { type: 'passkey_create', rp: { id: 'github.com' } }, { frameId: 0, url: 'https://github.com' });
  assert.strictEqual(semAba.success, false);
  assert.strictEqual(env.passkeyCalls.length, 1, 'nada foi ao app');
});

test('passkeys: o nome do erro do app chega à página; criar repassa só os campos esperados', async () => {
  const env = setup();
  await loadBackground();
  comPasskeys(env, (b) => (b.method === 'mysecrets/passkey_create'
    ? { result: { credential: { id: 'novo' } } }
    : { error: { code: -32000, message: 'rpId é um sufixo público', data: { name: 'SecurityError' } } }));
  const sender = { tab: { id: 1, url: 'https://login.exemplo.com.br/' }, frameId: 0, url: 'https://login.exemplo.com.br/' };
  const erro = await ask(env.listeners, { type: 'passkey_list', rpId: 'com.br' }, sender);
  assert.deepStrictEqual({ success: erro.success, name: erro.name }, { success: false, name: 'SecurityError' });

  const ok = await ask(env.listeners, { type: 'passkey_create', rp: { id: 'exemplo.com.br', name: 'Ex' }, user: { id: 'dQ', name: 'eu' }, challenge: 'Y2g', excludeCredentials: [], extra: 'x' }, sender);
  assert.deepStrictEqual(ok.credential, { id: 'novo' });
  const p = env.passkeyCalls.find((c) => c.method === 'mysecrets/passkey_create').params;
  assert.deepStrictEqual(Object.keys(p).sort(), ['challenge', 'excludeCredentials', 'origin', 'rpId', 'rpName', 'user']);
  assert.strictEqual(p.origin, 'https://login.exemplo.com.br');
});

// ===== Oferecer salvar / atualizar =====

const NETFLIX = { tab: { id: 1, url: 'https://netflix.com/login' }, frameId: 0 };
const enviar = (env, extra) => ask(env.listeners, { type: 'login_submitted', url: 'https://netflix.com/login', username: 'eu', ...extra }, NETFLIX);
const prompts = (env) => env.sent.filter((s) => s.msg.type === 'show_save_prompt');

test('salvar: mesma senha de qualquer entrada do usuário não pergunta nada', async () => {
  const env = setup();
  await loadBackground();
  for (const password of ['atual', 'antiga']) {
    const r = await enviar(env, { password, kind: 'login' });
    assert.strictEqual(r.success, true, r.error);
    assert.ok(!r.deferred);
  }
  assert.deepStrictEqual(prompts(env), []);
  const p = await ask(env.listeners, { type: 'get_pending_save' }, NETFLIX);
  assert.strictEqual(p.prompt, null);
});

test('salvar: senha diferente no login comum só pergunta depois que o login deu certo', async () => {
  const env = setup();
  await loadBackground();
  const r = await enviar(env, { password: 'outra', kind: 'login' });
  assert.strictEqual(r.deferred, true);
  assert.deepStrictEqual(prompts(env), [], 'nada aparece enquanto o formulário está na tela');
  const p = await ask(env.listeners, { type: 'get_pending_save' }, NETFLIX);
  assert.strictEqual(p.prompt.mode, 'update');
  assert.strictEqual(p.prompt.afterLogin, true);
  assert.strictEqual(p.prompt.password, undefined, 'a página nunca vê a senha');
});

test('salvar: tela de troca de senha pergunta na hora', async () => {
  const env = setup();
  await loadBackground();
  const r = await enviar(env, { password: 'nova', kind: 'change' });
  assert.ok(!r.deferred);
  assert.strictEqual(prompts(env).length, 1);
  assert.strictEqual(prompts(env)[0].msg.prompt.mode, 'update');
  assert.strictEqual(prompts(env)[0].msg.prompt.afterLogin, false);
});

test('salvar: envio com a senha certa apaga a pergunta pendente de um envio anterior', async () => {
  const env = setup();
  await loadBackground();
  await enviar(env, { password: 'atu', kind: 'login' }); // capturada pela metade
  await enviar(env, { password: 'atual', kind: 'login' });
  const p = await ask(env.listeners, { type: 'get_pending_save' }, NETFLIX);
  assert.strictEqual(p.prompt, null);
});

// ===== Cartões =====

const LOJA = 'https://loja.exemplo.com/checkout';
const frame = (frameId, url = LOJA) => ({ tab: { id: 1, url: LOJA }, frameId, url });

test('cartão: lista abre no frame principal e o cartão vai só aos frames com campos', async () => {
  const env = setup();
  env.tabs.set(1, { id: 1, url: LOJA });
  await loadBackground();
  // Frame principal e o iframe do processador de pagamento têm campos de cartão
  await ask(env.listeners, { type: 'card_frame' }, frame(0));
  await ask(env.listeners, { type: 'card_frame' }, frame(7, 'https://js.pagamentos.com/campo'));
  // Anúncio de terceiros com campos de cartão falsos
  await ask(env.listeners, { type: 'card_frame' }, frame(9, 'https://anuncio.com/x'));

  const pick = await ask(env.listeners, { type: 'card_pick' }, frame(7, 'https://js.pagamentos.com/campo'));
  assert.strictEqual(pick.success, true, pick.error);
  const lista = env.sent.find((s) => s.msg.type === 'show_card_picker');
  assert.deepStrictEqual(lista.opts, { frameId: 0 });
  assert.ok(!JSON.stringify(lista.msg).includes('5555555555554444'), 'a lista não tem o número');

  const fill = await ask(env.listeners, { type: 'card_fill', id: 'c1' }, frame(0));
  assert.strictEqual(fill.success, true, fill.error);
  const envios = env.sent.filter((s) => s.msg.type === 'fill_card');
  assert.deepStrictEqual(envios.map((s) => s.opts.frameId).sort(), [0, 7], 'a página e o processador; o anúncio não');
  assert.strictEqual(envios[0].msg.card.number, '5555555555554444');
  assert.deepStrictEqual(envios.map((s) => s.msg.origin).sort(), ['https://js.pagamentos.com', 'https://loja.exemplo.com']);
  assert.strictEqual(envios[0].msg.card.pin, undefined);
});

test('cartão: escolha vinda de um iframe e página http são recusadas', async () => {
  const env = setup();
  env.tabs.set(1, { id: 1, url: LOJA });
  await loadBackground();
  await ask(env.listeners, { type: 'card_frame' }, frame(3, 'https://anuncio.com/x'));
  const iframe = await ask(env.listeners, { type: 'card_fill', id: 'c1' }, frame(3, 'https://anuncio.com/x'));
  assert.strictEqual(iframe.success, false);
  assert.ok(!env.rpcCalls.some((c) => c.name === 'mysecrets/card_get'), 'nada foi pedido ao app');

  env.tabs.set(1, { id: 1, url: 'http://loja.exemplo.com/checkout' });
  const http = await ask(env.listeners, { type: 'card_pick' }, { tab: { id: 1 }, frameId: 0, url: 'http://loja.exemplo.com/checkout' });
  assert.strictEqual(http.success, false);
});

// ===== Salvar o cartão digitado =====

const PAGINA = { tab: { id: 1 }, frameId: 0, url: 'https://loja.com/checkout' };
const PSP_FRAME = { tab: { id: 1 }, frameId: 7, url: 'https://pay.psp.com/campo' };

test('cartão digitado: junta os frames e pergunta só na página principal', async () => {
  const env = setup();
  env.tabs.set(1, { id: 1, url: 'https://loja.com/checkout' });
  await loadBackground();
  await ask(env.listeners, { type: 'card_typed', number: '4111 1111 1111 1111', cvv: '123' }, PSP_FRAME);
  await ask(env.listeners, { type: 'card_typed', holder: 'FULANO', exp: '07/31' }, PAGINA);
  assert.ok(env.sent.some((s) => s.msg.type === 'card_armed' && s.opts.frameId === 0), 'página principal armada');
  await ask(env.listeners, { type: 'card_submitted' }, PAGINA);
  const p = env.sent.find((s) => s.msg.type === 'show_card_save');
  assert.strictEqual(p.opts.frameId, 0);
  assert.deepStrictEqual(p.msg.prompt, { host: 'loja.com', last4: '1111', expMonth: '07', expYear: '2031' });
  assert.ok(!JSON.stringify(p.msg).includes('4111111111111111'), 'número inteiro não vai para a página');

  // Só a página principal decide; um iframe não salva
  assert.deepStrictEqual(await ask(env.listeners, { type: 'card_save_decision', action: 'save' }, PSP_FRAME), { success: true });
  const r = await ask(env.listeners, { type: 'card_save_decision', action: 'save' }, PAGINA);
  assert.strictEqual(r.saved, true);
  const save = env.rpcCalls.find((c) => c.name === 'mysecrets/card_save');
  assert.deepStrictEqual(save.args, { number: '4111111111111111', holder: 'FULANO', expMonth: '07', expYear: '2031', cvv: '123', url: 'https://loja.com/checkout' });
  // Decidido: não pergunta de novo
  assert.strictEqual((await ask(env.listeners, { type: 'get_pending_card' }, PAGINA)).prompt, null);
});

test('cartão digitado: já no cofre, número inválido ou página http não perguntam', async () => {
  const env = setup();
  env.tabs.set(1, { id: 1, url: 'https://loja.com/checkout' });
  await loadBackground();
  await ask(env.listeners, { type: 'card_typed', number: '5555 5555 5555 4444' }, PAGINA);
  await ask(env.listeners, { type: 'card_submitted' }, PAGINA);
  await ask(env.listeners, { type: 'card_typed', number: '4111 1111 1111 1112' }, PAGINA); // Luhn falha
  await ask(env.listeners, { type: 'card_submitted' }, PAGINA);
  env.tabs.set(1, { id: 1, url: 'http://loja.com/checkout' });
  await ask(env.listeners, { type: 'card_typed', number: '4111111111111111' }, { ...PAGINA, url: 'http://loja.com/checkout' });
  await ask(env.listeners, { type: 'card_submitted' }, PAGINA);
  assert.ok(!env.sent.some((s) => s.msg.type === 'show_card_save'));
  assert.ok(!env.rpcCalls.some((c) => c.name === 'mysecrets/card_save'));
});

// App fechado/bloqueado: `estado` controla o que o app simulado responde e
// `aoAbrir` roda quando a extensão abre o link mysecrets://open.
function setupFechado(estado, aoAbrir) {
  const env = setup();
  const abertas = [];
  const fechadas = [];
  const fetchAberto = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (estado.fechado) throw new TypeError('Failed to fetch');
    if (estado.bloqueado) {
      const { id, params } = JSON.parse(init.body);
      const data = params.name === 'vault_status' ? { accessible: false } : { error: 'Cofre bloqueado', locked: true };
      return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id, result: { isError: !!data.error, content: [{ type: 'text', text: JSON.stringify(data) }] } }) };
    }
    return fetchAberto(url, init);
  };
  globalThis.chrome.tabs.create = async (o) => {
    abertas.push(o);
    env.tabs.set(99, { id: 99, url: o.url, active: true });
    aoAbrir();
    return { id: 99 };
  };
  globalThis.chrome.tabs.remove = async (id) => { fechadas.push(id); env.tabs.delete(id); };
  globalThis.chrome.tabs.update = async () => {};
  return { ...env, abertas, fechadas };
}
const PAGINA_GH = { tab: { id: 1, url: 'https://github.com/login' }, frameId: 0 };

test('app fechado: a página sabe, o botão abre o app, espera o desbloqueio e recebe os logins', async () => {
  const estado = { fechado: true };
  const env = setupFechado(estado, () => {
    estado.fechado = false;
    estado.bloqueado = true;
    setTimeout(() => { estado.bloqueado = false; }, 1500);
  });
  await loadBackground();
  const antes = await ask(env.listeners, { type: 'find_entries_for_url', url: 'https://github.com/login' }, PAGINA_GH);
  assert.strictEqual(antes.success, false);
  assert.strictEqual(antes.appClosed, true);
  assert.strictEqual(env.abertas.length, 0, 'só consultar não abre o app');

  // URL da mensagem é ignorada: vale a da aba
  const res = await ask(env.listeners, { type: 'unlock_and_find', url: 'https://gitlab.com' }, PAGINA_GH);
  assert.strictEqual(res.success, true, res.error);
  assert.deepStrictEqual(res.entries.map((e) => e.id), ['gh']);
  assert.deepStrictEqual(env.abertas.map((a) => a.url), ['mysecrets://open']);
  assert.deepStrictEqual(env.fechadas, [99], 'a aba do link é fechada');
});

test('cofre bloqueado: o atalho chama o app e preenche depois do desbloqueio', async () => {
  const estado = { bloqueado: true };
  const env = setupFechado(estado, () => { estado.bloqueado = false; });
  await loadBackground();
  const antes = await ask(env.listeners, { type: 'find_entries_for_url', url: 'https://github.com/login' }, PAGINA_GH);
  assert.strictEqual(antes.locked, true);
  assert.strictEqual(antes.appClosed, false);
  await env.listeners.command('autofill');
  assert.strictEqual(env.abertas.length, 1);
  assert.strictEqual(env.sent[0].msg.entry.password, 'senha-gh');
});

test('app fechado: iframe ou extensão desconectada não abrem o app', async () => {
  const env = setupFechado({ fechado: true }, () => {});
  await loadBackground();
  assert.strictEqual((await ask(env.listeners, { type: 'unlock_and_find' }, { ...PAGINA_GH, frameId: 3 })).success, false);
  await globalThis.chrome.storage.local.remove('mysecrets_conn');
  assert.strictEqual((await ask(env.listeners, { type: 'unlock_and_find' }, PAGINA_GH)).success, false);
  assert.strictEqual(env.abertas.length, 0);
});
