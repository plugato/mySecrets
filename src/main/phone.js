/**
 * MySecrets - Celular Android: desbloquear o PC aprovando no celular (mesma
 * rede Wi-Fi).
 *
 * Protocolo e criptografia em src/lib/phone-link.js. Aqui fica só o que o PC
 * guarda (phone-link.json): por celular, o segredo do pareamento (protegido
 * pelo safeStorage), a senha mestra cifrada com a chave que só o celular tem e,
 * se o celular mandou, o token de push que acorda o app quando está fechado.
 *
 * register({ getWindow, userDataPath, protectToken, unprotectToken })
 */

const os = require('os');
const fs = require('fs');
const path = require('path');
const { ipcMain } = require('electron');
const QRCode = require('qrcode');
const phoneLink = require('../lib/phone-link');
const phoneRelay = require('../lib/phone-relay');
const agentAccessLib = require('../lib/agent-access');
const { t } = require('./i18n');

let deps = null;

function register(d) {
  deps = d;
}

const phoneLinkPath = () => path.join(deps.userDataPath, 'phone-link.json');
const phone = { pending: null, abort: null };
// Login pelo celular pela internet: quanto tempo o pedido espera a aprovação
const PHONE_LOGIN_WINDOW = 4 * 60 * 1000;

// ===== Registro das etapas (diagnóstico) =====
//
// <userData>/phone.log: cada etapa dos pedidos ao celular (busca na rede,
// envio ao relay, push, resposta, prazo), com hora. Nada de senha ou chave;
// só nomes de celular, códigos de conferência e status HTTP. Passando de
// 512 KB, recomeça (a versão anterior fica em phone.log.1).
const PHONE_LOG_MAX = 512 * 1024;

function phoneLog(msg) {
  const linha = `${new Date().toISOString()} ${msg}`;
  console.log('[celular]', msg);
  if (!deps || !deps.userDataPath) return;
  try {
    const arq = path.join(deps.userDataPath, 'phone.log');
    try {
      if (fs.statSync(arq).size > PHONE_LOG_MAX) fs.renameSync(arq, arq + '.1');
    } catch (_) { /* ainda não existe */ }
    fs.appendFileSync(arq, linha + '\n', { mode: 0o600 });
  } catch (_) { /* registro é melhor esforço */ }
}
// Testes/desenvolvimento: IPs fixos em vez de varrer a rede (ex.: emulador via adb forward)
const phoneTestHosts = process.env.MYSECRETS_PHONE_HOSTS ? process.env.MYSECRETS_PHONE_HOSTS.split(',').map(h => h.trim()).filter(Boolean) : undefined;

function readPhoneLinks() {
  try {
    const d = JSON.parse(fs.readFileSync(phoneLinkPath(), 'utf8'));
    return Array.isArray(d.phones) ? d.phones : [];
  } catch (_) {
    return [];
  }
}

function writePhoneLinks(phones) {
  fs.writeFileSync(phoneLinkPath(), JSON.stringify({ phones }, null, 2));
  try { fs.chmodSync(phoneLinkPath(), 0o600); } catch (_) { /* Windows */ }
}

function removePhoneLinks() {
  try { if (fs.existsSync(phoneLinkPath())) fs.unlinkSync(phoneLinkPath()); } catch (_) {}
}

function pairingFromStored(p) {
  const secret = deps.unprotectToken(p.secret);
  if (!secret) throw new Error(t('Não foi possível ler o pareamento deste celular. Pareie de novo.'));
  return { pairId: p.pairId, name: p.desktopName || os.hostname(), secret: Buffer.from(secret, 'base64'), unlock: p.unlock };
}

/** Esquece o token de push de um celular (app reinstalado: o Worker respondeu 410). */
function forgetPushToken(pairId) {
  writePhoneLinks(readPhoneLinks().map(x => {
    if (x.pairId !== pairId) return x;
    const resto = { ...x };
    delete resto.pushToken;
    return resto;
  }));
}

/** Celulares pareados para o relay (aprovar de qualquer lugar). */
function relayPhones() {
  return readPhoneLinks().map((p) => {
    try {
      return { pairing: pairingFromStored(p), pushToken: p.pushToken || undefined, phoneName: p.phoneName, onPushGone: () => forgetPushToken(p.pairId) };
    } catch (_) {
      return null; // pareamento ilegível (safeStorage mudou): fica de fora
    }
  }).filter(Boolean);
}

/**
 * Pede aprovação a todos os celulares pela internet (src/lib/phone-relay.js).
 * opts: { kind, summary, client, deadline, windowMinutes, allowWindow, pending, signal, onPosted }
 */
