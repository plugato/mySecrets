// Importação de senhas de navegadores e de outros gerenciadores.
// - CSV: Chrome, Edge, Brave, Opera, Firefox, Safari/Apple, 1Password, LastPass,
//   Bitwarden, Dashlane, NordPass, KeePass/KeePassXC, RoboForm e qualquer CSV com
//   cabeçalho reconhecível (as colunas são achadas pelo nome).
// - .1pux do 1Password (ZIP com export.data), .zip do Dashlane e .json do Enpass.
// Colunas que o MySecrets não conhece viram campos personalizados, para nada se
// perder em silêncio. Os textos gravados no cofre não são traduzidos.
// Script clássico no renderer; também exporta via module.exports para os testes.

const IMPORT_DEPS = (typeof parseCsv === 'function')
    ? { parseCsv, parseImportTotp, cardFieldsFrom }
    : Object.assign({}, require('./proton-pass-import'), require('./card-utils'));

const impNorm = (s) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, '');
const impSlug = (s) => String(s).toLowerCase().trim().replace(/\s+/g, '-');

// Nomes de coluna (sem espaços nem símbolos) -> campo do MySecrets.
const IMPORT_COLUNAS = {
    title: ['name', 'title', 'account', 'accountname'],
    url: ['url', 'loginuri', 'website', 'websiteurl', 'loginurl', 'urls'],
    maisUrls: ['additionalurls'],
    username: ['username', 'loginusername', 'login', 'loginname', 'user'],
    password: ['password', 'loginpassword', 'pwd'],
    notes: ['notes', 'note', 'extra', 'comments'],
    totp: ['totp', 'otpauth', 'logintotp', 'otpsecret', 'otpurl', 'otp'],
    folder: ['folder', 'grouping', 'group', 'category'],
    tags: ['tags'],
    favorite: ['favorite', 'fav'],
    type: ['type'],
    campos: ['fields'],
    createdAt: ['created', 'timecreated'],
    updatedAt: ['lastmodified', 'timepasswordchanged'],
    cardHolder: ['cardholdername', 'accountholder'],
    cardNumber: ['cardnumber', 'ccnumber'],
    cardCvv: ['cvc', 'cvv'],
    cardPin: ['pin'],
    cardExpiry: ['expirydate'],
    cardExpMonth: ['expirationmonth'],
    cardExpYear: ['expirationyear']
};

// Dados internos do programa de origem, sem uso fora dele. O RfFieldsV2 do
// RoboForm repete usuário e senha em texto aberto.
const IMPORT_IGNORAR = new Set(['guid', 'httprealm', 'formactionorigin', 'timelastused',
    'icon', 'reprompt', 'matchurl', 'rffieldsv2', 'archived']);

/** Programa de origem, pelo cabeçalho do CSV. */
function detectCsvSource(cabecalho) {
    const c = new Set(cabecalho.map(impNorm));
    const tem = (...nomes) => nomes.every(n => c.has(n));
    if (tem('formactionorigin', 'guid')) return 'Firefox';
    if (tem('loginuri', 'loginpassword')) return 'Bitwarden';
    if (tem('grouping', 'extra')) return 'LastPass';
    if (tem('username2') || tem('ccnumber', 'accountholder')) return 'Dashlane';
    if (tem('cardholdername', 'cardnumber')) return 'NordPass';
    if (tem('matchurl', 'pwd')) return 'RoboForm';
    if (tem('title', 'group')) return 'KeePassXC';
    if (tem('account', 'loginname', 'website')) return 'KeePass';
    if (tem('title', 'otpauth')) return (c.has('favorite') || c.has('archived')) ? '1Password' : 'Safari';
    if (tem('name', 'url', 'username', 'password')) return 'Navegador';
    return 'CSV';
}

/** Endereço do site (com a porta) em minúsculas e sem "www.", ou '' se não for um endereço. */
function importHost(url) {
    const s = String(url || '').trim();
    if (!s) return '';
    try {
        return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : 'https://' + s).host.toLowerCase().replace(/^www\./, '');
    } catch (e) {
        return '';
    }
}

