// MySecrets Chrome Extension - Content Script
// Detecta e preenche campos de formulários

// Textos: tradução do navegador (_locales/*/messages.json) com o português
// do próprio código como reserva (fora do navegador, nos testes).
function msg(chave, pt, subs) {
  const lista = subs === undefined ? [] : [].concat(subs).map(String);
  let s;
  try { s = (globalThis.chrome && chrome.i18n && chrome.i18n.getMessage(chave, lista)) || ''; } catch (_) { s = ''; }
  return s || pt.replace(/\$(\d)/g, (m, n) => (lista[n - 1] !== undefined ? lista[n - 1] : m));
}

// Logs de diagnóstico desligados: o console do content script aparece no
// DevTools de qualquer site. Nunca registre valores (senha, código, entrada).
const DEBUG = false;
function debug(...args) { if (DEBUG) console.log('[MySecrets]', ...args); }

debug('content script carregado');

// Extensão recarregada/atualizada com a página aberta: este script fica órfão
// e qualquer chamada ao chrome.runtime lança "Extension context invalidated".
// Nesse caso ele se desliga em silêncio; recarregar a página traz o novo.
function sendToBackground(message, callback) {
  if (!chrome.runtime?.id) return shutdown();
  try {
    chrome.runtime.sendMessage(message, callback);
  } catch (_) {
    shutdown();
  }
}

function shutdown() {
  if (typeof observer !== 'undefined') observer.disconnect();
  document.getElementById('mysecrets-autofill-button')?.remove();
}

// ===== Detectores de Campos =====

/**
 * Encontra campos de usuário/email na página
 */
function findUsernameFields() {
  const selectors = [
    'input[type="email"]',
    'input[type="text"][name*="user" i]',
    'input[type="text"][name*="email" i]',
    'input[type="text"][id*="user" i]',
    'input[type="text"][id*="email" i]',
    'input[type="text"][placeholder*="email" i]',
    'input[type="text"][placeholder*="usuário" i]',
    'input[type="text"][autocomplete="username"]',
    'input[type="text"][autocomplete="email"]'
  ];
  
  const fields = [];
  selectors.forEach(selector => {
    document.querySelectorAll(selector).forEach(field => {
      if (!fields.includes(field) && isVisible(field) && !isMfaField(field)) {
        fields.push(field);
      }
    });
  });
  
  return fields;
}

/**
 * Encontra campos de senha na página
 */
function findPasswordFields() {
  // Campo de código 2FA do tipo "password" não é a senha do login
  const fields = Array.from(document.querySelectorAll('input[type="password"]'))
    .filter(field => isVisible(field) && !isOtpField(field) && !isCardField(field));
  return fields;
}

/**
 * Verifica se um elemento está visível
 */
function isVisible(element) {
  if (!element) return false;
  
  const style = window.getComputedStyle(element);
  return style.display !== 'none' && 
         style.visibility !== 'hidden' && 
         style.opacity !== '0' &&
         element.offsetWidth > 0 &&
         element.offsetHeight > 0;
}

/**
 * Encontra o formulário de login na página
 */
function findLoginForm() {
  const usernameFields = findUsernameFields();
  const passwordFields = findPasswordFields();

  // Login de duas etapas mostra um campo por página (usuário, depois senha,
  // depois o código 2FA), então aceita formulário parcial.
  if (usernameFields.length === 0 && passwordFields.length === 0) {
    return null;
  }
  
  // Encontra o formulário que contém ambos os campos
  for (const username of usernameFields) {
    for (const password of passwordFields) {
      const usernameForm = username.form || username.closest('form');
      const passwordForm = password.form || password.closest('form');
      
      if (usernameForm && usernameForm === passwordForm) {
        return {
          form: usernameForm,
          usernameField: username,
          passwordField: password
        };
      }
    }
  }
  
  // Se não encontrou formulário comum, usa os primeiros campos disponíveis
  return {
    form: null,
    usernameField: usernameFields[0] || null,
    passwordField: passwordFields[0] || null
  };
}

// ===== Preenchimento de Campos =====

