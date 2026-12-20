#!/usr/bin/env node
/**
 * MySecrets MCP Server — transporte stdio
 *
 * Expõe o cofre do MySecrets (senhas, tokens e OTPs) para clientes MCP
 * (Claude Desktop, Claude Code, etc.) via stdio. O cliente MCP é quem spawna
 * este processo.
 *
 * Para o modo HTTP (controlado pelo app desktop), veja http-server.js.
 *
 * SEGURANÇA: só devolve segredos enquanto o app MySecrets estiver ABERTO e
 * DESBLOQUEADO. A senha mestra nunca é persistida por este servidor.
 *
 * Gravação (store_secret, store_secret_file): este processo não grava o cofre.
 * Ele repassa a chamada ao servidor local do app (http-server.js, ligado ao
 * desbloquear), que pede confirmação ao usuário e grava pelo app. O endereço
 * vem de <userData>/.mcp-endpoint e o token de <userData>/.mcp-token, os dois
 * criados pelo app.
 *
 * App fechado: um pedido que precisa dele (login pelo celular, gravação,
 * leitura com o cofre bloqueado) abre o app (launch-app.js) e espera o
 * servidor local subir. MYSECRETS_NO_AUTOLAUNCH=1 desliga.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const { dispatch, appError } = require('./core');
const vault = require('./vault');
const launcher = require('./launch-app');

// Maior que o limite do servidor do app (260 s), que por sua vez é maior que o
// prazo de confirmação (240 s) + gravação (10 s): a resposta verdadeira chega antes.
const FORWARD_TIMEOUT = 275000;
// request_unlock: maior que os 320 s do servidor do app (300 s no app)
const UNLOCK_FORWARD_TIMEOUT = 335000;
const activeForwards = new Set();
// App fechado: quanto esperar o servidor local subir depois de abrir o app
const APP_START_TIMEOUT = parseInt(process.env.MYSECRETS_APP_START_TIMEOUT || '30000', 10);

/** Erro de "o app (servidor local) não está rodando": dá para abrir o app e repetir. */
const appDown = (message) => Object.assign(new Error(message), { appDown: true });

function appEndpoint() {
  let port = null;
  try {
    const ep = JSON.parse(fs.readFileSync(path.join(vault.USER_DATA_PATH, '.mcp-endpoint'), 'utf8'));
    port = parseInt(ep.port, 10) || null;
  } catch (_) { /* servidor do app desligado */ }
  if (process.env.MYSECRETS_MCP_PORT) port = parseInt(process.env.MYSECRETS_MCP_PORT, 10) || port;
  let token = process.env.MYSECRETS_MCP_TOKEN || null;
  if (!token) {
    try { token = fs.readFileSync(path.join(vault.USER_DATA_PATH, '.mcp-token'), 'utf8').trim(); } catch (_) { /* sem token */ }
  }
  return { port, token };
}

// Nome do cliente MCP (initialize.clientInfo): vai no pedido de aprovação
let clientInfoName = null;

/** Repassa uma ferramenta ao servidor HTTP do app (gravação, ou leitura que pede aprovação). */
function forwardToApp(name, args, { read = false } = {}) {
  const { port, token } = appEndpoint();
  if (!port || !token) {
    return Promise.reject(appDown(name === 'request_unlock'
      ? 'O MySecrets não está aberto (ou o servidor local está desligado). Abra o app: com um ' +
        'celular pareado, o servidor local já sobe na tela de login e o pedido vai ao celular.'
      : 'O servidor local do MySecrets está desligado. Abra o app, desbloqueie o cofre e ' +
        'ligue o servidor MCP (botão MCP > Iniciar servidor, ou "iniciar ao desbloquear").'
    ));
  }
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/mcp',
      method: 'POST',
      timeout: name === 'request_unlock' ? UNLOCK_FORWARD_TIMEOUT : FORWARD_TIMEOUT,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        Authorization: `Bearer ${token}`,
        // Cabeçalho HTTP só leva latin1: nome com acento ou outro alfabeto vai codificado
        ...(clientInfoName ? { 'X-MySecrets-Client': encodeURIComponent(clientInfoName) } : {})
      }
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        if (res.statusCode === 401) return reject(new Error('O app recusou o token (.mcp-token desatualizado?).'));
        try {
          const msg = JSON.parse(data);
          if (msg.error) return reject(new Error(msg.error.message));
          const text = msg.result && msg.result.content && msg.result.content[0] && msg.result.content[0].text;
          const parsed = JSON.parse(text || '{}');
          if (msg.result.isError) {
            return reject(appError(parsed, read ? 'Falha ao ler' : 'Falha ao gravar'));
          }
          // Leitura: o servidor do app já registrou (mcp-audit.jsonl); aqui não repete
          resolve(read ? { data: parsed, audited: true } : parsed);
        } catch (_) {
          reject(new Error('Resposta inválida do servidor do app.'));
        }
      });
    });
    activeForwards.add(req);
    req.on('close', () => activeForwards.delete(req));
    // Fechar a conexão faz o servidor do app cancelar o pedido: nada é gravado depois
    req.on('timeout', () => req.destroy(new Error('O app não respondeu a tempo; o pedido foi cancelado.')));
    req.on('error', (err) => reject(err.code === 'ECONNREFUSED'
      ? appDown('O servidor local do MySecrets não está rodando. Abra e desbloqueie o app.')
      : err));
    req.end(body);
  });
}

