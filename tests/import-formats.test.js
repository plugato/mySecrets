// Importação de navegadores e outros gerenciadores (dados fictícios).
const { test } = require('node:test');
const assert = require('node:assert');
const {
  detectCsvSource, convertCsvToMySecrets, isOnePuxJson, convertOnePuxToMySecrets,
  isEnpassJson, convertEnpassToMySecrets, convertZipToMySecrets, prepareImport
} = require('../src/renderer/import-formats');

let n = 0;
const id = () => 'id' + (++n);
const csv = (...linhas) => convertCsvToMySecrets(linhas.join('\n'), id);
const SECRET = 'JBSWY3DPEHPK3PXP';

test('Chrome: login, nota, senha com vírgula/aspas/espaço e senha de app Android', () => {
  const r = csv('name,url,username,password,note',
    'github.com,https://github.com/login,ana,"a,""b"" ",minha nota',
    ',android://AbC==@com.netflix.mediaclient/,ana@x.com,p2,');
  assert.strictEqual(r.source, 'Navegador');
  const [a, b] = r.entries;
  assert.deepStrictEqual([a.type, a.title, a.url, a.username, a.password, a.notes],
    ['login', 'github.com', 'https://github.com/login', 'ana', 'a,"b" ', 'minha nota']);
  assert.strictEqual(b.title, 'com.netflix.mediaclient');
  assert.strictEqual(b.url, '');
  assert.strictEqual(b.customFields[0].value, 'com.netflix.mediaclient');
});

test('Firefox: título pelo site, datas em ms e sem colunas internas', () => {
  const r = csv('"url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"',
    '"https://www.exemplo.com","ana","s1","","https://www.exemplo.com","{g}","1700000000000","1700000000000","1700000001000"');
  assert.strictEqual(r.source, 'Firefox');
  assert.strictEqual(r.entries[0].title, 'exemplo.com');
  assert.strictEqual(r.entries[0].createdAt, new Date(1700000000000).toISOString());
  assert.strictEqual(r.entries[0].customFields, undefined);
});

test('Safari e 1Password (CSV): 2FA vira MFA vinculado', () => {
  const otp = `otpauth://totp/X:ana?secret=${SECRET}&digits=8&period=60&algorithm=SHA256`;
  const s = csv('Title,URL,Username,Password,Notes,OTPAuth', `X,https://x.com,ana,p,,${otp}`);
  assert.strictEqual(s.source, 'Safari');
  const [mfa, login] = s.entries;
  assert.strictEqual(login.linkedMfaId, mfa.id);
  assert.deepStrictEqual([mfa.mfaSecret, mfa.mfaDigits, mfa.mfaPeriod, mfa.mfaHash], [SECRET, 8, 60, 'sha256']);

  const o = csv('Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes', 'Y,https://y.com,bia,p,,true,false,Casa;Banco,');
  assert.strictEqual(o.source, '1Password');
  assert.deepStrictEqual(o.entries[0].tags, ['importado', '1password', 'casa', 'banco', 'favorito']);
});

test('LastPass: login, nota segura e cartão', () => {
  const r = csv('url,username,password,totp,extra,name,grouping,fav',
    `https://a.com,ana,p,${SECRET},obs,A,Trabalho,1`,
    'http://sn,,,,"texto secreto",Nota,,0',
    'http://sn,,,,"NoteType:Credit Card\nLanguage:en-US\nName on Card:ANA S\nType:Visa\nNumber:4111111111111111\nSecurity Code:123\nStart Date:,\nExpiration Date:March,2030\nNotes:linha 1\nlinha 2",Visa,,0');
  assert.strictEqual(r.source, 'LastPass');
  const [mfa, login, nota, cartao] = r.entries;
  assert.strictEqual(mfa.type, 'mfa');
  assert.ok(login.tags.includes('trabalho') && login.tags.includes('favorito'));
  assert.deepStrictEqual([nota.type, nota.notes, nota.url], ['note', 'texto secreto', '']);
  assert.deepStrictEqual([cartao.type, cartao.cardHolder, cartao.cardNumber, cartao.cardCvv, cartao.cardBrand],
    ['card', 'ANA S', '4111111111111111', '123', 'visa']);
  assert.match(String(cartao.cardExpMonth), /^0?3$/);
  assert.match(String(cartao.cardExpYear), /30$/);
  assert.strictEqual(cartao.notes, 'linha 1\nlinha 2');
});

test('Bitwarden (CSV): várias URLs, campos personalizados e nota', () => {
  const r = csv('folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp',
    'Casa,1,login,A,,"PIN: 99\nCor: azul",0,"https://a.com/x,y,https://b.com",ana,p,',
    ',,note,N,conteudo,,0,,,,');
  const [a, nota] = r.entries;
  assert.strictEqual(a.url, 'https://a.com/x,y');
  assert.match(a.notes, /https:\/\/b\.com/);
  assert.deepStrictEqual(a.customFields.map((f) => [f.name, f.value]), [['PIN', '99'], ['Cor', 'azul']]);
  assert.deepStrictEqual([nota.type, nota.notes], ['note', 'conteudo']);
});