/**
 * Preenche um campo de input
 */
function fillField(field, value) {
  if (!field || !value) return false;
  
  try {
    // Foca no campo
    field.focus();
    
    // Define o valor
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    ).set;
    nativeInputValueSetter.call(field, value);
    
    // Dispara eventos para notificar frameworks (React, Vue, etc.)
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    
    // Remove foco
    field.blur();
    
    return true;
  } catch (error) {
    console.error('[MySecrets] Erro ao preencher campo:', error && error.message);
    return false;
  }
}

/**
 * Preenche formulário com dados da entrada
 */
function fillLoginForm(entry) {
  // Na segunda etapa do 2FA a página costuma ter só o campo do código: não há
  // formulário de login para achar, mas ainda há o que preencher.
  const loginForm = findLoginForm() || { form: null, usernameField: null, passwordField: null };

  if (!loginForm.usernameField && !loginForm.passwordField && !entry.mfaCode) {
    console.warn('Nenhum formulário de login encontrado');
    showNotification('Nenhum formulário encontrado nesta página', 'warning');
    return false;
  }
  
  let filled = false;
  
  // Preenche usuário/email
  if (loginForm.usernameField && entry.username) {
    if (fillField(loginForm.usernameField, entry.username)) {
      debug('Campo de usuário preenchido');
      filled = true;
    }
  }
  
  // Preenche senha
  if (loginForm.passwordField && entry.password) {
    if (fillField(loginForm.passwordField, entry.password)) {
      debug('Campo de senha preenchido');
      filled = true;
    }
  }
  
  // Preenche campo MFA/2FA se existir código
  if (entry.mfaCode) {
    debug('entrada tem código MFA');
    const mfaField = findMfaField();
    if (mfaField) {
      debug('campo MFA encontrado');
      if (fillField(mfaField, entry.mfaCode)) {
        debug('✅ Campo 2FA preenchido com código MFA');
        highlightField(mfaField);
        filled = true;
      }
    } else {
      debug('❌ Código MFA disponível mas campo 2FA não encontrado na página');
      debug('📝 Verifique se o campo está visível e não está em iframe');
    }
  } else {
    debug('ℹ️ Entry não tem código MFA vinculado');
  }
  
  // Preenche custom fields
  if (entry.customFields && Array.isArray(entry.customFields)) {
    const customFieldsFilled = fillCustomFields(entry.customFields);
    if (customFieldsFilled > 0) {
      debug(`${customFieldsFilled} custom fields preenchidos`);
      filled = true;
    }
  }
  
  if (filled) {
    const onlyMfa = !loginForm.usernameField && !loginForm.passwordField;
    const aviso = onlyMfa
      ? msg('filledMfa', 'Código 2FA preenchido: $1', entry.title)
      : (entry.mfaCode ? msg('filledWithMfa', 'Preenchido com: $1 + 2FA', entry.title) : msg('filledWith', 'Preenchido com: $1', entry.title));
    showNotification(aviso, 'success');
    
    // Destaca os campos preenchidos
    highlightField(loginForm.usernameField);
    highlightField(loginForm.passwordField);
  }
  
  return filled;
}

/**
 * Detecta campo de MFA/2FA na página
 * Procura por campos com nomes comuns de autenticação de dois fatores
 */
const MFA_SELECTORS = [
  'input[autocomplete="one-time-code"]',
  'input[name*="2fa" i]', 'input[name*="2factor" i]', 'input[name*="mfa" i]',
  'input[name*="otp" i]', 'input[name*="totp" i]', 'input[name*="verification" i]',
  'input[name*="code" i]', 'input[name*="token" i]', 'input[name*="authenticator" i]',
  'input[id*="2fa" i]', 'input[id*="2factor" i]', 'input[id*="mfa" i]',
  'input[id*="otp" i]', 'input[id*="totp" i]', 'input[id*="verification" i]',
  'input[id*="code" i]', 'input[id*="authenticator" i]',
  'input[placeholder*="code" i]', 'input[placeholder*="código" i]',
  'input[placeholder*="verification" i]', 'input[placeholder*="authenticator" i]',
  'input[aria-label*="code" i]', 'input[aria-label*="verification" i]',
  'input[aria-label*="authenticator" i]'
];
const MFA_TYPES = ['text', 'password', 'number', 'tel'];

