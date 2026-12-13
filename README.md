# UltraBarber Oficial

[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/isaiasmariano148-eng/UltraBarber/badge)](https://scorecard.dev/viewer/?uri=github.com/isaiasmariano148-eng/UltraBarber)
[![CodeQL SAST](https://github.com/isaiasmariano148-eng/UltraBarber/actions/workflows/codeql.yml/badge.svg)](https://github.com/isaiasmariano148-eng/UltraBarber/actions/workflows/codeql.yml)
[![CI & GHCR Package](https://github.com/isaiasmariano148-eng/UltraBarber/actions/workflows/ci-security.yml/badge.svg)](https://github.com/isaiasmariano148-eng/UltraBarber/actions/workflows/ci-security.yml)
![TLS 1.3 + HSTS Preload](https://img.shields.io/badge/HTTPS-TLS_1.3_%2B_HSTS_Preload-059669)
![CSP Grade A+](https://img.shields.io/badge/Security_Headers-Grade_A%2B-10b981)

**Gestão completa, segura e justa para barbearias — 100% funcional, zero dependências externas, Portal QR Exclusivo do Barbeiro, Comanda Multi-Item, 5 Temas e PWA Multiplataforma.**

![UltraBarber Comanda Esmeralda](screenshots/desktop-comanda-esmeralda.png)

## Novidades & Funcionalidades Homologadas (v2.0.0)
- **Comanda / Venda Rápida Multi-Item (1, 2, 3...):** identifique o barbeiro pelo **código particular**, inclua vários cortes/serviços e produtos do estoque na mesma venda, aceite **cliente cadastrado ou avulso (`Cliente 01`)**, marque **Pago** (Pix, Cartão, Dinheiro, Outros) ou **Pendente (fiado)** e gere **Pix QR + Copia e Cola** direto na cadeira.
- **Portal Exclusivo do Barbeiro (`/barber`) via QR Code + Senha Própria:**
  - Barbeiro acompanha vendas e comissões em **tempo real (somente leitura)** sem poder adulterar nada.
  - **Baixa de Comissão com QR Code Temporário (3 minutos):** barbeiro escolhe recebimento **Total ou Parcial**, confirma com sua senha, gera QR + código 6 dígitos; dono confirma e o **comprovante imutável (SHA-256)** fica salvo para ambos.
- **Soft-Delete Imutável & Senha Mestra:** desativar barbeiro, excluir produto ou alterar caixa exige **Senha Mestra** e registra no **Audit Log**. Histórico e comissões de barbeiros desativados **nunca são apagados** e podem ser impressos a qualquer momento.
- **Identidade Visual Própria:** faça upload da **Logo da Barbearia** (com borda dourada), destaque o nome da barbearia e alterne entre **5 temas**: *Barbearia Gold*, *Esmeralda Fosca*, *Noite Nexus*, *Mogno Clássico* e *Daylight Claro*.
- **Estoque com Código de Barras / QR Code:** cadastro, busca instantânea por código, edição e baixa automática na comanda.
- **15 Dias Grátis Completos + Planos Transparentes + Empresas Modular:** após 15 dias migra automaticamente para o **Free** sem perda de dados; planos **Pro**, **Equipe** e **Empresas Modular** (2 a 10+ barbearias + barbeiros extras sob medida).

## Download & Instalação

- **Windows (Portátil sem janela preta):** Baixe `UltraBarber-v2.0.0-win-portable.zip` em [Releases](../../releases) e abra `UltraBarber-Iniciar.vbs`.
- **Android / iOS / Web (PWA):** Instale direto pelo navegador (`manifest.webmanifest` + `sw.js`).
- **Linux / macOS / Cloud:** `node server.cjs` (Node.js 22+) ou `docker build -t ultrabarber:2.0.0 . && docker run -p 18790:18790 ultrabarber:2.0.0`.

<details>
<summary>Evidências de Testes &amp; Segurança (v2.0.0)</summary>

- `npm test` — `13/13 PASS` (CSP, anti-CSRF `403`, Portal QR do Barbeiro, baixa de comissão 3 min com comprovante SHA-256, Senha Mestra, soft-delete imutável, comanda multi-item, barcode estoque, Pix EMV CRC16, anti-fraude HMAC e LGPD JSON).
- `npm run test:e2e` — Playwright em Chrome real (`Desktop 1280x800` + `Mobile 390x844` + `Portal do Barbeiro /barber`), `0` erros de console, `0` overflow horizontal.

</details>

---
Desenvolvido no ecossistema **Nexus IA by BeFree** · Autor: **Isaias Mariano**.
