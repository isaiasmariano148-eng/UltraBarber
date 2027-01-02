/* NEXUS PAIS: idioma, moeda, telefone, data e documento conforme o pais. Um arquivo so, sem internet, sem IA, sem dependencia. Regra R1/R2 do dono (01/01/2027).
   Serve no navegador (window.NexusPais) e no Node (require). Nada aqui escolhe preco: quem decide preco e paisPagamento(), no SERVIDOR.
   Idioma pode ser trocado a mao. Moeda de cobranca NAO segue o idioma nem a troca manual. */
'use strict';
(function (raiz, cria) { const m = cria(); if (typeof module === 'object' && module.exports) module.exports = m; else raiz.NexusPais = m; })(typeof self !== 'undefined' ? self : this, function () {
  // pais: moeda, DDI, idioma principal, nome do documento da organizacao, fusos
  const T = `BR BRL 55 pt CNPJ America/Sao_Paulo,America/Bahia,America/Fortaleza,America/Recife,America/Manaus,America/Belem,America/Cuiaba,America/Campo_Grande,America/Porto_Velho,America/Rio_Branco,America/Boa_Vista,America/Maceio,America/Araguaina,America/Santarem,America/Noronha,America/Eirunepe
PT EUR 351 pt NIPC Europe/Lisbon,Atlantic/Azores,Atlantic/Madeira
AO AOA 244 pt NIF Africa/Luanda
MZ MZN 258 pt NUIT Africa/Maputo
CV CVE 238 pt NIF Atlantic/Cape_Verde
US USD 1 en EIN America/New_York,America/Chicago,America/Denver,America/Los_Angeles,America/Phoenix,America/Anchorage,Pacific/Honolulu,America/Detroit,America/Boise,America/Indiana/Indianapolis,America/Kentucky/Louisville
CA CAD 1 en BN America/Toronto,America/Vancouver,America/Edmonton,America/Winnipeg,America/Halifax,America/St_Johns,America/Regina,America/Montreal
GB GBP 44 en UTR Europe/London
IE EUR 353 en CRO Europe/Dublin
AU AUD 61 en ABN Australia/Sydney,Australia/Melbourne,Australia/Brisbane,Australia/Perth,Australia/Adelaide,Australia/Hobart,Australia/Darwin
NZ NZD 64 en NZBN Pacific/Auckland
ZA ZAR 27 en CIPC Africa/Johannesburg
NG NGN 234 en RC Africa/Lagos
KE KES 254 en PIN Africa/Nairobi
GH GHS 233 en TIN Africa/Accra
IN INR 91 en GSTIN Asia/Kolkata,Asia/Calcutta
PH PHP 63 en TIN Asia/Manila
SG SGD 65 en UEN Asia/Singapore
MX MXN 52 es RFC America/Mexico_City,America/Tijuana,America/Monterrey,America/Cancun,America/Merida,America/Hermosillo,America/Chihuahua
AR ARS 54 es CUIT America/Argentina/Buenos_Aires,America/Buenos_Aires,America/Argentina/Cordoba
CL CLP 56 es RUT America/Santiago
CO COP 57 es NIT America/Bogota
PE PEN 51 es RUC America/Lima
UY UYU 598 es RUT America/Montevideo
PY PYG 595 es RUC America/Asuncion
BO BOB 591 es NIT America/La_Paz
EC USD 593 es RUC America/Guayaquil
CR CRC 506 es NITE America/Costa_Rica
PA PAB 507 es RUC America/Panama
DO DOP 1 es RNC America/Santo_Domingo
GT GTQ 502 es NIT America/Guatemala
ES EUR 34 es NIF Europe/Madrid,Atlantic/Canary,Africa/Ceuta
FR EUR 33 fr SIREN Europe/Paris
BE EUR 32 fr BCE Europe/Brussels
LU EUR 352 fr RCS Europe/Luxembourg
CH CHF 41 de IDE Europe/Zurich
SN XOF 221 fr NINEA Africa/Dakar
CI XOF 225 fr RCCM Africa/Abidjan
CM XAF 237 fr NIU Africa/Douala
CD CDF 243 fr RCCM Africa/Kinshasa
MA MAD 212 fr ICE Africa/Casablanca
DE EUR 49 de HRB Europe/Berlin
AT EUR 43 de UID Europe/Vienna
IT EUR 39 it P.IVA Europe/Rome
NL EUR 31 nl KVK Europe/Amsterdam
PL PLN 48 pl NIP Europe/Warsaw
SE SEK 46 sv Org.nr Europe/Stockholm
NO NOK 47 no Org.nr Europe/Oslo
DK DKK 45 da CVR Europe/Copenhagen
FI EUR 358 fi Y-tunnus Europe/Helsinki
RO RON 40 ro CUI Europe/Bucharest
GR EUR 30 el AFM Europe/Athens
CZ CZK 420 cs ICO Europe/Prague
HU HUF 36 hu Adoszam Europe/Budapest
UA UAH 380 uk EDRPOU Europe/Kyiv,Europe/Kiev
TR TRY 90 tr VKN Europe/Istanbul
IL ILS 972 he HP Asia/Jerusalem
AE AED 971 ar TRN Asia/Dubai
SA SAR 966 ar CR Asia/Riyadh
EG EGP 20 ar TIN Africa/Cairo
JP JPY 81 ja HOUJIN Asia/Tokyo
KR KRW 82 ko BRN Asia/Seoul
CN CNY 86 zh USCC Asia/Shanghai
TW TWD 886 zh UBN Asia/Taipei
HK HKD 852 zh BR Asia/Hong_Kong
ID IDR 62 id NPWP Asia/Jakarta
MY MYR 60 ms SSM Asia/Kuala_Lumpur
TH THB 66 th TIN Asia/Bangkok
VN VND 84 vi MST Asia/Ho_Chi_Minh,Asia/Saigon`;
  const P = {}, FUSO = {};
  for (const l of T.split('\n')) { const [c, moeda, ddi, idioma, doc, f] = l.split(' '); P[c] = { pais: c, moeda, ddi, idioma, documento: doc }; for (const z of f.split(',')) FUSO[z] = c; }
  // Ceuta, Canarias etc. ja estao na lista; fuso desconhecido simplesmente nao conta como sinal
  const sigla = x => { x = String(x || '').trim().toUpperCase(); return P[x] ? x : null; };
  const doIdioma = x => { const m = /^[a-z]{2,3}(?:-[A-Za-z]{4})?-([A-Za-z]{2})\b/.exec(String(x || '')); return m ? sigla(m[1]) : null; };
  const curto = x => String(x || '').toLowerCase().split('-')[0];

  function sinais(e) { return { ip: sigla(e.ip), fuso: FUSO[e.fuso] || null, idioma: doIdioma((e.idiomas || [])[0]) }; }

  /* Pais e idioma da TELA. Ordem: escolha salva > fuso do aparelho > IP > regiao do idioma. */
  function detecta(e = {}) {
    const s = sinais(e), pais = sigla(e.paisSalvo) || s.fuso || s.ip || s.idioma || 'US', tem = e.disponiveis || ['pt', 'en', 'es', 'fr'];
    const pedido = [e.idiomaSalvo, ...(e.idiomas || []), P[pais].idioma].map(curto), idioma = pedido.find(x => tem.includes(x)) || (tem.includes('en') ? 'en' : tem[0]);
    return { ...P[pais], idioma, localidade: idioma + '-' + pais, sinais: s, divergente: !!(s.ip && s.fuso && s.ip !== s.fuso) };
  }

  /* Pais que define o PRECO. So vale o que a VPN nao muda: cartao, conta da loja, endereco fiscal. Sem isso, devolve confirmar:true e o preco nao e fechado.
     Mesma regra da Steam e do Google Play: quem manda e o meio de pagamento, nao a conexao. Viajante continua pagando o preco do proprio pais. */
  function paisPagamento(e = {}) {
    for (const fonte of ['cartao', 'loja', 'fatura']) { const c = sigla(e[fonte]); if (c) { const s = sinais(e); return { ...P[c], fonte, confirmar: false, avisoVpn: !!(s.ip && s.ip !== c && s.fuso === c) }; } }
    const d = detecta(e); return { ...P[d.pais], fonte: 'estimativa', confirmar: true, avisoVpn: d.divergente };
  }

  const dinheiro = (centavos, moeda, localidade) => { const f = new Intl.NumberFormat(localidade, { style: 'currency', currency: moeda }); return f.format(centavos / 10 ** f.resolvedOptions().maximumFractionDigits); };
  const data = (d, localidade, opcoes) => new Intl.DateTimeFormat(localidade, opcoes || { dateStyle: 'medium' }).format(new Date(d));
  const nomePais = (c, idioma) => new Intl.DisplayNames([idioma], { type: 'region' }).of(c);
  /* Telefone sempre guardado no formato mundial (+DDI numero). Aceita com ou sem DDI; devolve null se nao pode existir. */
  function telefone(txt, pais) {
    const cru = String(txt || '').trim(), n = cru.replace(/\D/g, ''); let r;
    if (cru.startsWith('+')) r = n; else if (cru.startsWith('00')) r = n.slice(2);
    else { const p = P[sigla(pais)]; if (!p) return null; const zero = ['IT'].includes(p.pais) ? n : n.replace(/^0+/, ''); r = (pais === 'BR' && n.length >= 12 && n.startsWith('55')) || (p.ddi === '1' && n.length === 11 && n[0] === '1') ? n : p.ddi + zero; }
    if (r.length < 8 || r.length > 15) return null;
    if (r.startsWith('55') && !/^55[1-9]\d(9\d{8}|[2-5]\d{7})$/.test(r)) return null;
    if (r[0] === '1' && !/^1[2-9]\d{2}[2-9]\d{6}$/.test(r)) return null;
    return '+' + r;
  }

  /* Pais da EMPRESA pelo telefone dela (+DDI). Sem "+", so aceita o que for numero brasileiro. Serve para a moeda do caixa: e da loja, nao de quem olha. */
  function porTelefone(txt) {
    const n = String(txt || '').replace(/\D/g, ''); if (!n) return null;
    if (!String(txt).trim().startsWith('+')) return n.length === 10 || n.length === 11 || (n.startsWith('55') && n.length >= 12) ? P.BR : null;
    return Object.values(P).filter(p => n.startsWith(p.ddi)).sort((a, b) => b.ddi.length - a.ddi.length || (b.pais === 'US') - (a.pais === 'US'))[0] || null;
  }

  /* No navegador: junta o que o aparelho ja informa, sem pedir GPS. ip = pais dito pelo servidor (cabecalho da hospedagem), se houver. */
  function aparelho(extra = {}) {
    const le = k => { try { return localStorage.getItem(k); } catch { return null; } };
    return detecta({ idiomaSalvo: le('nexus_idioma'), paisSalvo: le('nexus_pais'), fuso: Intl.DateTimeFormat().resolvedOptions().timeZone, idiomas: typeof navigator !== 'undefined' ? navigator.languages : [], ...extra });
  }
  return { PAISES: P, detecta, paisPagamento, dinheiro, data, nomePais, telefone, porTelefone, aparelho };
});