function isMfaField(field) {
  return MFA_SELECTORS.some((sel) => field.matches(sel));
}

const PASS_NAME = /pass|senha|pwd|contrase/i;
const CARD_FIELD = /cvv|cvc|csc|cvn|security.?code|c[oó]d.{0,10}seguran|card.?(code|num|verif)|cc.?(num|csc)/i;

/** CVV ou número de cartão em campo de senha: não é login (card-content.js cuida). */
function isCardField(field) {
  const ac = (field.getAttribute('autocomplete') || '').toLowerCase();
  if (/\bcc-/.test(ac)) return true;
  const texto = [field.name, field.id, field.getAttribute('placeholder'), field.getAttribute('aria-label')].filter(Boolean).join(' ');
  return CARD_FIELD.test(texto) && !PASS_NAME.test(`${field.name || ''} ${field.id || ''}`);
}
const OTP_CONTEXT = /c[oó]digo|\bcode\b|verifica|autentica|authenticat|2fa|two.?factor|dois fatores|duas etapas|2-step|one.?time|token|otp/i;

/**
 * Campo de código 2FA/OTP — inclusive os do tipo "password", que muitos sites
 * usam para o código. O que for digitado nele nunca é a senha do login.
 */
function isOtpField(field) {
  const ac = (field.getAttribute('autocomplete') || '').toLowerCase();
  if (ac.includes('one-time-code')) return true;
  if (ac.includes('current-password') || ac.includes('new-password')) return false;
  const nome = `${field.name || ''} ${field.id || ''}`;
  if (isMfaField(field) && !PASS_NAME.test(nome)) return true;

  // Sem atributo que diga: só dígitos (4–8), campo curto ou teclado numérico,
  // sem campo de usuário na tela e com texto de código/verificação por perto.
  if (!/^\d{4,8}$/.test(field.value || '')) return false;
  if (findUsernameFields().length > 0) return false;
  const ml = field.maxLength;
  const modo = (field.getAttribute('inputmode') || '').toLowerCase();
  if ((ml > 0 && ml <= 8) || ['numeric', 'decimal', 'tel'].includes(modo)) return true;
  const contexto = `${document.title} ${((field.form || document.body).innerText || '').slice(0, 3000)}`;
  return OTP_CONTEXT.test(contexto);
}

function findMfaField() {
  for (const selector of MFA_SELECTORS) {
    for (const field of document.querySelectorAll(selector)) {
      if (isVisible(field) && MFA_TYPES.includes(field.type)) return field;
    }
  }
  return null;
}

/**
 * Preenche custom fields no formulário
 * Tenta fazer match de campos baseado em name, id, placeholder, label
 */
function fillCustomFields(customFields) {
  let filledCount = 0;
  
  customFields.forEach(field => {
    const fieldName = field.name.toLowerCase();
    const fieldValue = field.value;
    
    if (!fieldValue) return;
    
    // Tentar encontrar campo por vários critérios
    const selectors = [
      `input[name*="${fieldName}" i]`,
      `input[id*="${fieldName}" i]`,
      `input[placeholder*="${fieldName}" i]`,
      `input[aria-label*="${fieldName}" i]`
    ];
    
    // Também buscar por labels associados
    const labels = Array.from(document.querySelectorAll('label'));
    labels.forEach(label => {
      if (label.textContent.toLowerCase().includes(fieldName)) {
        const forAttr = label.getAttribute('for');
        if (forAttr) {
          selectors.push(`input#${forAttr}`);
        }
      }
    });
    
    // Tentar preencher com cada seletor
    for (const selector of selectors) {
      try {
        const inputs = document.querySelectorAll(selector);
        inputs.forEach(input => {
          if (isVisible(input) && !input.value) {
            // Determinar tipo de input baseado no custom field type
            if (field.type === 'password') {
              input.type = 'password';
            }
            
            if (fillField(input, fieldValue)) {
              highlightField(input);
              filledCount++;
              debug(`Custom field "${field.name}" preenchido`);
            }
          }
        });
        
        if (filledCount > 0) break; // Se preencheu, não tentar outros seletores
      } catch (e) {
        // Seletor inválido, ignorar
      }
    }
  });
  
  return filledCount;
}

