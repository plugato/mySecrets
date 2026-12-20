/**
 * Abre o app MySecrets quando o transporte stdio (index.js) precisa dele e ele
 * está fechado: com um celular pareado, o servidor local sobe já na tela de
 * login e o pedido (login, gravação, leitura) vai ao celular.
 *
 * Qual binário: MYSECRETS_APP_PATH, ou o próprio binário do app quando o stdio
 * roda por ele (ELECTRON_RUN_AS_NODE), ou o lugar padrão da instalação.
 * MYSECRETS_NO_AUTOLAUNCH=1 desliga.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

function installedPaths(platform, env) {
  if (platform === 'win32') {
    return [
      env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Programs', 'MySecrets', 'MySecrets.exe'),
      env.ProgramFiles && path.win32.join(env.ProgramFiles, 'MySecrets', 'MySecrets.exe')
    ].filter(Boolean);
  }
  if (platform === 'darwin') {
    return [
      '/Applications/MySecrets.app/Contents/MacOS/MySecrets',
      path.join(os.homedir(), 'Applications', 'MySecrets.app', 'Contents', 'MacOS', 'MySecrets')
    ];
  }
  return ['/opt/MySecrets/mysecrets', '/usr/bin/mysecrets', '/usr/local/bin/mysecrets'];
}

/** Caminho do executável do app, ou null se não achar. */
function appExecutable({
  env = process.env,
  platform = process.platform,
  execPath = process.execPath,
  versions = process.versions,
  exists = fs.existsSync
} = {}) {
  if (env.MYSECRETS_APP_PATH) return env.MYSECRETS_APP_PATH;
  // Rodando pelo binário do app como Node: ele mesmo é o app
  if (versions && versions.electron && /^mysecrets(\.exe)?$/i.test(path.basename(execPath))) return execPath;
  return installedPaths(platform, env).find((p) => {
    try { return exists(p); } catch (_) { return false; }
  }) || null;
}

const autoLaunchEnabled = (env = process.env) => env.MYSECRETS_NO_AUTOLAUNCH !== '1';

/** Abre o app desligado deste processo (continua aberto quando o agente sai). */
function launchApp(opts = {}) {
  const exe = appExecutable(opts);
  if (!exe) return null;
  const env = { ...(opts.env || process.env) };
  // Sem isto o binário rodaria como Node, não como o app
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.MYSECRETS_MCP_PORT;
  delete env.MYSECRETS_MCP_TOKEN;
  const child = (opts.spawn || spawn)(exe, [], { detached: true, stdio: 'ignore', env, cwd: os.homedir() });
  if (child && child.on) child.on('error', () => { /* quem chamou percebe pelo servidor que não sobe */ });
  if (child && child.unref) child.unref();
  return exe;
}

module.exports = { appExecutable, launchApp, autoLaunchEnabled, installedPaths };
