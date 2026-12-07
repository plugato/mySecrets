// MySecrets Chrome Extension - Cartões de crédito
//
// Roda em todos os frames: o número, a validade e o CVV costumam ficar em
// iframes do processador de pagamento (às vezes um iframe por campo).
//  - Cada frame com campos de cartão avisa o background (card_frame).
//  - O botão aparece no campo do número; a lista de cartões abre sempre na
//    página principal (um iframe de campo é pequeno demais para ela).
//  - Ao escolher, o background manda os dados só aos frames com campos de
//    cartão desta aba, e cada um preenche o que tiver.
// O PIN do cartão nunca vem para o navegador.

(() => {
  if (window.__mysecretsCards) return;
  window.__mysecretsCards = true;

  function msg(chave, pt, subs) {
    const lista = subs === undefined ? [] : [].concat(subs).map(String);
    let s;
    try { s = (globalThis.chrome && chrome.i18n && chrome.i18n.getMessage(chave, lista)) || ''; } catch (_) { s = ''; }
    return s || pt.replace(/\$(\d)/g, (m, n) => (lista[n - 1] !== undefined ? lista[n - 1] : m));
  }

  function send(message, callback) {
    if (!chrome.runtime?.id) return;
    try { chrome.runtime.sendMessage(message, callback); } catch (_) { /* extensão recarregada */ }
  }

  // ===== Detecção dos campos =====

  const AC = {
    number: ['cc-number'],
    holder: ['cc-name'],
    exp: ['cc-exp'],
    expMonth: ['cc-exp-month'],
    expYear: ['cc-exp-year'],
    cvv: ['cc-csc']
  };
  const TEXTO = {
    number: /card.?num|cc.?num|cardnumber|n[uú]mero.{0,12}cart|num.?cart|credit.?card|pan\b/i,
    holder: /card.?holder|holder.?name|name.?on.?card|nome.{0,15}(titular|cart|impresso)|titular|cc.?name|card.?name/i,
    exp: /expir|validade|venc|exp.?date|mm.?\/?.?(aa|yy)|\bexp\b/i,
    expMonth: /(exp|valid|venc).{0,10}(month|m[eê]s|\bmm\b)|card.?month|cc.?month|^m[eê]s$|^month$/i,
    expYear: /(exp|valid|venc).{0,10}(year|ano|\byy\b|\baa\b)|card.?year|cc.?year|^ano$|^year$/i,
    cvv: /cvv|cvc|csc|cvn|security.?code|c[oó]d.{0,10}seguran|card.?code|card.?verif|\bcid\b/i
  };
  // Nunca é campo de cartão (login, cupom, CEP, endereço...)
  const NAO = /user|login|email|e-mail|senha|password|coupon|cupom|promo|cep|zip|postal|address|endere|search|busca|cpf|cnpj|phone|telefone/i;

  function visible(el) {
    if (!el || !el.isConnected) return false;
    const st = getComputedStyle(el);
    return st.display !== 'none' && st.visibility !== 'hidden' && el.offsetWidth > 0 && el.offsetHeight > 0;
  }

  function descricao(el) {
    const label = el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
    return [el.name, el.id, el.getAttribute('placeholder'), el.getAttribute('aria-label'),
      el.getAttribute('data-testid'), el.getAttribute('data-elements-stable-field-name'),
      label && label.textContent].filter(Boolean).join(' ');
  }

  function kindOf(el) {
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase().trim().split(/\s+/).pop();
    for (const [k, lista] of Object.entries(AC)) if (lista.includes(ac)) return k;
    if (el.type === 'password' && !/cvv|cvc|csc|seguran|security/i.test(descricao(el))) return null;
    const d = descricao(el);
    if (!d || NAO.test(d)) return null;
    // "MM/AA" junto é a validade inteira, mesmo com "mês" ou "mm" no nome
    if (/\bmm\s*[/-]?\s*(aa|yy|aaaa|yyyy)\b/i.test(d)) return 'exp';
    // Ordem importa: mês/ano antes da validade combinada; número antes do titular
    for (const k of ['cvv', 'expMonth', 'expYear', 'exp', 'number', 'holder']) {
      if (TEXTO[k].test(d)) return k;
    }
    return null;
  }

  function findCardFields() {
    const campos = {};
    const els = document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button]), select');
    for (const el of els) {
      if (el.disabled || el.readOnly || !visible(el)) continue;
      const k = kindOf(el);
      if (k && !campos[k]) campos[k] = el;
    }
    // Só "validade" ou só "titular" não basta para dizer que é um formulário de cartão
    const forte = campos.number || campos.cvv || (campos.exp && (campos.holder || campos.expMonth));
    return forte ? campos : null;
  }

  // ===== Preenchimento =====

  function setValue(el, value) {
    if (!el || value == null || value === '') return false;
    if (el.tagName === 'SELECT') return selectOption(el, [].concat(value));
    el.focus();
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, String(value));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.blur();
    return true;
  }

  function selectOption(sel, candidatos) {
    const alvos = candidatos.map((c) => String(c).toLowerCase());
    const op = Array.from(sel.options).find((o) =>
      alvos.includes(o.value.trim().toLowerCase()) || alvos.includes(o.textContent.trim().toLowerCase()));
    if (!op) return false;
    sel.value = op.value;
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  const MESES_PT = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const MESES_EN = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

  function mesCandidatos(mm) {
    const n = parseInt(mm, 10);
    if (!n) return [];
    return [mm, String(n), MESES_PT[n - 1], MESES_EN[n - 1], MESES_PT[n - 1].slice(0, 3), MESES_EN[n - 1].slice(0, 3),
      `${mm} - ${MESES_PT[n - 1]}`, `${mm} - ${MESES_EN[n - 1]}`];
  }

  /** Validade combinada no formato que o campo espera (MM/AA, MM/AAAA, MMAA). */
  function expCombinada(el, mm, yyyy) {
    const dica = `${el.getAttribute('placeholder') || ''} ${el.getAttribute('aria-label') || ''}`.toLowerCase();
    const max = el.maxLength > 0 ? el.maxLength : 0;
    const anoLongo = /aaaa|yyyy/.test(dica) || max === 7 || max === 6;
    const ano = anoLongo ? yyyy : yyyy.slice(-2);
    const semBarra = max === 4 || max === 6 || /mmaa|mmyy/.test(dica);
    return semBarra ? `${mm}${ano}` : `${mm}/${ano}`;
  }

  function fillCard(card) {
    const campos = findCardFields();
    if (!campos) return 0;
    let n = 0;
    if (setValue(campos.number, card.number)) n++;
    if (setValue(campos.holder, card.holder)) n++;
    if (card.expMonth && card.expYear) {
      if (campos.exp && setValue(campos.exp, campos.exp.tagName === 'SELECT' ? `${card.expMonth}/${card.expYear.slice(-2)}` : expCombinada(campos.exp, card.expMonth, card.expYear))) n++;
      if (campos.expMonth && setValue(campos.expMonth, mesCandidatos(card.expMonth))) n++;
      if (campos.expYear) {
        const ano = campos.expYear.tagName === 'SELECT' ? [card.expYear, card.expYear.slice(-2)]
          : ((campos.expYear.maxLength === 2) ? card.expYear.slice(-2) : card.expYear);
        if (setValue(campos.expYear, ano)) n++;
      }
    }
    if (setValue(campos.cvv, card.cvv)) n++;
    return n;
  }

  // ===== Botão no campo do número =====

  let botao = null;

  function removeButton() {
    if (botao) botao.remove();
    botao = null;
  }

  function showButton(campo) {
    removeButton();
    const host = document.createElement('div');
    host.style.cssText = 'position:absolute;z-index:2147483646;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `
      <style>
        button { display: flex; align-items: center; gap: 5px; border: 0; border-radius: 4px; cursor: pointer;
          background: #2196F3; color: #fff; font: 500 12px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          padding: 0 8px; box-shadow: 0 2px 8px rgba(0,0,0,.2); white-space: nowrap; }
        button:hover { background: #1976D2; }
        svg { width: 14px; height: 14px; fill: currentColor; }
      </style>
      <button type="button"><svg viewBox="0 0 24 24"><path d="M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm0 14H4v-6h16v6zm0-10H4V6h16v2z"/></svg><span></span></button>`;
    const b = root.querySelector('button');
    root.querySelector('span').textContent = msg('cardButton', 'Cartões');
    b.addEventListener('mousedown', (e) => e.preventDefault()); // não tira o foco do campo
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      send({ type: 'card_pick' }, (r) => {
        if (r && !r.success && r.error) toast(r.error, true);
      });
    });
    document.documentElement.appendChild(host);
    const rect = campo.getBoundingClientRect();
    const altura = Math.max(18, Math.min(26, rect.height - 6));
    b.style.height = `${altura}px`;
    host.style.top = `${rect.top + window.scrollY + (rect.height - altura) / 2}px`;
    host.style.left = `${rect.right + window.scrollX - b.offsetWidth - 4}px`;
    botao = host;
  }

  // ===== Lista de cartões (só no frame principal) =====

  const BANDEIRAS = { visa: 'Visa', mastercard: 'Mastercard', amex: 'Amex', elo: 'Elo', hipercard: 'Hipercard', diners: 'Diners', discover: 'Discover', jcb: 'JCB' };

  function showPicker(cards) {
    document.getElementById('mysecrets-card-picker')?.remove();
    const host = document.createElement('div');
    host.id = 'mysecrets-card-picker';
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `
      <style>
        .fundo { position: fixed; inset: 0; background: rgba(0,0,0,.45); display: flex; align-items: center; justify-content: center; }
        .caixa { width: min(380px, 92vw); max-height: 70vh; overflow: auto; border-radius: 12px; background: #fff; color: #1d1d1f;
          box-shadow: 0 8px 28px rgba(0,0,0,.3); font: 14px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
        @media (prefers-color-scheme: dark) { .caixa { background: #1f2024; color: #ececec; } .sub { color: #a0a4ab !important; } .item:hover { background: #2a2c31 !important; } }
        h2 { font-size: 15px; margin: 0; padding: 14px 16px; border-bottom: 1px solid rgba(127,127,127,.2); }
        .item { display: block; width: 100%; text-align: left; border: 0; background: none; color: inherit; font: inherit;
          padding: 10px 16px; cursor: pointer; border-bottom: 1px solid rgba(127,127,127,.12); }
        .item:hover { background: #f3f4f6; }
        .item[disabled] { opacity: .5; cursor: default; }
        .titulo { font-weight: 600; }
        .sub { color: #5f6368; font-size: 12px; margin-top: 2px; }
        .vazio { padding: 16px; }
        .rodape { padding: 10px 16px; text-align: right; }
        .rodape button { border: 0; border-radius: 8px; padding: 6px 12px; cursor: pointer; background: rgba(127,127,127,.15); color: inherit; font: inherit; }
      </style>
      <div class="fundo"><div class="caixa" role="dialog" aria-modal="true"><h2></h2><div class="lista"></div><div class="rodape"><button type="button" class="fechar"></button></div></div></div>`;
    root.querySelector('h2').textContent = msg('cardChoose', 'Preencher com qual cartão?');
    root.querySelector('.fechar').textContent = msg('cardCancel', 'Cancelar');
    const lista = root.querySelector('.lista');
    const fechar = () => host.remove();
    if (!cards.length) {
      const v = document.createElement('div');
      v.className = 'vazio';
      v.textContent = msg('cardNone', 'Nenhum cartão no cofre. Adicione um no app MySecrets.');
      lista.appendChild(v);
    }
    for (const c of cards) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'item';
      const t = document.createElement('div');
      t.className = 'titulo';
      t.textContent = c.title || BANDEIRAS[c.brand] || msg('cardDefaultTitle', 'Cartão');
      const s = document.createElement('div');
      s.className = 'sub';
      const validade = c.expMonth && c.expYear ? `${c.expMonth}/${String(c.expYear).slice(-2)}` : '';
      s.textContent = [BANDEIRAS[c.brand], c.last4 ? `•••• ${c.last4}` : '', validade,
        c.expired ? msg('cardExpired', 'vencido') : ''].filter(Boolean).join(' · ');
      item.append(t, s);
      item.addEventListener('click', () => {
        fechar();
        send({ type: 'card_fill', id: c.id }, (r) => {
          if (r && r.success && r.filled) toast(msg('cardFilled', 'Cartão preenchido: $1', t.textContent));
          else toast((r && r.error) || msg('cardNotFilled', 'Não achei os campos do cartão nesta página'), true);
        });
      });
      lista.appendChild(item);
    }
    root.querySelector('.fechar').addEventListener('click', fechar);
    root.querySelector('.fundo').addEventListener('click', (e) => { if (e.target === e.currentTarget) fechar(); });
    root.addEventListener('keydown', (e) => { if (e.key === 'Escape') fechar(); });
    document.documentElement.appendChild(host);
    (root.querySelector('.item') || root.querySelector('.fechar')).focus();
  }

  function toast(texto, erro) {
    if (window !== window.top) return;
    document.getElementById('mysecrets-card-toast')?.remove();
    const t = document.createElement('div');
    t.id = 'mysecrets-card-toast';
    t.textContent = texto;
    t.style.cssText = `position:fixed;top:20px;right:20px;z-index:2147483647;padding:12px 20px;border-radius:6px;color:#fff;
      background:${erro ? '#F44336' : '#4CAF50'};box-shadow:0 2px 8px rgba(0,0,0,.2);font:500 14px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;`;
    document.documentElement.appendChild(t);
    setTimeout(() => t.remove(), 3000);
  }

  // ===== Mensagens do background =====

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return false;
    if (message.type === 'fill_card') {
      // O frame navegou para outra origem depois de se registrar: não preenche
      if (message.origin && message.origin !== location.origin) { sendResponse({ filled: 0 }); return false; }
      sendResponse({ filled: fillCard(message.card || {}) });
      return false;
    }
    if (message.type === 'show_card_picker' && window === window.top) {
      showPicker(Array.isArray(message.cards) ? message.cards : []);
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  // ===== Inicialização =====

  let registrado = false;

  function check() {
    const campos = findCardFields();
    if (!campos) { removeButton(); return; }
    if (!registrado) {
      registrado = true;
      send({ type: 'card_frame' });
    }
    const alvo = campos.number;
    if (alvo && document.activeElement === alvo && !botao) showButton(alvo);
  }

  document.addEventListener('focusin', (e) => {
    const el = e.target;
    if (!el || (el.tagName !== 'INPUT' && el.tagName !== 'SELECT')) return;
    const campos = findCardFields();
    if (campos && campos.number === el) {
      if (!registrado) { registrado = true; send({ type: 'card_frame' }); }
      showButton(el);
    }
  }, true);
  document.addEventListener('focusout', () => setTimeout(() => {
    const campos = findCardFields();
    if (!campos || document.activeElement !== campos.number) removeButton();
  }, 200), true);

  let espera = null;
  new MutationObserver(() => {
    clearTimeout(espera);
    espera = setTimeout(check, 700);
  }).observe(document.documentElement, { childList: true, subtree: true });

  if (document.readyState === 'complete') check();
  else window.addEventListener('load', check);
})();