/**
 * Destaca um campo temporariamente
 */
function highlightField(field) {
  if (!field) return;
  
  const originalBorder = field.style.border;
  const originalBoxShadow = field.style.boxShadow;
  
  field.style.border = '2px solid #4CAF50';
  field.style.boxShadow = '0 0 5px rgba(76, 175, 80, 0.5)';
  
  setTimeout(() => {
    field.style.border = originalBorder;
    field.style.boxShadow = originalBoxShadow;
  }, 2000);
}

// ===== Notificações =====

/**
 * Mostra notificação na página
 */
function showNotification(message, type = 'info') {
  // Remove notificação anterior se existir
  const existing = document.getElementById('mysecrets-notification');
  if (existing) {
    existing.remove();
  }
  
  const notification = document.createElement('div');
  notification.id = 'mysecrets-notification';
  notification.textContent = message;
  
  const colors = {
    success: '#4CAF50',
    warning: '#FF9800',
    error: '#F44336',
    info: '#2196F3'
  };
  
  notification.style.cssText = `
    position: fixed;
    top: 20px;
    right: 20px;
    padding: 12px 20px;
    background: ${colors[type] || colors.info};
    color: white;
    border-radius: 4px;
    box-shadow: 0 2px 8px rgba(0,0,0,0.2);
    z-index: 999999;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 14px;
    font-weight: 500;
    animation: mysecrets-slide-in 0.3s ease-out;
  `;
  
  // Adiciona animação
  const style = document.createElement('style');
  style.textContent = `
    @keyframes mysecrets-slide-in {
      from {
        transform: translateX(400px);
        opacity: 0;
      }
      to {
        transform: translateX(0);
        opacity: 1;
      }
    }
  `;
  document.head.appendChild(style);
  
  document.body.appendChild(notification);
  
  // Remove após 3 segundos
  setTimeout(() => {
    notification.style.animation = 'mysecrets-slide-in 0.3s ease-out reverse';
    setTimeout(() => notification.remove(), 300);
  }, 3000);
}

/**
 * Procura logins do site e mostra o botão no campo. Com o app fechado ou o
 * cofre bloqueado, o botão oferece abrir o app.
 */
let waitingUnlock = false;
function checkEntries() {
  sendToBackground({ type: 'find_entries_for_url', url: window.location.href }, (response) => {
    if (waitingUnlock || !response) return;
    if (response.success) {
      if (response.entries.length > 0) showAutofillButton(response.entries.length);
    } else if (response.appClosed || response.locked) {
      showUnlockButton(response.appClosed);
    }
  });
}

function showAutofillButton(count) {
  showFieldButton(count === 1 ? msg('oneEntry', '1 entrada') : msg('nEntries', '$1 entradas', count), () => {
    // Solicita autofill ao background script
    sendToBackground({
      type: 'find_entries_for_url',
      url: window.location.href
    }, (response) => {
      if (response?.success) chooseEntry(response.entries);
      // O app foi fechado ou bloqueado depois que a página abriu
      else if (response?.appClosed || response?.locked) showUnlockButton(response.appClosed);
    });
  });
}

function chooseEntry(entries) {
  if (entries.length === 1) requestFill(entries[0].id);
  else if (entries.length > 1) showEntrySelector(entries);
}