/** O servidor local aceita conexão na porta do .mcp-endpoint? */
function serverUp() {
  const { port, token } = appEndpoint();
  if (!port || !token) return Promise.resolve(false);
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port });
    const fim = (ok) => { sock.destroy(); resolve(ok); };
    sock.setTimeout(1000, () => fim(false));
    sock.once('connect', () => fim(true));
    sock.once('error', () => fim(false));
  });
}

// Uma abertura por vez: vários pedidos ao mesmo tempo esperam a mesma
let appStarting = null;

/** Abre o app e espera o servidor local subir (com celular pareado, já na tela de login). */
function ensureApp() {
  if (appStarting) return appStarting;
  appStarting = (async () => {
    const exe = launcher.launchApp();
    if (!exe) {
      throw appDown('O MySecrets está fechado e não achei o app para abrir. Abra o app ' +
        '(ou informe o caminho em MYSECRETS_APP_PATH).');
    }
    process.stderr.write('[mysecrets-mcp] App fechado: abrindo ' + exe + '\n');
    const limite = Date.now() + APP_START_TIMEOUT;
    while (Date.now() < limite && !shuttingDown) {
      await new Promise((r) => setTimeout(r, 500));
      if (await serverUp()) return;
    }
    throw appDown('Abri o MySecrets, mas o servidor local não ligou. Pareie o celular ' +
      '(Configurações > Celular) ou ligue o servidor no painel MCP.');
  })().finally(() => { appStarting = null; });
  return appStarting;
}

/** Repassa ao app; se ele estiver fechado, abre e repete uma vez. */
async function forwardOpeningApp(name, args, opts) {
  try {
    return await forwardToApp(name, args, opts);
  } catch (e) {
    if (!e.appDown || !launcher.autoLaunchEnabled()) throw e;
    await ensureApp();
    return forwardToApp(name, args, opts);
  }
}

const ctx = {
  forward: (name, args) => forwardOpeningApp(name, args),
  // Cofre bloqueado (ou aprovação "sempre"): o app pede a aprovação e lê
  requestRead: async (name, args) => {
    try {
      return await forwardOpeningApp(name, args, { read: true });
    } catch (e) {
      // Servidor do app desligado: explica o bloqueio em vez do erro de conexão
      if (!(e instanceof vault.VaultLockedError) && !e.declined && !e.expired && !e.cancelled && /servidor local/i.test(e.message)) {
        throw new vault.VaultLockedError('LOCKED');
      }
      throw e;
    }
  },
  get client() { return clientInfoName || 'agente-stdio'; }
};

// O cliente MCP pode fechar o pipe enquanto um pedido espera confirmação:
// escrever no stdout fechado dá EPIPE. Encerra limpo em vez de cair.
let shuttingDown = false;

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  // Cancela gravações em espera (o servidor do app fecha o modal e não grava)
  for (const req of activeForwards) req.destroy();
  setImmediate(() => process.exit(0));
}

process.stdout.on('error', (err) => {
  if (err.code !== 'EPIPE' && err.code !== 'ERR_STREAM_DESTROYED') {
    process.stderr.write('[mysecrets-mcp] erro no stdout: ' + err.message + '\n');
  }
  shutdown();
});

function send(msg) {
  if (shuttingDown || process.stdout.destroyed || !process.stdout.writable) return;
  try {
    process.stdout.write(JSON.stringify(msg) + '\n');
  } catch (_) {
    shutdown();
  }
}

// Leitura de mensagens JSON-RPC delimitadas por newline
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch (err) {
      process.stderr.write('[mysecrets-mcp] JSON inválido: ' + err.message + '\n');
      continue;
    }
    if (msg && msg.method === 'initialize' && msg.params && msg.params.clientInfo) {
      clientInfoName = String(msg.params.clientInfo.name || '').slice(0, 60) || null;
    }
    dispatch(msg, ctx).then((response) => { if (response) send(response); }, () => {});
  }
});

// stdin fechado = cliente foi embora: ninguém vai ler as respostas pendentes
process.stdin.on('end', shutdown);
process.stdin.on('close', shutdown);
process.stdin.on('error', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGPIPE', shutdown);

process.stderr.write('[mysecrets-mcp] Servidor MCP (stdio) iniciado. Cofre: ' + vault.USER_DATA_PATH + '\n');