function requestRemoteApproval(opts) {
  const phones = relayPhones();
  if (!phones.length) return Promise.reject(Object.assign(new Error(t('Nenhum celular pareado')), { code: 'offline' }));
  const inicio = Date.now();
  phoneLog(`pedido pela internet: ${opts.kind} de ${opts.client || '?'} para ${phones.map((p) => p.phoneName || 'celular').join(', ')} (prazo ${Math.round((opts.deadline - inicio) / 1000)} s)`);
  return phoneRelay.requestApproval(phones, { log: phoneLog, ...opts }).then((r) => {
    phoneLog(`pedido pela internet: ${r.decision} em ${Math.round((Date.now() - inicio) / 1000)} s (${r.phoneName || 'celular'})`);
    markUsed(r.pairId);
    return r;
  }, (e) => {
    phoneLog(`pedido pela internet: ${e.code || 'erro'} em ${Math.round((Date.now() - inicio) / 1000)} s — ${e.message}`);
    throw e;
  });
}

function markUsed(pairId) {
  writePhoneLinks(readPhoneLinks().map(x => (x.pairId === pairId ? { ...x, lastUsedAt: new Date().toISOString() } : x)));
}

function phoneSummary() {
  return readPhoneLinks().map(p => ({ pairId: p.pairId, phoneName: p.phoneName, pairedAt: p.pairedAt, lastUsedAt: p.lastUsedAt || null }));
}

function sendPhoneStatus(status) {
  const win = deps.getWindow();
  if (win && !win.isDestroyed()) win.webContents.send('phone-unlock-status', status);
}

ipcMain.handle('phone-status', async () => ({ phones: phoneSummary() }));

