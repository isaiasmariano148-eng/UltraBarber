# UltraBarber v1.0.0

**Gestão completa, rápida e justa para barbearias — 100% funcional, zero dependências externas, PWA instalável em Android, iOS, Windows, macOS e Linux.**

![UltraBarber Desktop](screenshots/desktop-agenda.png)

## Funcionalidades Prontas e Homologadas
- **Agenda Anti-Conflito por Barbeiro:** bloqueia automaticamente sobreposição de horários e respeita folgas/intervalos cadastrados.
- **Conclusão Atômica em 1 Clique:** ao marcar um atendimento como concluído, o sistema lança automaticamente no Caixa, calcula a comissão exata do barbeiro e soma `+1` ponto no Cartão Fidelidade do cliente.
- **Lembrete WhatsApp em 1 Clique:** abre o WhatsApp já preenchido com nome, serviço, barbeiro e horário.
- **Pix Copia e Cola (EMV Bacen CRC16-CCITT):** gere cobranças Pix na cadeira usando a chave da própria barbearia.
- **Cartão Fidelidade & Estoque Inteligente:** alerta automático de estoque mínimo, bloqueio contra estoque negativo e resgate de corte grátis.
- **Segurança & LGPD:** `scrypt` + salt aleatório, cookies `HttpOnly; SameSite=Strict`, anti-CSRF, CSP estrito, isolamento multi-tenant e exportação JSON LGPD em 1 clique.

## Download & Execução Rápida

- **Windows (Portátil):** Baixe `UltraBarber-v1.0.0-win-portable.zip` na aba [Releases](../../releases) e abra `UltraBarber-Iniciar.vbs` (sem janela preta).
- **Linux / macOS / Servidor:** `node server.cjs` (Node.js 22+) ou `docker build -t ultrabarber . && docker run -p 18790:18790 ultrabarber`.
- **Android / iOS (PWA):** Acesse pelo navegador e clique em **Instalar App** (detalhes em [MULTIPLATFORM_DISTRIBUTION.md](MULTIPLATFORM_DISTRIBUTION.md)).

<details>
<summary>Verificações Automatizadas &amp; Planos</summary>

- `npm test` — 12/12 testes de API, segurança, anti-CSRF, multi-tenant, conflito de agenda, comissões, estoque e CRC16 Pix EMV.
- `npm run test:e2e` — Playwright real em Google Chrome (Desktop `1280x800` + Mobile `390x844`, 0 erros de console, 0 overflow horizontal).
- **Planos Transparentes:** Free Autônomo (R$ 0 permanente para 1 barbeiro) · Pro Barbearia (R$ 29,90/mês) · Equipe Master (R$ 59,90/mês) — com garantia de downgrade automático para o Free sem perda de dados.

</details>

---
Desenvolvido no ecossistema **Nexus IA by BeFree** · Autor: **Isaias Mariano**.
