# UltraBarber v2.8.0 — Pacote de Homologação & Publicação Google Play Console

**Conta Google Play:** `isaiasmariano148@gmail.com`  
**Package Name Android (TWA):** `br.com.nexus.ultrabarber.twa`  
**Distinção obrigatória:**
- **Desktop do Dono (teste local):** `ULTRABARBER_OWNER_DESKTOP=1` (libera `PRO MASTER` sem senha).
- **Build de Produção / Clientes (Google Play & Web):** `ULTRABARBER_OWNER_DESKTOP=0` (exige login, Google OAuth, PINs separados de Caixa/Barbeiros, licença 15 dias grátis + planos pagos).

---

## 1. Requisitos Burocráticos & Técnicos Google Play Console (2026)

1. **Hospedagem HTTPS Pública Obrigatória:**
   - Publicar `D:\RadarNexus\Products\ultra-barber` em domínio HTTPS próprio (ex.: `https://ultrabarber.radarnexus.com.br` via Railway/Render/Cloudflare Tunnel) com banco persistente + backup automático.
   - Atualizar `/.well-known/assetlinks.json` em `server.cjs` com o **SHA-256 real** da chave de assinatura do Play App Signing.
2. **Empacotamento Android `.aab` (Trusted Web Activity — Bubblewrap):**
   - `npx @bubblewrap/cli init --manifest https://<seu-dominio>/manifest.webmanifest`
   - `npx @bubblewrap/cli build` → gera `app-release-bundle.aab` assinado para upload na faixa **Teste Fechado (Closed Testing)**.
3. **Regra Google Play para Contas Pessoais (12 Testadores por 14 dias):**
   - Criar lista de **Teste Fechado** com no mínimo **12 testadores reais** (barbeiros e clientes piloto) ativos por **14 dias contínuos** antes de liberar produção aberta.
4. **Documentos & Ficha da Loja já prontos no projeto:**
   - Política de Privacidade (LGPD): `/privacidade.html`
   - Termos de Uso: `/termos.html`
   - Ícone 512×512 PNG: `/icon-512.png`
   - Screenshots desktop e mobile já gerados em `D:\RadarNexus\Products\ultra-barber\screenshots\`
   - Formulário **Segurança dos Dados (Data Safety):** declarar coleta de Nome, E-mail, Telefone (para agendamentos/WhatsApp), criptografia em trânsito (HTTPS) e exclusão sob solicitação.
5. **Fluxo de Convite & Acesso do Barbeiro (Google Sign-In + Código 1º Acesso):**
   - Dono cadastra o barbeiro com e-mail e gera o link/QR de convite (com botão de baixar o app + código de 1º acesso).
   - No 1º acesso no app, o barbeiro entra com sua conta Google/e-mail + código de autorização; após validado, os próximos acessos são automáticos na conta dele.

---

## 2. O que falta para subir na faixa de Teste Fechado (requer sua autorização final)
1. Confirmar o **domínio HTTPS de produção** (Railway / Render / Cloudflare) onde o backend `server.cjs` ficará hospedado 24/7.
2. Configurar as credenciais de produção (**Google OAuth Client ID** + **PSP Pix webhook** para liberação automática de plano).
3. Gerar o `.aab` assinado com Bubblewrap e subir na faixa **Teste Fechado** da conta `isaiasmariano148@gmail.com`.