function showUnlockButton(appClosed) {
  const rotulo = appClosed ? msg('openMySecrets', 'Abrir MySecrets') : msg('unlockMySecrets', 'Desbloquear MySecrets');
  showFieldButton(rotulo, (e) => {
    // Só clique de verdade: a página não pode chamar o app sozinha
    if (!e.isTrusted || waitingUnlock) return;
    waitingUnlock = true;
    showFieldButton(msg('waitingUnlock', 'Aguardando o MySecrets…'), () => {});
    sendToBackground({ type: 'unlock_and_find' }, (response) => {
      waitingUnlock = false;
      document.getElementById('mysecrets-autofill-button')?.remove();
      if (!response?.success) {
        showUnlockButton(appClosed);
        showNotification(response?.error || msg('appUnavailable', 'app indisponível'), 'error');
      } else if (response.entries.length === 0) {
        showNotification(msg('noSiteEntries', 'Nenhum login deste site no MySecrets'), 'info');
      } else {
        showAutofillButton(response.entries.length);
        chooseEntry(response.entries);
      }
    });
  });
}

/**
 * Botão dentro do campo de senha (ou do código 2FA)
 */
function showFieldButton(label, onClick) {
  // Remove botão anterior se existir
  const existing = document.getElementById('mysecrets-autofill-button');
  if (existing) {
    existing.remove();
  }
  
  // Senha, ou só o código na segunda etapa do 2FA (GitLab, etc.)
  const loginForm = findLoginForm();
  const target = (loginForm && loginForm.passwordField) || findMfaField();
  if (!target) return;
  
  const button = document.createElement('button');
  button.id = 'mysecrets-autofill-button';
  // Montado com DOM (sem innerHTML): a página não tem como injetar nada aqui
  const SVG = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'white');
  const escudo = document.createElementNS(SVG, 'path');
  escudo.setAttribute('d', 'M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4z');
  svg.appendChild(escudo);
  const rotulo = document.createElement('span');
  rotulo.textContent = label;
  button.append(svg, rotulo);
  
  button.style.cssText = `
    position: absolute;
    padding: 6px 12px;
    background: #2196F3;
    color: white;
    border: none;
    border-radius: 4px;
    cursor: pointer;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 12px;
    font-weight: 500;
    display: flex;
    align-items: center;
    gap: 6px;
    z-index: 999998;
    box-shadow: 0 2px 8px rgba(0,0,0,0.2);
    transition: background 0.2s;
  `;
  
  button.onmouseenter = () => button.style.background = '#1976D2';
  button.onmouseleave = () => button.style.background = '#2196F3';
  
  button.onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    onClick(e);
  };
  
  document.body.appendChild(button);

  // Dentro do campo de senha, no canto direito: acima dele ficava embaixo do
  // menu nativo de senhas do Chrome (aberto no campo de usuário).
  const rect = target.getBoundingClientRect();
  button.style.height = `${Math.max(18, Math.min(26, rect.height - 8))}px`;
  button.style.padding = '0 8px';
  const left = rect.right - button.offsetWidth - 4;
  button.style.top = `${rect.top + window.scrollY + (rect.height - button.offsetHeight) / 2}px`;
  button.style.left = `${left + window.scrollX}px`;
}

/**
 * A lista traz só título/usuário: senha e 2FA vêm do background na hora
 * (mesmo caminho do popup), que responde com um 'fill_fields'.
 */
function requestFill(id) {
  sendToBackground({ type: 'autofill', id, url: window.location.href }, (response) => {
    if (!response?.success) {
      showNotification(response?.error || msg('fillFailed', 'Falha ao preencher'), 'error');
    }
  });
}

/**
 * Mostra seletor de entradas quando há múltiplas
 */
