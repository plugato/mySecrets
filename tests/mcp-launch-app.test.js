// stdio (mcp-server/index.js) com o app fechado: abre o app (launch-app.js),
// espera o servidor local subir e repassa o pedido.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const launcher = require('../mcp-server/launch-app');

// ===== Qual binário abrir =====

test('MYSECRETS_APP_PATH vence', () => {
  assert.strictEqual(launcher.appExecutable({ env: { MYSECRETS_APP_PATH: '/x/app' }, exists: () => false }), '/x/app');
});

test('rodando pelo binário do app (ELECTRON_RUN_AS_NODE): abre ele mesmo', () => {
  const exe = launcher.appExecutable({
    env: {}, platform: 'linux', execPath: '/opt/MySecrets/mysecrets', versions: { electron: '39.0.0' }, exists: () => false
  });
  assert.strictEqual(exe, '/opt/MySecrets/mysecrets');
});

test('Node comum: procura a instalação padrão de cada sistema', () => {
  const achar = (platform, env, existe) => launcher.appExecutable({
    env, platform, execPath: '/usr/bin/node', versions: {}, exists: (p) => p === existe
  });
  assert.strictEqual(achar('linux', {}, '/opt/MySecrets/mysecrets'), '/opt/MySecrets/mysecrets');
  const win = 'C:\\Users\\eu\\AppData\\Local\\Programs\\MySecrets\\MySecrets.exe';
  assert.strictEqual(achar('win32', { LOCALAPPDATA: 'C:\\Users\\eu\\AppData\\Local' }, win), win);
  assert.strictEqual(achar('darwin', {}, '/Applications/MySecrets.app/Contents/MacOS/MySecrets'), '/Applications/MySecrets.app/Contents/MacOS/MySecrets');
  assert.strictEqual(achar('linux', {}, '/nada'), null);
});

test('abre desligado do agente e como app (sem ELECTRON_RUN_AS_NODE)', () => {
  const chamadas = [];
  const fakeSpawn = (cmd, args, opts) => {
    chamadas.push({ cmd, args, opts });
    return { on() {}, unref() { chamadas[0].unref = true; } };
  };
  const exe = launcher.launchApp({
    env: { MYSECRETS_APP_PATH: '/opt/MySecrets/mysecrets', ELECTRON_RUN_AS_NODE: '1', MYSECRETS_MCP_TOKEN: 't', HOME: '/h' },
    spawn: fakeSpawn
  });
  assert.strictEqual(exe, '/opt/MySecrets/mysecrets');
  assert.strictEqual(chamadas.length, 1);
  const { opts } = chamadas[0];
  assert.strictEqual(opts.detached, true);
  assert.strictEqual(opts.stdio, 'ignore');
  assert.strictEqual(opts.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.strictEqual(opts.env.MYSECRETS_MCP_TOKEN, undefined);
  assert.strictEqual(opts.env.HOME, '/h');
  assert.strictEqual(chamadas[0].unref, true);
});

test('MYSECRETS_NO_AUTOLAUNCH=1 desliga', () => {
  assert.strictEqual(launcher.autoLaunchEnabled({ MYSECRETS_NO_AUTOLAUNCH: '1' }), false);
  assert.strictEqual(launcher.autoLaunchEnabled({}), true);
});

// ===== stdio de verdade com um "app" simulado =====

/** "App" que sobe um servidor local, grava .mcp-endpoint/.mcp-token e responde request_unlock. */
function fakeApp(dir) {
  const script = path.join(dir, 'fake-app.js');
  fs.writeFileSync(script, `#!${process.execPath}
const http = require('http'), fs = require('fs'), path = require('path');
const dir = process.env.MYSECRETS_DATA_DIR;
fs.writeFileSync(path.join(dir, 'app.pid'), String(process.pid));
fs.writeFileSync(path.join(dir, 'app.env'), JSON.stringify({ runAsNode: process.env.ELECTRON_RUN_AS_NODE || null }));
const srv = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => { b += c; });
  req.on('end', () => {
    const m = JSON.parse(b);
    res.setHeader('Content-Type', 'application/json');
    const auth = req.headers.authorization === 'Bearer tk';
    res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text',
      text: JSON.stringify(auth ? { unlocked: true, via: 'phone', tool: m.params.name } : { error: 'token' }) }] } }));
  });
});
// Demora um pouco para subir, como o app de verdade
setTimeout(() => srv.listen(0, '127.0.0.1', () => {
  fs.writeFileSync(path.join(dir, '.mcp-token'), 'tk');
  fs.writeFileSync(path.join(dir, '.mcp-endpoint'), JSON.stringify({ port: srv.address().port }));
}), 300);
setTimeout(() => process.exit(0), 30000);
`, { mode: 0o755 });
  return script;
}

function stdioCall(t, env, msg) {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'mcp-server', 'index.js')], {
    env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe']
  });
  t.after(() => child.kill());
  let out = '';
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('sem resposta do stdio: ' + stderr)), 15000);
    child.stdout.on('data', (d) => {
      out += d;
      const nl = out.indexOf('\n');
      if (nl < 0) return;
      clearTimeout(timer);
      const r = JSON.parse(out.slice(0, nl)).result;
      resolve({ isError: !!r.isError, body: JSON.parse(r.content[0].text), stderr: () => stderr });
      child.stdin.end();
    });
    child.stdin.write(JSON.stringify(msg) + '\n');
  });
}