test('NordPass, KeePass, KeePassXC, RoboForm e Dashlane', () => {
  const nord = csv('name,url,additional_urls,username,password,note,cardholdername,cardnumber,cvc,pin,expirydate,zipcode,folder,full_name,phone_number,email,type',
    'A,https://a.com,"[""https://b.com""]",ana,p,,,,,,,,,,,,password',
    'Visa,,,,,,ANA,4111111111111111,123,,03/30,,,,,,credit_card',
    'Pasta,,,,,,,,,,,,,,,,folder');
  assert.strictEqual(nord.source, 'NordPass');
  assert.deepStrictEqual(nord.entries.map((e) => e.type), ['login', 'card']);
  assert.match(nord.entries[0].notes, /https:\/\/b\.com/);

  const kp = csv('"Account","Login Name","Password","Web Site","Comments"', '"A","ana","x\\"y\\\\z","https://a.com","obs"');
  assert.strictEqual(kp.source, 'KeePass');
  assert.strictEqual(kp.entries[0].password, 'x"y\\z');

  const xc = csv('"Group","Title","Username","Password","URL","Notes","TOTP","Icon","Last Modified","Created"',
    '"Raiz","A","ana","p\\q","https://a.com","","","0","2024-01-02T03:04:05Z","2024-01-01T00:00:00Z"');
  assert.strictEqual(xc.source, 'KeePassXC');
  assert.strictEqual(xc.entries[0].password, 'p\\q');
  assert.strictEqual(xc.entries[0].updatedAt, '2024-01-02T03:04:05.000Z');

  const rf = csv('Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2', 'A,https://a.com,https://a.com,ana,p,,/Casa,"x,ana,p"');
  assert.strictEqual(rf.source, 'RoboForm');
  assert.deepStrictEqual([rf.entries[0].username, rf.entries[0].password, rf.entries[0].customFields], ['ana', 'p', undefined]);

  const da = csv('username,username2,username3,title,password,note,url,category,otpUrl', 'ana,ana2,,A,p,,https://a.com,Web,');
  assert.strictEqual(da.source, 'Dashlane');
  assert.strictEqual(da.entries[0].customFields[0].value, 'ana2');
});

test('CSV: coluna desconhecida e 2FA inválido não se perdem; cabeçalho estranho é recusado', () => {
  const r = csv('Title,Login,Password,Pergunta secreta,TOTP', 'A,ana,p,gato,steam://ABC');
  assert.deepStrictEqual(r.entries[0].customFields.map((f) => f.value).sort(), ['gato', 'steam://ABC']);
  assert.strictEqual(csv('data,valor', '1,2'), null);
  assert.strictEqual(convertCsvToMySecrets('', id), null);
  assert.strictEqual(detectCsvSource(['x']), 'CSV');
});

const pux = {
  accounts: [{ attrs: {}, vaults: [{ attrs: { name: 'Pessoal' }, items: [
    { categoryUuid: '001', favIndex: 1, createdAt: 1700000000, updatedAt: 1700000100, state: 'archived',
      overview: { title: 'GitHub', url: 'https://github.com', urls: [{ url: 'https://github.com' }, { url: 'https://gist.github.com' }], tags: ['dev'] },
      details: {
        loginFields: [{ value: 'ana', designation: 'username', fieldType: 'T' }, { value: ' s ', designation: 'password', fieldType: 'P' }],
        notesPlain: 'obs',
        sections: [{ title: 'Extra', fields: [
          { id: 'TOTP_1', title: 'one-time password', value: { totp: SECRET } },
          { id: 'x', title: 'PIN', value: { concealed: '99' } }] }] } },
    { categoryUuid: '002', overview: { title: 'Visa' }, details: { sections: [{ fields: [
      { id: 'cardholder', value: { string: 'ANA' } }, { id: 'ccnum', value: { creditCardNumber: '4111111111111111' } },
      { id: 'cvv', value: { concealed: '123' } }, { id: 'expiry', value: { monthYear: 203003 } }] }] } },
    { categoryUuid: '003', overview: { title: 'Nota' }, details: { notesPlain: 'texto' } },
    { categoryUuid: '112', overview: { title: 'API' }, details: { sections: [{ fields: [{ id: 'credential', value: { concealed: 'tok' } }] }] } },
    { categoryUuid: '006', overview: { title: 'Doc' }, details: { documentAttributes: { fileName: 'a.pdf' } } }
  ] }] }]
};

