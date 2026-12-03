# UltraBarber v3.0.0 — Kit Completo de Publicação Google Play Console (Copiar & Colar)

- **Conta Google Play:** `isaiasmariano148@gmail.com` (Console ID `8371407236281221288`)
- **URL HTTPS de Produção (LIVE):** `https://ultrabarber-oficial.vercel.app`
- **Pacote `.aab` Assinado Pronto para Upload (v3.0.0, versionCode 2, `startUrl: /?twa=1`):** `D:\RadarNexus\Products\ultra-barber\android-twa\UltraBarber-v3.0.0-playstore-signed.aab`
- **Artes Oficiais da Loja (100% no padrão Google Play):**
  - Ícone 512×512: `D:\RadarNexus\Products\ultra-barber\playstore-assets\store-icon-512x512.png`
  - Gráfico de Recurso 1024×500: `D:\RadarNexus\Products\ultra-barber\playstore-assets\feature-graphic-1024x500.png`
  - Captura Mobile 1 (1080×1920): `D:\RadarNexus\Products\ultra-barber\playstore-assets\phone-screenshot-1-1080x1920.png`
  - Captura Mobile 2 (1080×1920): `D:\RadarNexus\Products\ultra-barber\playstore-assets\phone-screenshot-2-1080x1920.png`
- **Keystore Oficial (Backup obrigatório):** `D:\RadarNexus\ops\secrets\android\ultrabarber-upload.keystore`
- **SHA-256 Upload Key:** `48:D6:B8:DD:D9:85:2E:5A:B4:E2:26:C4:5E:37:0A:8A:83:A3:7A:FC:DC:7B:BC:1A:E6:B4:7D:2E:B9:EC:43:5D`

---

## 1. Ficha da Loja (Copiar & Colar)
- **Nome do app (máx. 30 caracteres):**
  `UltraBarber: Gestão Barbearia`
- **Descrição curta (máx. 80 caracteres):**
  `Comanda rápida, agenda, comissões, estoque, fidelidade e Pix para barbearias.`
- **Descrição completa:**
  > O **UltraBarber** é o sistema completo, rápido e moderno criado para donos de barbearias, sócios e barbeiros controlarem tudo na palma da mão.
  >
  > **Principais recursos:**
  > - **Comanda & Venda na Cadeira:** adicione vários serviços e produtos, aplique descontos, divida em 2 formas de pagamento ou registre fiado com lembrete via WhatsApp.
  > - **Agenda Inteligente:** calendário mensal visual (dias livres, ocupados e folgas), bloqueio de horários e detecção automática de conflitos.
  > - **Pix Oficial (QR Code + Copia e Cola):** gere cobranças Pix padrão Banco Central usando a chave da sua barbearia, sem taxas de intermediários.
  > - **Caixa & Comissões Automáticas:** controle entradas, saídas, saldo a receber de cada barbeiro e Portal QR exclusivo para a equipe acompanhar comissões.
  > - **Clientes & Fidelidade:** histórico de cortes, insígnias automáticas de fidelidade e mensagens de aniversário em 1 clique.
  > - **Estoque Inteligente:** cadastro com código de barras, preço de custo, cálculo automático de margem de lucro e alerta de estoque mínimo.
  > - **Sócios & Gerentes:** crie acessos com login e senha próprios e escolha exatamente quais áreas cada gerente pode acessar.
  > - **Atualizações Gratuitas e Automáticas.**
- **Categoria:** `Negócios` (ou `Produtividade`)
- **E-mail de contato:** `isaiasmariano148@gmail.com`
- **Site:** `https://ultrabarber-oficial.vercel.app`
- **Política de Privacidade:** `https://ultrabarber-oficial.vercel.app/privacidade.html`

---

## 2. Conteúdo do App (Respostas Exatas para Aprovação Rápida)
1. **Política de Privacidade:** `https://ultrabarber-oficial.vercel.app/privacidade.html`
2. **Anúncios:** `Não, meu app não contém anúncios.`
3. **Acesso ao app:** `Todas ou algumas funcionalidades são restritas` → Clique em **Adicionar instruções**:
   - Nome: `Conta Demo Revisão Google`
   - Instruções: `O app permite criar uma conta gratuita em 10 segundos clicando em "Criar Barbearia (15d Grátis)" com qualquer e-mail e senha de 6+ caracteres, liberando imediatamente todas as telas.`
4. **Classificação indicativa (IARC):** Responder **Não** para violência, conteúdo sexual, linguagem imprópria, drogas, jogos de azar → Resultado: **Livre (L)**.
5. **Público-alvo:** `18 anos ou mais` (aplicativo de gestão comercial para barbearias).
6. **App de notícias / COVID / Governo / Saúde:** `Não`.
7. **Segurança de dados (Data Safety):**
   - Coleta ou compartilha dados? **Sim** (apenas coleta para funcionamento do app; **NÃO** compartilha com terceiros).
   - Dados criptografados em trânsito? **Sim** (HTTPS/TLS).
   - Usuário pode solicitar exclusão de dados/conta? **Sim** (`https://ultrabarber-oficial.vercel.app/privacidade.html`).
   - Tipos coletados: `Nome`, `Endereço de e-mail`, `Número de telefone` (finalidade: Funcionalidade do app e Gerenciamento de conta; opcional/obrigatório conforme cadastro).

---

## 3. Notas da Versão (Teste Fechado)
`Lançamento UltraBarber v2.9.0: comanda rápida, agenda mensal, Pix QR Code oficial, caixa e comissões, estoque com margem de lucro, fidelidade com insígnias e cadastro de sócios/gerentes.`

---

## 4. Passo Final Após Subir o `.aab`
1. No Google Play Console, vá em **Testar e lançar → Teste → Teste fechado → Criar nova versão**.
2. Faça upload do arquivo `D:\RadarNexus\Products\ultra-barber\android-twa\UltraBarber-v2.8.0-playstore-signed.aab`.
3. Em **Testadores**, crie a lista `Testadores Nexus` com **12 ou mais e-mails** (você poderá reaproveitar esta mesma lista em todos os seus futuros apps!).
4. Em **Testar e lançar → Configuração → Integridade do app → Assinatura de apps**, copie o código **SHA-256** gerado pelo Google e envie no chat para adicionarmos em `TWA_SHA256_FINGERPRINTS` na Vercel (isso faz o app abrir 100% em tela cheia sem barra do navegador).