/** Data ISO a partir de texto, segundos ou milissegundos; null se inválida. */
function importDate(valor) {
    if (valor == null || valor === '') return null;
    let v = valor;
    if (/^\d+$/.test(String(v))) {
        v = Number(v);
        if (v < 1e11) v *= 1000;
    }
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Monta as entradas (login, nota ou cartão, mais o MFA vinculado) de um item. */
function buildImportEntries(item, origem, gerarId) {
    const agora = new Date().toISOString();
    const texto = (v) => String(v == null ? '' : v).trim();
    const tagOrigem = impSlug(origem);
    const tags = [...new Set(['importado', tagOrigem, ...(item.tags || []).map(impSlug),
        ...(item.folder ? [impSlug(item.folder)] : []), ...(item.favorite ? ['favorito'] : [])].filter(Boolean))];
    const base = {
        createdAt: item.createdAt || agora,
        updatedAt: item.updatedAt || item.createdAt || agora,
        tags
    };

    const campos = (item.campos || []).filter(f => f && texto(f.value) !== '');
    const urls = [];
    (item.urls || []).map(texto).filter(Boolean).forEach(u => {
        // O Chrome guarda senhas de apps como android://<assinatura>@<pacote>/
        const app = u.match(/^android:\/\/[^@]*@([^/]+)/i) || u.match(/^androidapp:\/\/([^/]+)/i);
        if (app) campos.push({ name: 'App Android', value: app[1], type: 'text' });
        else if (!urls.includes(u)) urls.push(u);
    });

    const app = campos.find(f => f.name === 'App Android');
    const titulo = texto(item.title) || importHost(urls[0]) || (app && app.value) || texto(item.username) || '(sem titulo)';
    const notas = [texto(item.notes), urls.length > 1 ? 'Outras URLs:\n' + urls.slice(1).map(u => '- ' + u).join('\n') : ''];

    const totp = item.totp ? IMPORT_DEPS.parseImportTotp(item.totp) : null;
    // Código que não dá para gerar (ex.: steam://) fica guardado, não é jogado fora
    if (texto(item.totp) && !totp) campos.push({ name: 'TOTP', value: texto(item.totp), type: 'password' });

    const extras = campos.length
        ? { customFields: campos.map(f => ({ id: gerarId(), name: texto(f.name) || 'campo', value: String(f.value), type: f.type === 'password' ? 'password' : 'text' })) }
        : {};

    const entrada = Object.assign({}, base, {
        id: gerarId(),
        title: titulo,
        type: item.type || 'login',
        url: urls[0] || '',
        username: texto(item.username),
        // Sem trim: espaço no começo ou no fim faz parte da senha
        password: String(item.password == null ? '' : item.password),
        notes: notas.filter(Boolean).join('\n\n')
    }, extras);
    if (entrada.type === 'card') Object.assign(entrada, IMPORT_DEPS.cardFieldsFrom(item.card || {}));
    if (entrada.type === 'token') Object.assign(entrada, { token: texto(item.token), tokenType: 'api' });

    if (!totp) return [entrada];
    const mfa = Object.assign({}, base, {
        id: gerarId(),
        title: titulo + ' (2FA)',
        type: 'mfa',
        url: entrada.url,
        username: entrada.username,
        password: '',
        mfaSecret: totp.secret,
        mfaAlgorithm: 'totp',
        mfaPeriod: totp.periodo || 30,
        mfaDigits: totp.digitos || 6,
        mfaCounter: 0,
        mfaHash: totp.algoritmo,
        notes: 'Importado (' + origem + ', 2FA de "' + titulo + '")',
        tags: tags.concat(['mfa'])
    });
    entrada.linkedMfaId = mfa.id;
    return [mfa, entrada];
}

// O LastPass exporta notas e cartões na coluna "extra", como "NoteType:Credit Card".
const IMPORT_MESES = ['january', 'february', 'march', 'april', 'may', 'june', 'july',
    'august', 'september', 'october', 'november', 'december'];

function lastPassNote(item) {
    item.type = 'note';
    item.urls = [];
    if (!/^NoteType:\s*Credit Card/i.test(item.notes || '')) return item;

    const corpo = String(item.notes);
    const v = (nome) => ((corpo.match(new RegExp('^' + nome + ':(.*)$', 'mi')) || [])[1] || '').trim();
    const [mes, ano] = v('Expiration Date').split(',').map(s => s.trim());
    const nMes = IMPORT_MESES.indexOf((mes || '').toLowerCase()) + 1;
    item.type = 'card';
    item.card = {
        holder: v('Name on Card'), number: v('Number'), cvv: v('Security Code'),
        expMonth: nMes ? String(nMes) : '', expYear: ano || ''
    };
    // "Notes:" é sempre o último campo e pode ter várias linhas
    item.notes = ((corpo.match(/^Notes:([\s\S]*)$/mi) || [])[1] || '').trim();
    return item;
}

/**
 * Converte um CSV com cabeçalho. Devolve { source, entries }, ou null se as
 * colunas não forem reconhecidas.
 */
function convertCsvToMySecrets(texto, gerarId) {
    let linhas = IMPORT_DEPS.parseCsv(texto);
    if (!linhas.length) return null;
    const origem = detectCsvSource(linhas[0]);
    if (origem === 'KeePass') {
        // O KeePass escapa com barra (\" e \\) em vez de dobrar as aspas
        linhas = IMPORT_DEPS.parseCsv(String(texto).replace(/\\(["\\])/g, (m, c) => (c === '"' ? '""' : '\\')));
    }

    const cabecalho = linhas[0].map(h => h.trim());
    const col = {};
    const usadas = new Set();
    Object.entries(IMPORT_COLUNAS).forEach(([campo, nomes]) => {
        const i = nomes.map(n => cabecalho.findIndex(h => impNorm(h) === n)).find(n => n >= 0);
        if (i != null) { col[campo] = i; usadas.add(i); }
    });

    const temSegredo = col.password != null || col.cardNumber != null || col.notes != null;
    const temNome = col.title != null || col.url != null || col.username != null;
    if (!temSegredo || !temNome) return null;

    const entries = [];
    linhas.slice(1).forEach(linha => {
        const v = (campo) => (col[campo] == null ? '' : (linha[col[campo]] || ''));
        const tipo = impNorm(v('type'));
        // O NordPass lista as pastas como linhas próprias
        if (origem === 'NordPass' && tipo === 'folder') return;

        const favorito = v('favorite').trim().toLowerCase();
        const item = {
            title: v('title'),
            // O Bitwarden junta várias URLs com vírgula; a vírgula também pode ser da URL
            urls: v('url').split(/,(?=\s*[a-z][a-z0-9+.-]*:\/\/)/i)
                .concat(v('maisUrls').replace(/[[\]"]/g, '').split(',')),
            username: v('username'),
            password: v('password'),
            notes: v('notes'),
            totp: v('totp'),
            folder: v('folder').trim(),
            tags: v('tags').split(/[,;]/).map(s => s.trim()).filter(Boolean),
            favorite: !!favorito && !['0', 'false', 'no'].includes(favorito),
            createdAt: importDate(v('createdAt')),
            updatedAt: importDate(v('updatedAt')),
            campos: []
        };

        // Bitwarden: campos personalizados como "nome: valor", um por linha
        v('campos').split(/\r?\n/).filter(Boolean).forEach(l => {
            const i = l.indexOf(': ');
            item.campos.push({ name: i > 0 ? l.slice(0, i) : 'campo', value: i > 0 ? l.slice(i + 2) : l, type: 'text' });
        });
        cabecalho.forEach((nome, i) => {
            const valor = linha[i] || '';
            if (usadas.has(i) || !valor.trim() || IMPORT_IGNORAR.has(impNorm(nome))) return;
            item.campos.push({ name: nome || 'campo', value: valor, type: 'text' });
        });

        if (v('cardNumber').trim()) {
            item.type = 'card';
            item.card = {
                holder: v('cardHolder'), number: v('cardNumber'), cvv: v('cardCvv'), pin: v('cardPin'),
                expiry: v('cardExpiry'), expMonth: v('cardExpMonth'), expYear: v('cardExpYear')
            };
        } else if (origem === 'LastPass' && v('url').trim() === 'http://sn') {
            lastPassNote(item);
        } else if (!item.password && !v('url').trim() && !item.totp.trim() &&
                   (/note|identity/.test(tipo) || !item.username.trim())) {
            item.type = 'note';
        }

        const vazio = ![item.password, item.username, item.notes, item.totp, v('url'), v('cardNumber')]
            .some(x => x.trim()) && !item.campos.length;
        if (!vazio) entries.push(...buildImportEntries(item, origem, gerarId));
    });
    return { source: origem, entries };
}

/** Detecta o export.data de um .1pux. */
function isOnePuxJson(parsed) {
    return !!(parsed && Array.isArray(parsed.accounts) && parsed.accounts.some(a => a && Array.isArray(a.vaults)));
}

/** Texto e tipo de um valor de campo do 1Password ({ concealed: '...' } etc.). */
function onePuxValue(value) {
    const tipo = value && typeof value === 'object' ? Object.keys(value)[0] : null;
    const v = tipo ? value[tipo] : value;
    if (v == null || v === '') return { tipo, texto: '' };
    if (tipo === 'date') return { tipo, texto: (importDate(v) || '').slice(0, 10) };
    if (tipo === 'monthYear') return { tipo, texto: String(v).replace(/^(\d{4})(\d{2})$/, '$1-$2') };
    if (tipo === 'email' && typeof v === 'object') return { tipo, texto: v.email_address || '' };
    if (tipo === 'file') return { tipo, texto: 'arquivo não importado: ' + (v.fileName || '?') };
    if (tipo === 'sshKey') return { tipo, texto: v.privateKey || '' };
    if (typeof v === 'object') return { tipo, texto: Object.values(v).filter(x => typeof x === 'string' && x).join(', ') };
    return { tipo, texto: String(v) };
}

/** Converte o export.data do 1Password (.1pux). Itens arquivados ganham uma tag. */
function convertOnePuxToMySecrets(dados, gerarId) {
    const resultado = [];
    dados.accounts.forEach(conta => ((conta && conta.vaults) || []).forEach(cofre => {
        const nomeCofre = (cofre.attrs && cofre.attrs.name) || '';
        (cofre.items || []).forEach(bruto => {
            const it = bruto && (bruto.item || bruto);
            if (!it || it.trashed) return;
            const ov = it.overview || {};
            const det = it.details || {};
            const categoria = String(it.categoryUuid || '');
            const loginFields = det.loginFields || [];
            const porPapel = (papel) => (loginFields.find(f => f && f.designation === papel) || {}).value || '';

            const item = {
                title: ov.title,
                urls: [ov.url, ...(ov.urls || []).map(u => u && u.url)],
                username: porPapel('username'),
                password: porPapel('password') || det.password || '',
                notes: det.notesPlain || '',
                folder: nomeCofre,
                tags: [...(ov.tags || []), ...(it.state === 'archived' ? ['arquivado'] : [])],
                favorite: Number(it.favIndex) > 0,
                createdAt: importDate(it.createdAt),
                updatedAt: importDate(it.updatedAt),
                campos: loginFields.filter(f => f && !f.designation && f.value && ['T', 'E', 'P', 'TEL', 'N', 'U'].includes(f.fieldType))
                    .map(f => ({ name: f.name || 'campo', value: f.value, type: f.fieldType === 'P' ? 'password' : 'text' }))
            };

            const cartao = {};
            (det.sections || []).forEach(sec => ((sec && sec.fields) || []).forEach(f => {
                const { tipo, texto } = onePuxValue(f.value);
                if (!texto) return;
                const papelCartao = categoria === '002' &&
                    { cardholder: 'holder', ccnum: 'number', cvv: 'cvv', expiry: 'expiry', pin: 'pin' }[f.id];
                if (papelCartao) { cartao[papelCartao] = texto; return; }
                if (tipo === 'totp' && !item.totp) { item.totp = texto; return; }
                if (categoria === '112' && f.id === 'credential' && !item.token) { item.token = texto; return; }
                // Servidor, banco de dados, Wi-Fi: usuário e senha ficam nas seções
                if (f.id === 'username' && !item.username) { item.username = texto; return; }
                if (f.id === 'password' && !item.password) { item.password = texto; return; }
                item.campos.push({
                    name: [sec.title, f.title || f.id].filter(Boolean).join(' - '),
                    value: texto,
                    type: ['concealed', 'totp', 'sshKey', 'creditCardNumber'].includes(tipo) ? 'password' : 'text'
                });
            }));
            const doc = det.documentAttributes;
            if (doc && doc.fileName) item.campos.push({ name: 'Documento', value: 'arquivo não importado: ' + doc.fileName, type: 'text' });

            if (categoria === '002') { item.type = 'card'; item.card = cartao; }
            else if (item.token) item.type = 'token';
            else if (categoria !== '001' && !item.password && !item.totp) item.type = 'note';
            resultado.push(...buildImportEntries(item, '1Password', gerarId));
        });
    }));
    return resultado;
}

/** Detecta o .json do Enpass (também tem "items", como o Bitwarden). */
function isEnpassJson(parsed) {
    return !!(parsed && Array.isArray(parsed.items) && parsed.items.some(i => i && i.title != null &&
        (Array.isArray(i.fields) || i.template_type != null)));
}

function convertEnpassToMySecrets(dados, gerarId) {
    const pastas = {};
    (dados.folders || []).forEach(p => { if (p && p.uuid) pastas[p.uuid] = p.title; });
    const resultado = [];
    dados.items.forEach(it => {
        if (!it || it.trashed) return;
        const item = {
            title: it.title, notes: it.note, urls: [], campos: [], card: {},
            tags: (it.folders || []).map(id => pastas[id]).filter(Boolean),
            favorite: !!it.favorite,
            createdAt: importDate(it.createdAt), updatedAt: importDate(it.updated_at)
        };
        const cartao = it.category === 'creditcard';
        const papeis = { ccName: 'holder', ccNumber: 'number', ccCvc: 'cvv', ccPin: 'pin', ccExpiry: 'expiry' };
        (it.fields || []).forEach(f => {
            if (!f || f.deleted || f.value == null || f.value === '') return;
            if (cartao && papeis[f.type]) item.card[papeis[f.type]] = f.value;
            else if (f.type === 'url') item.urls.push(f.value);
            else if (f.type === 'username' && !item.username) item.username = f.value;
            else if (f.type === 'password' && !item.password) item.password = f.value;
            else if (f.type === 'totp' && !item.totp) item.totp = f.value;
            else item.campos.push({ name: f.label || f.type, value: f.value, type: f.sensitive ? 'password' : 'text' });
        });
        if (cartao) item.type = 'card';
        else if (!item.password && !item.totp && !item.urls.length) item.type = 'note';
        if (!item.username) {
            const i = item.campos.findIndex(c => /^e-?mail$/i.test(c.name));
            if (i >= 0 && item.type !== 'note') item.username = item.campos.splice(i, 1)[0].value;
        }
        resultado.push(...buildImportEntries(item, 'Enpass', gerarId));
    });
    return resultado;
}

/**
 * Lê um .zip/.1pux conhecido. Devolve as entradas ou null se não reconhecer.
 * lerArquivo(predicado) devolve o texto do primeiro arquivo que combinar.
 */
async function convertZipToMySecrets(lerArquivo, gerarId) {
    const onePux = await lerArquivo(n => /(^|\/)export\.data$/i.test(n));
    if (onePux != null) {
        const dados = JSON.parse(onePux);
        return isOnePuxJson(dados) ? convertOnePuxToMySecrets(dados, gerarId) : null;
    }
    // Dashlane: um CSV por tipo de item
    const entradas = [];
    let achou = false;
    for (const nome of ['credentials', 'securenotes', 'payments', 'ids', 'personalinfo', 'wifi']) {
        const csv = await lerArquivo(n => n.toLowerCase().split('/').pop() === nome + '.csv');
        if (csv == null) continue;
        achou = true;
        entradas.push(...convertDashlaneCsv(nome, csv, gerarId));
    }
    return achou ? entradas : null;
}

function convertDashlaneCsv(nome, csv, gerarId) {
    if (nome === 'credentials' || nome === 'securenotes') {
        const r = convertCsvToMySecrets(csv, gerarId);
        if (r) return r.entries.map(e => Object.assign(e, { tags: [...new Set(e.tags.map(t => (t === 'csv' || t === 'navegador' ? 'dashlane' : t)))] }));
    }
    // Documentos, dados pessoais, contas e Wi-Fi: as colunas mudam por tipo
    const [cab, ...linhas] = IMPORT_DEPS.parseCsv(csv);
    return linhas.flatMap(linha => {
        const v = {};
        cab.forEach((h, i) => { v[impNorm(h)] = linha[i] || ''; });
        const sensivel = /password|passphrase|number|code|iban|swift|pin/;
        const item = {
            type: 'note',
            title: v.name || v.accountname || v.itemname || v.ssid || v.title || v.type || nome,
            notes: v.note || '',
            campos: cab.map((h, i) => ({ name: h, value: linha[i] || '', type: sensivel.test(impNorm(h)) ? 'password' : 'text' }))
                .filter(c => !['note', 'name'].includes(impNorm(c.name)))
        };
        if (v.ccnumber) {
            item.type = 'card';
            item.card = { holder: v.accountholder, number: v.ccnumber, cvv: v.code, expMonth: v.expirationmonth, expYear: v.expirationyear };
            item.campos = item.campos.filter(c => !['accountholder', 'ccnumber', 'code', 'expirationmonth', 'expirationyear'].includes(impNorm(c.name)));
        }
        return buildImportEntries(item, 'Dashlane', gerarId);
    });
}

/**
 * Prepara a lista final: tira repetidas (do cofre e do próprio arquivo), troca
 * IDs que já existem e religa o 2FA. Repetida = mesmo tipo, usuário e segredo,
 * no mesmo site ou com o mesmo título. Senha diferente nunca é descartada.
 */
function prepareImport(novas, existentes, pularRepetidas, gerarId) {
    const min = (s) => String(s || '').trim().toLowerCase();
    const segredo = (e) => {
        if (e.type === 'mfa') return String(e.mfaSecret || '').replace(/[\s=]/g, '').toUpperCase();
        if (e.type === 'card') return String(e.cardNumber || '');
        if (e.type === 'token') return String(e.token || e.password || '');
        if (e.type === 'note') return String(e.notes || '').trim() + '\0' + String(e.password || '');
        return String(e.password || '');
    };
    const chaves = (e) => {
        const base = JSON.stringify([e.type, min(e.username), segredo(e)]);
        const host = importHost(e.url);
        return [base + '|t|' + min(e.title), ...(host ? [base + '|h|' + host] : [])];
    };

    const vistos = new Map(); // chave -> id
    const ids = new Set(existentes.map(e => e.id));
    existentes.forEach(e => chaves(e).forEach(k => { if (!vistos.has(k)) vistos.set(k, e.id); }));

    const novoId = new Map(); // id no arquivo -> id no cofre
    const entries = [];
    let skipped = 0;
    novas.forEach(orig => {
        const ks = chaves(orig);
        const repetida = pularRepetidas ? ks.find(k => vistos.has(k)) : null;
        if (repetida) {
            skipped++;
            if (orig.id) novoId.set(orig.id, vistos.get(repetida));
            return;
        }
        const e = Object.assign({}, orig);
        if (!e.id || ids.has(e.id)) e.id = gerarId();
        if (orig.id) novoId.set(orig.id, e.id);
        ids.add(e.id);
        ks.forEach(k => { if (!vistos.has(k)) vistos.set(k, e.id); });
        entries.push(e);
    });
    entries.forEach(e => { if (e.linkedMfaId && novoId.has(e.linkedMfaId)) e.linkedMfaId = novoId.get(e.linkedMfaId); });
    return { entries, skipped };
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        detectCsvSource, importHost, convertCsvToMySecrets,
        isOnePuxJson, convertOnePuxToMySecrets,
        isEnpassJson, convertEnpassToMySecrets,
        convertZipToMySecrets, prepareImport
    };
}