function showEntrySelector(entries) {
  // Remove seletor anterior se existir
  const existing = document.getElementById('mysecrets-entry-selector');
  if (existing) {
    existing.remove();
  }
  
  const selector = document.createElement('div');
  selector.id = 'mysecrets-entry-selector';
  
  selector.style.cssText = `
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    background: white;
    border-radius: 8px;
    box-shadow: 0 4px 20px rgba(0,0,0,0.3);
    z-index: 999999;
    max-width: 400px;
    width: 90%;
    max-height: 400px;
    overflow-y: auto;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  `;
  
  const header = document.createElement('div');
  header.textContent = msg('chooseEntry', 'Escolha uma entrada');
  header.style.cssText = `
    padding: 16px;
    border-bottom: 1px solid #e0e0e0;
    font-size: 16px;
    font-weight: 600;
    color: #333;
  `;
  
  selector.appendChild(header);
  
  entries.forEach(entry => {
    const item = document.createElement('div');
    item.style.cssText = `
      padding: 12px 16px;
      cursor: pointer;
      border-bottom: 1px solid #f0f0f0;
      transition: background 0.2s;
    `;
    
    item.onmouseenter = () => item.style.background = '#f5f5f5';
    item.onmouseleave = () => item.style.background = 'white';
    
    const title = document.createElement('div');
    title.textContent = entry.title;
    title.style.cssText = 'font-weight: 500; margin-bottom: 4px;';
    
    const username = document.createElement('div');
    username.textContent = entry.username || msg('noUsername', 'Sem usuário');
    username.style.cssText = 'font-size: 12px; color: #666;';
    
    item.appendChild(title);
    item.appendChild(username);
    
    item.onclick = () => {
      requestFill(entry.id);
      selector.remove();
      backdrop.remove();
    };
    
    selector.appendChild(item);
  });
  
  // Adiciona backdrop
  const backdrop = document.createElement('div');
  backdrop.style.cssText = `
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    background: rgba(0,0,0,0.5);
    z-index: 999998;
  `;
  backdrop.onclick = () => {
    selector.remove();
    backdrop.remove();
  };
  
  document.body.appendChild(backdrop);
  document.body.appendChild(selector);
}

// ===== Message Handlers =====

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  debug('mensagem recebida:', message && message.type);
  
  switch (message.type) {
    case 'fill_fields': {
      const success = fillLoginForm(message.entry);
      sendResponse({ success });
      break;
    }
      
    case 'entries_available':
      // Mostra botão de autofill
      if (message.count > 0) {
        showAutofillButton(message.count);
      }
      sendResponse({ success: true });
      break;
      
    case 'show_save_prompt':
      showSavePrompt(message.prompt);
      sendResponse({ success: true });
      break;

    case 'detect_fields': {
      const loginForm = findLoginForm();
      sendResponse({
        success: true,
        hasForm: !!loginForm,
        fields: {
          username: !!loginForm?.usernameField,
          password: !!loginForm?.passwordField
        }
      });
      break;
    }

    default:
      sendResponse({ success: false, error: 'Tipo de mensagem desconhecido' });
  }
  
  return true;
});

// ===== Oferecer para salvar logins =====
//
// Quando um formulário com senha é enviado, manda usuário e senha ao background,
// que decide se o login é novo (ou se a senha mudou). A pergunta aparece nesta
// página ou na próxima, depois do redirecionamento do login.

let lastSubmitted = '';

function passwordFieldsIn(scope) {
  // Sem os campos de código 2FA: o código digitado não é senha
  return Array.from((scope || document).querySelectorAll('input[type="password"]'))
    .filter(f => f.value && isVisible(f) && !isOtpField(f) && !isCardField(f));
}

function captureLogin(scope) {
  const form = scope && scope.tagName === 'FORM' ? scope : (scope && scope.closest ? scope.closest('form') : null);
  const doForm = form ? passwordFieldsIn(form) : [];
  const passwords = doForm.length ? doForm : passwordFieldsIn(null);
  if (passwords.length === 0) return;

  // Troca de senha / cadastro: o último campo é a senha nova (ou a confirmação)
  const password = passwords[passwords.length - 1].value;
  const novaSenha = passwords.some(f => (f.getAttribute('autocomplete') || '').toLowerCase().includes('new-password'));
  const kind = passwords.length >= 2 || novaSenha ? 'change' : 'login';

  const candidatos = findUsernameFields().filter(f => f.value && (!form || form.contains(f)));
  const username = candidatos.length ? candidatos[0].value.trim() : '';

  const chave = username + '\u0000' + password;
  if (chave === lastSubmitted) return; // submit + clique no mesmo envio
  lastSubmitted = chave;

  sendToBackground({ type: 'login_submitted', url: window.location.href, username, password, kind }, (response) => {
    if (response && response.deferred) waitForLoginSuccess();
  });
}