test('1Password (.1pux): login com 2FA, cartão, nota, token e documento', () => {
  assert.ok(isOnePuxJson(pux) && !isOnePuxJson({ items: [] }));
  const [mfa, login, cartao, nota, token, doc] = convertOnePuxToMySecrets(pux, id);
  assert.strictEqual(login.linkedMfaId, mfa.id);
  assert.deepStrictEqual([login.username, login.password, login.url], ['ana', ' s ', 'https://github.com']);
  assert.match(login.notes, /gist\.github\.com/);
  assert.deepStrictEqual(login.customFields.map((f) => [f.name, f.value, f.type]), [['Extra - PIN', '99', 'password']]);
  for (const t of ['pessoal', 'dev', 'arquivado', 'favorito']) assert.ok(login.tags.includes(t), t);
  assert.deepStrictEqual([cartao.type, cartao.cardNumber, cartao.cardHolder], ['card', '4111111111111111', 'ANA']);
  assert.match(String(cartao.cardExpYear), /30$/);
  assert.deepStrictEqual([nota.type, nota.notes], ['note', 'texto']);
  assert.deepStrictEqual([token.type, token.token], ['token', 'tok']);
  assert.match(doc.customFields[0].value, /a\.pdf/);
});

test('Enpass (.json)', () => {
  const j = { folders: [{ uuid: 'f', title: 'Casa' }], items: [
    { title: 'A', category: 'login', template_type: 'login.default', folders: ['f'], note: '', fields: [
      { type: 'email', label: 'E-mail', value: 'ana@x.com' }, { type: 'password', label: 'Senha', value: 'p', sensitive: 1 },
      { type: 'url', label: 'Site', value: 'https://a.com' }] },
    { title: 'Lixo', trashed: 1, fields: [] }] };
  assert.ok(isEnpassJson(j));
  assert.ok(!isEnpassJson({ items: [{ name: 'A', type: 1, login: {} }] }), 'não confunde com o Bitwarden');
  const r = convertEnpassToMySecrets(j, id);
  assert.strictEqual(r.length, 1);
  assert.deepStrictEqual([r[0].username, r[0].password, r[0].url], ['ana@x.com', 'p', 'https://a.com']);
  assert.ok(r[0].tags.includes('casa'));
});

test('ZIP: 1Password, Dashlane e desconhecido', async () => {
  const ler = (arquivos) => async (pred) => { const k = Object.keys(arquivos).find(pred); return k ? arquivos[k] : null; };
  assert.strictEqual((await convertZipToMySecrets(ler({ 'export.data': JSON.stringify(pux) }), id)).length, 6);
  const d = await convertZipToMySecrets(ler({
    'credentials.csv': 'username,username2,username3,title,password,note,url,category,otpUrl\nana,,,A,p,,https://a.com,,',
    'securenotes.csv': 'title,note\nN,texto',
    'payments.csv': 'type,account_name,account_holder,cc_number,code,expiration_month,expiration_year\npayment_card,Visa,ANA,4111111111111111,123,3,2030'
  }), id);
  assert.deepStrictEqual(d.map((e) => [e.type, e.title]), [['login', 'A'], ['note', 'N'], ['card', 'Visa']]);
  assert.ok(d.every((e) => e.tags.includes('dashlane')));
  assert.strictEqual(await convertZipToMySecrets(ler({ 'foto.png': '' }), id), null);
});

test('repetidas: pula as iguais, mantém outra conta e outra senha, religa o 2FA', () => {
  const login = (o) => ({ type: 'login', title: 'a.com', url: 'https://a.com', username: 'ana', password: 'p', ...o });
  const cofre = [login({ id: 'c1', title: 'Meu site', url: 'https://www.a.com/x' }), { id: 'm1', type: 'mfa', title: 'A', username: 'z', mfaSecret: SECRET }];
  const novas = [
    login({ id: 'n1' }), login({ id: 'n2', username: 'bia' }), login({ id: 'n3', password: 'nova' }), login({ id: 'n4', username: 'bia' }),
    { id: 'n5', type: 'mfa', title: 'A', username: 'z', mfaSecret: SECRET }, login({ id: 'n6', username: 'z', linkedMfaId: 'n5' }),
    login({ id: 'c1', username: 'outro' }), login({ id: 'n7', url: 'https://a.com:8443', title: 'b', username: 'ana' })
  ];
  const r = prepareImport(novas, cofre, true, id);
  assert.strictEqual(r.skipped, 3);
  assert.deepStrictEqual(r.entries.map((e) => e.username + ':' + e.password), ['bia:p', 'ana:nova', 'z:p', 'outro:p', 'ana:p']);
  assert.strictEqual(r.entries[2].linkedMfaId, 'm1');
  assert.notStrictEqual(r.entries[3].id, 'c1', 'ID já usado no cofre é trocado');
  assert.strictEqual(prepareImport(novas, cofre, false, id).entries.length, novas.length);
});