const unlockCall = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'request_unlock', arguments: { reason: 'teste' } } };

test('stdio com o app fechado: abre o app, espera o servidor e pede o login', { skip: process.platform === 'win32' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mysecrets-launch-'));
  t.after(() => {
    try { process.kill(parseInt(fs.readFileSync(path.join(dir, 'app.pid'), 'utf8'), 10)); } catch (_) { /* já saiu */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const r = await stdioCall(t, {
    MYSECRETS_DATA_DIR: dir, MYSECRETS_APP_PATH: fakeApp(dir), ELECTRON_RUN_AS_NODE: '1',
    MYSECRETS_MCP_PORT: '', MYSECRETS_MCP_TOKEN: '', MYSECRETS_NO_AUTOLAUNCH: ''
  }, unlockCall);
  assert.strictEqual(r.isError, false, JSON.stringify(r.body));
  assert.deepStrictEqual(r.body, { unlocked: true, via: 'phone', tool: 'request_unlock' });
  assert.match(r.stderr(), /abrindo/);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'app.env'), 'utf8')), { runAsNode: null }, 'abriu como app, não como Node');
});

test('stdio com a abertura desligada: erro dizendo para abrir o app', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mysecrets-launch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = await stdioCall(t, {
    MYSECRETS_DATA_DIR: dir, MYSECRETS_APP_PATH: fakeApp(dir), MYSECRETS_NO_AUTOLAUNCH: '1',
    MYSECRETS_MCP_PORT: '', MYSECRETS_MCP_TOKEN: ''
  }, unlockCall);
  assert.strictEqual(r.isError, true);
  assert.match(r.body.error, /não está aberto/);
  assert.ok(!fs.existsSync(path.join(dir, 'app.pid')), 'não abriu o app');
});

// ===== Pacote instalado =====

test('asarUnpack leva tudo de src/lib que o mcp-server usa (stdio por app.asar.unpacked)', () => {
  const raiz = path.join(__dirname, '..');
  const unpack = require(path.join(raiz, 'package.json')).build.asarUnpack;
  const dir = path.join(raiz, 'mcp-server');
  const usados = new Set();
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/require\('\.\.\/(src\/lib\/[\w-]+)'\)/g)) usados.add(m[1] + '.js');
  }
  assert.ok(usados.size > 0);
  for (const u of usados) assert.ok(unpack.includes(u), `${u} falta em build.asarUnpack`);
});