// Senha diferente da salva num login comum: só pergunta se atualizar depois
// que o login deu certo (o campo de senha sumiu). Senha errada deixa o
// formulário na tela e a pergunta não aparece.
let loginWait = null;
function waitForLoginSuccess() {
  clearInterval(loginWait);
  let tentativas = 0;
  loginWait = setInterval(() => {
    if (++tentativas > 30) return clearInterval(loginWait);
    if (findPasswordFields().length > 0) return;
    clearInterval(loginWait);
    askPendingSave();
  }, 1000);
}

function askPendingSave() {
  sendToBackground({ type: 'get_pending_save' }, (response) => {
    const prompt = response?.success && response.prompt;
    if (!prompt) return;
    if (!prompt.afterLogin) return showSavePrompt(prompt);
    // Página nova pode montar o formulário depois do load (login que falhou)
    setTimeout(() => { if (findPasswordFields().length === 0) showSavePrompt(prompt); }, 1500);
  });
}

document.addEventListener('submit', (e) => captureLogin(e.target), true);

// Botão de mostrar/ocultar senha: clicar nele não é enviar o login (a senha
// ainda pode estar pela metade)
const TOGGLE_LABEL = /show|hide|mostrar|ocultar|exibir|esconder|reveal|visib|olho|eye|toggle/i;
function isToggleButton(botao) {
  if (botao.hasAttribute('aria-pressed')) return true;
  const rotulo = [botao.getAttribute('aria-label'), botao.getAttribute('title'), botao.getAttribute('class'), botao.id].join(' ');
  return TOGGLE_LABEL.test(rotulo) && !/submit|login|log in|sign|entrar|acessar|continu/i.test(rotulo);
}

// SPAs costumam logar sem submit: clique no botão ou Enter no campo
document.addEventListener('click', (e) => {
  const botao = e.target.closest && e.target.closest('button, input[type="submit"], input[type="button"], [role="button"]');
  if (botao && !isToggleButton(botao)) captureLogin(botao);
}, true);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target && e.target.tagName === 'INPUT') captureLogin(e.target);
}, true);

// Login em duas etapas: guarda o usuário digitado na primeira tela
document.addEventListener('change', (e) => {
  const campo = e.target;
  if (campo && campo.tagName === 'INPUT' && campo.value && findUsernameFields().includes(campo)) {
    sendToBackground({ type: 'remember_username', url: window.location.href, username: campo.value.trim() });
  }
}, true);

