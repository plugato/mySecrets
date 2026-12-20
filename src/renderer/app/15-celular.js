// MySecrets (renderer) - Celular Android: aprovar o login pelo celular.
// Scripts clássicos carregados em ordem pelo index.html; compartilham o escopo global.

// ===== Celular Android: aprovar o login pelo celular (mesma rede Wi-Fi) =====

let phoneShown = false;
let phoneWaiting = false;
// Login pelo celular em andamento (botão ou pedido de agente): um só por vez
let phoneLoginPromise = null;
// Pedido de agente (request_unlock) que começou o login em andamento
let phoneAgentJob = null;
let phoneAgentNote = '';

async function updatePhoneButton() {
    const btn = document.getElementById('phone-login-btn');
    if (!btn || !window.electronAPI.phoneStatus) return;
    try {
        const st = await window.electronAPI.phoneStatus();
        phoneShown = st.phones.length > 0;
    } catch (_) {
        phoneShown = false;
    }
    btn.style.display = phoneShown ? 'flex' : 'none';
    helloDivider.style.display = (phoneShown || helloShown) ? 'flex' : 'none';
}

function setPhoneLoginStatus(text) {
    const el = document.getElementById('phone-login-status');
    if (!el) return;
    // Pedido de agente: quem pediu e por quê, acima do andamento
    const full = text && phoneAgentNote ? phoneAgentNote + '\n' + text : (text || '');
    el.style.whiteSpace = 'pre-line';
    el.textContent = full;
    el.style.display = full ? 'block' : 'none';
}

/** Botão "Aprovar pelo celular": começa o pedido, ou cancela o que está esperando. */
function handlePhoneLogin() {
    if (phoneWaiting) {
        window.electronAPI.phoneCancel().catch(() => {});
        return;
    }
    startPhoneLogin();
}

function startPhoneLogin() {
    if (!phoneLoginPromise) {
        phoneLoginPromise = runPhoneLogin().finally(() => { phoneLoginPromise = null; });
    }
    return phoneLoginPromise;
}

/** Pede a aprovação ao celular e abre o cofre. Devolve { success, cancelled?, declined?, error? }. */
async function runPhoneLogin() {
    const btn = document.getElementById('phone-login-btn');
    const label = btn.querySelector('span:last-child');
    hideError(loginError);
    phoneWaiting = true;
    label.textContent = tr('Cancelar pedido ao celular');
    setPhoneLoginStatus(tr('Procurando o celular na rede…'));
    try {
        const r = await window.electronAPI.phoneUnlock();
        if (mainScreen.style.display === 'block') return { success: true };
        if (!r.success) {
            if (!r.cancelled) showError(loginError, r.error);
            return { success: false, cancelled: !!r.cancelled, declined: !!r.declined, error: r.error };
        }
        const result = await window.electronAPI.loadData(r.password);
        if (result.success) {
            currentMasterPassword = r.password;
            currentData = result.data || [];
            showMainScreen();
            return { success: true };
        }
        const msg = tr('A senha guardada para o celular não abre mais este cofre. Entre com a senha mestra e pareie o celular de novo.');
        showError(loginError, msg);
        return { success: false, error: msg };
    } catch (error) {
        const msg = tr('Erro ao pedir aprovação ao celular');
        showError(loginError, msg);
        return { success: false, error: msg };
    } finally {
        phoneWaiting = false;
        phoneAgentJob = null;
        phoneAgentNote = '';
        label.textContent = tr('Aprovar pelo celular');
        setPhoneLoginStatus('');
    }
}

// Agente pediu o login (request_unlock): o processo principal já mostrou a
// janela; aqui o pedido vai ao celular como no botão
if (window.electronAPI && window.electronAPI.onAgentUnlockRequest) {
    window.electronAPI.onAgentUnlockRequest(async (req) => {
        const reply = (r) => window.electronAPI.agentUnlockResult(req.jobId, r).catch(() => {});
        if (mainScreen.style.display === 'block') return reply({ success: true });
        if (!phoneShown) await updatePhoneButton();
        if (!phoneShown) return reply({ success: false, error: tr('Nenhum celular pareado') });
        if (!phoneLoginPromise) {
            phoneAgentJob = req.jobId;
            phoneAgentNote = req.reason
                ? tr("{0} pediu para abrir o cofre: {1}", { 0: req.client || 'agente', 1: req.reason })
                : tr("{0} pediu para abrir o cofre.", { 0: req.client || 'agente' });
        }
        reply(await startPhoneLogin());
    });
    window.electronAPI.onAgentUnlockCancel((jobId) => {
        // Só cancela o que o próprio agente começou (não o login que o usuário pediu)
        if (phoneWaiting && phoneAgentJob === jobId) window.electronAPI.phoneCancel().catch(() => {});
    });
}

