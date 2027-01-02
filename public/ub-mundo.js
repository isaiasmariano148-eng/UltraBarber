/* Liga o UltraBarber ao kit de pais e idioma (kit_app). Moeda do caixa = pais da BARBEARIA (telefone dela). Idioma = de quem olha. */
'use strict';
(() => {
  const N = window.NexusPais, T = window.NexusTelas, lingua = () => window.UBLocale.normLang(localStorage.getItem('ub_lang') || navigator.language);
  let loja = N.PAISES.BR;
  const local = () => lingua() + '-' + N.aparelho().pais;
  window.UBMundo = {
    loja(...telefones) { for (const t of telefones) { const p = N.porTelefone(t); if (p) { loja = p; break; } } T.moedaLocal(loja.moeda === 'BRL' ? '' : this.dinheiro(0).replace(/[\d.,\s]/g, '')); return loja; },
    pais: () => loja, dinheiro: c => N.dinheiro(Number(c || 0), loja.moeda, loja.moeda === 'BRL' ? 'pt-BR' : lingua() + '-' + loja.pais), local,
    diaCurto: (iso, pt) => lingua() === 'pt' ? pt : new Intl.DateTimeFormat(local(), { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' }).format(new Date(iso + 'T00:00Z')),
    dia: iso => /^\d{4}-\d\d-\d\d$/.test(iso) ? new Intl.DateTimeFormat(local(), { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso + 'T00:00Z')) : iso,
    telefone: v => loja.pais === 'BR' && !String(v).trim().startsWith('+') ? null : String(v || '').replace(/[^\d+ ()-]/g, '').slice(0, 20)
  };
  const inicia = () => T.liga(window.UBDicionario || {}, lingua());
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', inicia); else inicia();
})();
