// Cartões de crédito: bandeira pelo número, conferência (Luhn), máscara e
// validade. Carregado como script clássico no renderer; também exporta via
// module.exports para os testes e para o servidor MCP (lista da extensão).

// Faixas de BIN (6 dígitos) do Elo: muitas caem dentro de Visa/Discover, então
// o Elo é conferido antes.
const ELO_RANGES = [
    [401178, 401179], [431274, 431274], [438935, 438935], [451416, 451416],
    [457393, 457393], [457631, 457632], [504175, 504175], [506699, 506778],
    [509000, 509999], [627780, 627780], [636297, 636297], [636368, 636368],
    [650031, 650033], [650035, 650051], [650405, 650439], [650485, 650538],
    [650541, 650598], [650700, 650718], [650720, 650727], [650901, 650920],
    [651652, 651679], [655000, 655019], [655021, 655058]
];

const CARD_BRANDS = {
    visa: 'Visa',
    mastercard: 'Mastercard',
    amex: 'American Express',
    elo: 'Elo',
    hipercard: 'Hipercard',
    diners: 'Diners Club',
    discover: 'Discover',
    jcb: 'JCB',
    other: ''
};

function cardDigits(numero) {
    return String(numero || '').replace(/\D/g, '');
}

/** Bandeira pelo início do número ('other' se não reconhecer). */
function detectCardBrand(numero) {
    const n = cardDigits(numero);
    if (n.length < 2) return 'other';
    const bin6 = n.length >= 6 ? parseInt(n.slice(0, 6), 10) : -1;
    if (bin6 >= 0 && ELO_RANGES.some(([a, b]) => bin6 >= a && bin6 <= b)) return 'elo';
    if (/^(606282|3841[046]0)/.test(n)) return 'hipercard';
    if (/^3[47]/.test(n)) return 'amex';
    if (/^(30[0-5]|3095|36|3[89])/.test(n)) return 'diners';
    if (/^35(2[89]|[3-8])/.test(n)) return 'jcb';
    if (/^4/.test(n)) return 'visa';
    if (/^(5[1-5]|222[1-9]|22[3-9]|2[3-6]|27[01]|2720)/.test(n)) return 'mastercard';
    if (/^(6011|65|64[4-9])/.test(n)) return 'discover';
    return 'other';
}

/** Dígito verificador (Luhn). Só avisa: há cartões e testes que não seguem. */
function luhnValid(numero) {
    const n = cardDigits(numero);
    if (n.length < 12 || n.length > 19) return false;
    let soma = 0;
    for (let i = 0; i < n.length; i++) {
        let d = n.charCodeAt(n.length - 1 - i) - 48;
        if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
        soma += d;
    }
    return soma % 10 === 0;
}

/** Número em grupos para exibir (Amex 4-6-5, os demais de 4 em 4). */
function formatCardNumber(numero) {
    const n = cardDigits(numero);
    if (/^3[47]/.test(n)) return [n.slice(0, 4), n.slice(4, 10), n.slice(10)].filter(Boolean).join(' ');
    return n.replace(/(.{4})/g, '$1 ').trim();
}

/** Só o final: "•••• 1234". */
function maskCardNumber(numero) {
    const n = cardDigits(numero);
    return n.length >= 4 ? `•••• ${n.slice(-4)}` : '';
}

/** Mês "01"–"12" e ano com 4 dígitos (aceita "MM/AA", "MM/AAAA", "M", "AA"). */
function normalizeCardExpiry(mes, ano) {
    let m = String(mes || '').trim();
    let a = String(ano || '').trim();
    const junto = m.match(/^(\d{1,2})\s*[/-]\s*(\d{2}|\d{4})$/);
    if (junto && !a) { m = junto[1]; a = junto[2]; }
    m = m.replace(/\D/g, '');
    a = a.replace(/\D/g, '');
    const mn = parseInt(m, 10);
    const mesOk = mn >= 1 && mn <= 12 ? String(mn).padStart(2, '0') : '';
    const anoOk = a.length === 2 ? `20${a}` : (a.length === 4 ? a : '');
    return { month: mesOk, year: anoOk };
}

/** "MM/AA" para exibir ('' sem validade). */
function cardExpiryLabel(entry) {
    if (!entry || !entry.cardExpMonth || !entry.cardExpYear) return '';
    return `${entry.cardExpMonth}/${String(entry.cardExpYear).slice(-2)}`;
}

/** Vencido: o cartão vale até o último dia do mês da validade. */
function cardExpired(entry, agora = new Date()) {
    const m = parseInt(entry && entry.cardExpMonth, 10);
    const a = parseInt(entry && entry.cardExpYear, 10);
    if (!m || !a) return false;
    return new Date(a, m, 1) <= agora; // 1º dia do mês seguinte
}

/** Resumo sem dados sensíveis: "Visa •••• 1234". */
function cardSummary(entry) {
    const marca = CARD_BRANDS[entry && entry.cardBrand] || '';
    return [marca, maskCardNumber(entry && entry.cardNumber)].filter(Boolean).join(' ');
}

/**
 * Campos de cartão da entrada a partir de dados importados (Bitwarden, Proton
 * Pass). Validade aceita mês/ano separados ou juntos ("AAAA-MM", "MM/AA").
 */
function cardFieldsFrom({ holder, number, expMonth, expYear, expiry, cvv, pin } = {}) {
    let mes = expMonth;
    let ano = expYear;
    const iso = String(expiry || '').match(/^(\d{4})-(\d{1,2})/);
    if (iso) { ano = iso[1]; mes = iso[2]; } else if (expiry && !mes) { mes = expiry; }
    const exp = normalizeCardExpiry(mes, ano);
    const numero = cardDigits(number);
    return {
        cardHolder: String(holder || '').trim(),
        cardNumber: numero,
        cardBrand: detectCardBrand(numero),
        cardExpMonth: exp.month,
        cardExpYear: exp.year,
        cardCvv: String(cvv || '').trim(),
        cardPin: String(pin || '').trim()
    };
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        CARD_BRANDS,
        cardDigits,
        detectCardBrand,
        luhnValid,
        formatCardNumber,
        maskCardNumber,
        normalizeCardExpiry,
        cardExpiryLabel,
        cardExpired,
        cardSummary,
        cardFieldsFrom
    };
}