if (window.electronAPI && window.electronAPI.onPhoneUnlockStatus) {
    window.electronAPI.onPhoneUnlockStatus((s) => {
        if (!phoneWaiting) return;
        if (s.stage === 'searching') setPhoneLoginStatus(tr('Procurando o celular na rede…'));
        if (s.stage === 'woke') setPhoneLoginStatus(tr('Notificação enviada ao celular. Procurando na rede…'));
        if (s.stage === 'remote' && Array.isArray(s.codes) && s.codes.length > 1) {
            // Mais de um celular: cada um mostra o seu código
            const lista = s.codes.map((c) => (c.phoneName || tr('celular')) + ': ' + c.code).join(' · ');
            setPhoneLoginStatus(tr("Pedido enviado aos celulares pela internet. Aprove na notificação com a digital. Códigos: {0}", { 0: lista }));
        } else if (s.stage === 'remote') {
            setPhoneLoginStatus(tr("Pedido enviado ao celular{0} pela internet. Aprove na notificação com a digital. Código: {1}", { 0: s.phoneName ? ' (' + s.phoneName + ')' : '', 1: s.code }));
        }
        if (s.stage === 'waiting') {
            setPhoneLoginStatus(tr("Aprove no celular{0} com a digital. Código: {1}", { 0: s.phoneName ? ' (' + s.phoneName + ')' : '', 1: s.code }));
        }
    });
}

function setupPhoneControls() {
    const statusEl = document.getElementById('phone-status-text');
    const list = document.getElementById('phone-list');
    const pairBtn = document.getElementById('phone-pair-btn');
    const cancelBtn = document.getElementById('phone-pair-cancel-btn');
    const box = document.getElementById('phone-pair-box');
    const qrImg = document.getElementById('phone-pair-qr');
    const loginBtn = document.getElementById('phone-login-btn');
    if (!statusEl || !window.electronAPI.phoneStatus) return;

    if (loginBtn) loginBtn.addEventListener('click', handlePhoneLogin);
    if (window.electronAPI.onPhonePairStatus) {
        window.electronAPI.onPhonePairStatus((text) => {
            const live = document.getElementById('phone-pair-live');
            if (live) live.textContent = text || '';
        });
    }

    function render(phones) {
        list.innerHTML = '';
        statusEl.textContent = phones.length
            ? tr("{0} celular(es) pareado(s).", { 0: phones.length })
            : tr('Nenhum celular pareado.');
        phones.forEach((p) => {
            const li = document.createElement('li');
            const quando = new Date(p.lastUsedAt || p.pairedAt).toLocaleString();
            // eslint-disable-next-line no-unsanitized/property -- nome e datas escapados
            li.innerHTML = `<span><strong>${escapeHtml(p.phoneName || 'Android')}</strong> <small>${p.lastUsedAt ? tr('usado em') : tr('pareado em')} ${escapeHtml(quando)}</small></span>`;
            const rm = document.createElement('button');
            rm.className = 'btn btn-secondary btn-small';
            rm.textContent = tr('Remover');
            rm.addEventListener('click', async () => {
                if (!confirm(tr("Remover o celular \"{0}\"? Ele não poderá mais aprovar o login neste PC.", { 0: p.phoneName }))) return;
                const r = await window.electronAPI.phoneUnpair(p.pairId);
                render(r.phones);
                updatePhoneButton();
            });
            li.appendChild(rm);
            list.appendChild(li);
        });
    }

    function endPairing() {
        box.style.display = 'none';
        qrImg.removeAttribute('src');
        cancelBtn.style.display = 'none';
        pairBtn.disabled = false;
    }

    async function refresh() {
        const st = await window.electronAPI.phoneStatus();
        render(st.phones);
    }

    pairBtn.addEventListener('click', async () => {
        if (!currentMasterPassword) return;
        pairBtn.disabled = true;
        const start = await window.electronAPI.phonePairStart(currentMasterPassword);
        if (!start.success) {
            alert(tr('Não foi possível iniciar o pareamento: ') + start.error);
            pairBtn.disabled = false;
            return;
        }
        qrImg.src = start.image;
        box.style.display = 'block';
        cancelBtn.style.display = '';
        const r = await window.electronAPI.phonePairWait();
        endPairing();
        if (r.success) {
            alert(tr("✅ Celular \"{0}\" pareado! Na tela de login, use \"Aprovar pelo celular\".", { 0: r.phoneName }));
        } else if (!r.cancelled) {
            alert(tr('Pareamento não concluído: ') + r.error);
        }
        refresh();
        updatePhoneButton();
    });

    cancelBtn.addEventListener('click', () => {
        window.electronAPI.phoneCancel();
        endPairing();
    });

    refresh().catch(() => {});
}