// Começa um pareamento: devolve o QR (imagem) e espera o celular confirmar
ipcMain.handle('phone-pair-start', async (event, masterPassword) => {
  try {
    if (!masterPassword) throw new Error(t('Cofre bloqueado'));
    if (phone.abort) phone.abort.abort();
    const { pairing, qr } = phoneLink.createPairing(masterPassword, os.hostname());
    phone.pending = pairing;
    const image = await QRCode.toDataURL(qr, { errorCorrectionLevel: 'M', margin: 2, width: 320 });
    return { success: true, image, desktopName: pairing.name };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Procura o celular que leu o QR (repete por até 2 minutos)
ipcMain.handle('phone-pair-wait', async () => {
  const pairing = phone.pending;
  if (!pairing) return { success: false, error: t('Nenhum pareamento em andamento') };
  const controller = new AbortController();
  phone.abort = controller;
  const limite = Date.now() + 5 * 60 * 1000;
  let ultimaResposta = null;
  const status = (texto) => {
    const win = deps.getWindow();
  if (win && !win.isDestroyed()) win.webContents.send('phone-pair-status', texto);
  };
  try {
    while (Date.now() < limite) {
      status(ultimaResposta
        ? t("Procurando o celular na rede… Última resposta do celular: {0}", { 0: ultimaResposta })
        : t('Procurando o celular na rede… Leia o QR no celular e confirme com a digital.'));
      try {
        const r = await phoneLink.confirmPairing(pairing, { signal: controller.signal, connectTimeout: 600, hosts: phoneTestHosts });
        const phones = readPhoneLinks().filter(p => p.pairId !== pairing.pairId);
        phones.push({
          pairId: pairing.pairId,
          desktopName: pairing.name,
          phoneName: r.phoneName,
          lastIp: r.host,
          pairedAt: new Date().toISOString(),
          secret: deps.protectToken(pairing.secret.toString('base64')),
          unlock: pairing.unlock,
          ...(r.pushToken ? { pushToken: r.pushToken } : {})
        });
        writePhoneLinks(phones);
        phone.pending = null;
        return { success: true, phoneName: r.phoneName };
      } catch (e) {
        if (e.code === 'cancelled') return { success: false, cancelled: true };
        if (/respondeu:/.test(e.message)) ultimaResposta = e.message.replace(/^.*respondeu:\s*/, '');
        console.log('[celular] pareamento ainda não confirmado:', e.message);
        await new Promise(r => setTimeout(r, 1500));
      }
    }
    return {
      success: false,
      error: ultimaResposta
        ? t("O celular respondeu, mas não confirmou este pareamento: {0}", { 0: ultimaResposta })
        : t('O celular não respondeu. Confira se ele está na mesma rede Wi-Fi e com o MySecrets aberto na tela de pareamento.')
    };
  } finally {
    if (phone.abort === controller) phone.abort = null;
  }
});

ipcMain.handle('phone-cancel', async () => {
  if (phone.abort) phone.abort.abort();
  phone.pending = null;
  return { success: true };
});

ipcMain.handle('phone-unpair', async (event, pairId) => {
  writePhoneLinks(readPhoneLinks().filter(p => p.pairId !== pairId));
  return { success: true, phones: phoneSummary() };
});

// Login: pede a aprovação ao celular e devolve a senha mestra ao renderer
// (o mesmo caminho do login por Windows Hello)
ipcMain.handle('phone-unlock', async () => {
  const phones = readPhoneLinks();
  if (!phones.length) return { success: false, error: t('Nenhum celular pareado') };
  if (phone.abort) phone.abort.abort();
  const controller = new AbortController();
  phone.abort = controller;

  // Mais recente primeiro; se houver mais de um celular, o primeiro que responder vence
  const ordenados = phones.slice().sort((a, b) => String(b.lastUsedAt || b.pairedAt).localeCompare(String(a.lastUsedAt || a.pairedAt)));
  const remote = agentAccessLib.readSettings(deps.userDataPath).remote;
  let ultimoErro = null;
  const inicio = Date.now();
  const seg = () => Math.round((Date.now() - inicio) / 1000);
  phoneLog(`login pelo celular: início (${ordenados.length} celular(es), aprovar de qualquer lugar ${remote ? 'ligado' : 'desligado'})`);
  try {
    for (const p of ordenados) {
      phoneLog(`login pelo celular: procurando ${p.phoneName || 'celular'} na rede local (último IP ${p.lastIp || '?'}${!remote && p.pushToken ? ', com push' : ''})`);
      try {
        const pairing = pairingFromStored(p);
        const r = await phoneLink.requestUnlock(pairing, {
          lastIp: p.lastIp,
          hosts: phoneTestHosts,
          // Com o token, o PC acorda o app por push (app fechado) e espera ele subir
          // Relay ligado: aqui só a busca rápida na rede (app aberto); se não
          // achar, o pedido vai pela internet logo abaixo
          pushToken: remote ? undefined : (p.pushToken || undefined),
          onPushGone: () => forgetPushToken(p.pairId),
          signal: controller.signal,
          onStatus: (s) => {
            phoneLog(`login pelo celular: rede local, etapa ${s.stage}${s.host ? ' em ' + s.host : ''}${s.code ? ', código ' + s.code : ''} (${seg()} s)`);
            sendPhoneStatus({ ...s, phoneName: s.phoneName || p.phoneName });
          }
        });
        phoneLog(`login pelo celular: aprovado na rede local por ${p.phoneName || 'celular'} em ${seg()} s`);
        writePhoneLinks(readPhoneLinks().map(x => {
          if (x.pairId !== p.pairId) return x;
          const novo = { ...x, lastIp: r.host, lastUsedAt: new Date().toISOString() };
          // '' = o celular desligou o aviso com o app fechado
          if (r.pushToken === '') delete novo.pushToken;
          else if (r.pushToken) novo.pushToken = r.pushToken;
          return novo;
        }));
        return { success: true, password: r.password };
      } catch (e) {
        phoneLog(`login pelo celular: rede local, ${p.phoneName || 'celular'}: ${e.code || 'erro'} — ${e.message} (${seg()} s)`);
        if (e.code === 'cancelled' || e.code === 'denied') return { success: false, cancelled: e.code === 'cancelled', declined: e.code === 'denied' || undefined, error: e.message };
        ultimoErro = e;
      }
    }
    // Fora da rede local: pede pela internet (o celular recebe a notificação)
    if (remote && !controller.signal.aborted) {
      try {
        const r = await requestRemoteApproval({
          kind: 'unlock',
          summary: {},
          client: 'login',
          deadline: Date.now() + PHONE_LOGIN_WINDOW,
          signal: controller.signal,
          onPosted: (info) => {
            const codes = info.codes || [{ phoneName: '', code: info.code }];
            phoneLog(`login pelo celular: pedido no relay, ${codes.map((c) => `${c.phoneName || 'celular'} código ${c.code}`).join(', ')} (${seg()} s)`);
            sendPhoneStatus({ stage: 'remote', code: info.code, codes, phoneName: info.phones.filter(Boolean).join(', ') });
          }
        });
        if (r.decision !== 'approve') return { success: false, declined: true, error: t('Pedido negado no celular') };
        return { success: true, password: r.password };
      } catch (e) {
        if (e.code === 'cancelled') return { success: false, cancelled: true, error: e.message };
        ultimoErro = e;
      }
    }
    phoneLog(`login pelo celular: sem sucesso em ${seg()} s — ${ultimoErro ? ultimoErro.message : 'celular não encontrado'}`);
    return { success: false, error: ultimoErro ? ultimoErro.message : t('Celular não encontrado') };
  } finally {
    if (phone.abort === controller) phone.abort = null;
  }
});

module.exports = { register, removePhoneLinks, relayPhones, requestRemoteApproval, hasPhones: () => readPhoneLinks().length > 0 };
