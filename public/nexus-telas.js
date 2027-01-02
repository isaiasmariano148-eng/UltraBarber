/* NEXUS TELAS: traduz o aplicativo inteiro sem mexer no codigo das telas. Regra R1 do dono (01/01/2027).
   O texto em portugues e a chave. Troca texto, placeholder, title, aria-label e alt; guarda o original e devolve quando volta para pt.
   Nao toca no que a pessoa digita, nem em nada dentro de [data-sem-traducao]. Valor enviado pelo <option> continua o original.
   Uso: NexusTelas.liga({ "Sair": { en: "Sign out", ... } }, "en");  NexusTelas.muda("fr");  NexusTelas.faltam() -> textos sem traducao vistos na tela */
'use strict';
(function (raiz, cria) { const m = cria(); if (typeof module === 'object' && module.exports) module.exports = m; else raiz.NexusTelas = m; })(typeof self !== 'undefined' ? self : this, function () {
  const ATR = ['placeholder', 'title', 'aria-label', 'alt', 'data-label'], FORA = 'script,style,textarea,code,pre,[contenteditable="true"],[data-sem-traducao]';
  let dic = {}, nucleos = new Map(), moldes = [], lingua = 'pt', olho = null, simbolo = '';
  const textos = new WeakMap(), atributos = new WeakMap(), semTraducao = new Set();
  const limpa = s => s.replace(/\s+/g, ' ').trim(), esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const ENFEITE = '\\s—–·:,.;"\'“”«»()✦✓✕*\\p{Extended_Pictographic}\\uFE0F★●☑☐↗→▾▼-', NUC = new RegExp('^([¹²³⁴+' + ENFEITE + ']*)([\\s\\S]*?)([' + ENFEITE + ']*)$', 'u');
  const nucleo = s => NUC.exec(s).slice(1);   // separa aspas, parenteses, tracos e emoji do texto
  function prepara(d) {
    dic = d; moldes = []; nucleos = new Map();
    for (const k of Object.keys(d)) { const c = nucleo(k)[1]; if (c.length > 3 && !c.includes('{}') && !nucleos.has(c)) nucleos.set(c, d[k]); }
    for (const k of Object.keys(d)) {
      if (!k.includes('{}')) continue;
      const fixo = k.replace(/\{\}/g, ''); if ((fixo.match(/[A-Za-zÀ-ú]/g) || []).length < 4) continue;   // molde quase vazio casaria com qualquer coisa
      moldes.push({ k, peso: fixo.length, re: new RegExp('^' + k.split('{}').map(esc).join('(.*?)') + '$') });
    }
    moldes.sort((a, b) => b.peso - a.peso);                                                                 // o mais especifico primeiro
  }
  function traduz(s, l = lingua, fundo = 0) {
    const t = limpa(s); if (l === 'pt' && !(dic[t] && dic[t].pt)) return s;   // em pt so troca palavra interna do sistema (active -> ativo)
    if (!t || !dic[t] && !/[A-Za-zÀ-ú]{2}/.test(t)) return s;
    const volta = x => /^\s*/.exec(s)[0] + x + /\s*$/.exec(s)[0], e = dic[t];
    if (e && e[l]) return volta(e[l]);
    for (const m of moldes) { const c = m.re.exec(t); if (c && dic[m.k][l]) { let i = 1; return volta(dic[m.k][l].replace(/\{\}/g, () => fundo > 1 ? c[i++] : traduz(c[i++], l, fundo + 1))); } }
    const [a, meio, b] = nucleo(t), x = nucleos.get(meio); if (x && x[l]) return volta(a + nucleo(x[l])[1] + b);
    const pt = meio.split(/ · | \((?=[^)]*$)/); if (pt.length > 1 && pt.some(p => dic[p] || nucleos.has(p))) return volta(a + meio.replace(/[^·()]+/g, p => { const [i, m, f] = nucleo(p), y = nucleos.get(m); return y && y[l] ? i + nucleo(y[l])[1] + f : p; }) + b);
    if (!fundo) semTraducao.add(t);
    return s;
  }
  const solto = s => simbolo && s.includes('R$') ? s.replace(/R\$(?!\s*\d)/g, () => simbolo) : s;   // rotulo "Valor (R$)" vira "Valor ($)"; "R$ 39,90" e preco de verdade e fica
  function texto(n) {
    const pai = n.parentElement; if (!pai || pai.closest(FORA)) return;
    let r = textos.get(n); if (!r || n.data !== r.t) { r = { o: n.data, t: n.data }; textos.set(n, r); }
    if (pai.tagName === 'OPTION' && !pai.hasAttribute('value')) pai.setAttribute('value', limpa(r.o));
    const t = solto(traduz(r.o)); if (t !== n.data) n.data = t; r.t = t;
  }
  function atributo(el, a) {
    if (!el.hasAttribute(a) || el.closest('[data-sem-traducao]')) return;
    let g = atributos.get(el); if (!g) atributos.set(el, g = {}); const v = el.getAttribute(a);
    if (!g[a] || v !== g[a].t) g[a] = { o: v, t: v };
    const t = solto(traduz(g[a].o)); g[a].t = t; if (t !== v) el.setAttribute(a, t);
  }
  function varre(no) {
    if (no.nodeType === 3) return texto(no); if (no.nodeType !== 1) return;
    for (const a of ATR) atributo(no, a);
    const w = document.createTreeWalker(no, 5); while (w.nextNode()) { const x = w.currentNode; if (x.nodeType === 3) texto(x); else for (const a of ATR) atributo(x, a); }
  }
  function muda(l) { lingua = l; semTraducao.clear(); if (typeof document === 'undefined' || !document.body) return; varre(document.body); const t = document.querySelector('title'); if (t && t.firstChild) { let r = textos.get(t); if (!r) textos.set(t, r = { o: t.firstChild.data }); t.firstChild.data = traduz(r.o); } }
  function liga(d, l) {
    prepara(d); muda(l);
    if (!olho) { olho = new MutationObserver(ms => { for (const m of ms) { if (m.type === 'childList') m.addedNodes.forEach(varre); else if (m.type === 'characterData') texto(m.target); else atributo(m.target, m.attributeName); } });
      olho.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATR }); }
  }
  return { liga, muda, traduz, prepara, moedaLocal: s => { if (s !== simbolo) { simbolo = s; muda(lingua); } }, faltam: () => [...semTraducao], lingua: () => lingua };
});