function showSavePrompt(prompt) {
  if (!prompt || document.getElementById('mysecrets-save-prompt')) return;

  const host = document.createElement('div');
  host.id = 'mysecrets-save-prompt';
  host.style.cssText = 'position: fixed; top: 16px; right: 16px; z-index: 2147483647;';
  const root = host.attachShadow({ mode: 'closed' });

  const atualizar = prompt.mode === 'update';
  root.innerHTML = `
    <style>
      .card { width: 320px; box-sizing: border-box; padding: 14px 16px; border-radius: 12px;
        background: #fff; color: #1d1d1f; box-shadow: 0 8px 28px rgba(0,0,0,.22);
        font: 14px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        animation: entrar .25s ease-out; }
      @media (prefers-color-scheme: dark) { .card { background: #1f2024; color: #ececec; } .sub { color: #a0a4ab !important; } }
      @keyframes entrar { from { transform: translateY(-12px); opacity: 0; } to { transform: none; opacity: 1; } }
      .topo { display: flex; gap: 10px; align-items: center; }
      img { width: 28px; height: 28px; border-radius: 6px; }
      .titulo { font-weight: 600; }
      .sub { color: #5f6368; font-size: 13px; margin-top: 2px; word-break: break-all; }
      .acoes { display: flex; gap: 8px; margin-top: 12px; align-items: center; }
      button { font: inherit; border: 0; border-radius: 8px; padding: 7px 14px; cursor: pointer; }
      .salvar { background: #5b5bd6; color: #fff; font-weight: 600; }
      .depois { background: rgba(127,127,127,.15); color: inherit; }
      .nunca { background: none; color: inherit; opacity: .7; padding: 7px 4px; margin-left: auto; font-size: 12px; text-decoration: underline; }
    </style>
    <div class="card" role="dialog" aria-label="MySecrets">
      <div class="topo">
        <img alt="">
        <div>
          <div class="titulo"></div>
          <div class="sub"></div>
        </div>
      </div>
      <div class="acoes">
        <button class="salvar"></button>
        <button class="depois"></button>
        <button class="nunca"></button>
      </div>
    </div>`;

  root.querySelector('img').src = chrome.runtime.getURL('icons/icon48.png');
  root.querySelector('.titulo').textContent = atualizar ? msg('saveUpdateQuestion', 'Atualizar a senha no MySecrets?') : msg('saveNewQuestion', 'Salvar este login no MySecrets?');
  root.querySelector('.sub').textContent = atualizar
    ? `${prompt.title || prompt.host}${prompt.username ? ' · ' + prompt.username : ''}`
    : `${prompt.username || msg('noUsernameParen', '(sem usuário)')} · ${prompt.host}`;
  root.querySelector('.salvar').textContent = atualizar ? msg('saveUpdate', 'Atualizar') : msg('saveNew', 'Salvar');
  root.querySelector('.depois').textContent = msg('notNow', 'Agora não');
  root.querySelector('.nunca').textContent = msg('neverHere', 'Nunca neste site');

  const fechar = () => host.remove();
  const decidir = (action) => {
    fechar();
    sendToBackground({ type: 'save_decision', action }, (response) => {
      if (action !== 'save') return;
      if (response && response.success && response.saved) {
        showNotification(atualizar ? msg('savedUpdate', 'Senha atualizada no MySecrets') : msg('savedNew', 'Login salvo no MySecrets'), 'success');
      } else {
        showNotification(msg('saveFailed', 'Não foi possível salvar: $1', (response && response.error) || msg('appUnavailable', 'app indisponível')), 'error');
      }
    });
  };

  root.querySelector('.salvar').addEventListener('click', () => decidir('save'));
  root.querySelector('.depois').addEventListener('click', () => decidir('dismiss'));
  root.querySelector('.nunca').addEventListener('click', () => decidir('never'));
  setTimeout(fechar, 60000);

  document.documentElement.appendChild(host);
}

// ===== Inicialização =====

// Detecta formulários ao carregar
// document_idle costuma injetar este script depois do 'load' em página estática
// (ex.: tela do código 2FA do GitLab): aí o evento nunca viria.
function detectOnLoad() {
  debug('Página carregada, detectando formulários...');

  // Login enviado na página anterior (antes do redirecionamento) esperando resposta
  askPendingSave();
  
  if (findLoginForm() || findMfaField()) {
    debug('Formulário de login detectado');
    
    checkEntries();
  }
}

if (document.readyState === 'complete') {
  detectOnLoad();
} else {
  window.addEventListener('load', detectOnLoad);
}

// Observa mudanças no DOM (para SPAs)
// Com debounce para evitar loops
let mutationTimeout = null;
let lastCheckTime = 0;
let lastFormFound = false;

const observer = new MutationObserver(() => {
  // Debounce: só verifica 500ms após a última mudança
  clearTimeout(mutationTimeout);
  
  mutationTimeout = setTimeout(() => {
    const now = Date.now();
    
    // Rate limit: não verifica mais de uma vez a cada 2 segundos
    if (now - lastCheckTime < 2000) {
      return;
    }
    
    lastCheckTime = now;
    const hasForm = !!(findLoginForm() || findMfaField());
    
    // Só envia mensagem se o estado mudou (formulário apareceu/desapareceu)
    if (hasForm && !lastFormFound) {
      debug('Novo formulário detectado via MutationObserver');
      lastFormFound = true;
      
      checkEntries();
    } else if (!hasForm && lastFormFound) {
      // Formulário foi removido
      lastFormFound = false;
      document.getElementById('mysecrets-autofill-button')?.remove();
    }
  }, 500);
});

observer.observe(document.body, {
  childList: true,
  subtree: true
});

debug('MySecrets Content Script pronto');

