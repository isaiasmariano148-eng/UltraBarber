# UltraBarber v2.8.0 — Pacote Oficial de Publicação & Teste Fechado (Google Play)

- **Conta Google Play:** `isaiasmariano148@gmail.com`
- **Package ID (Application ID):** `br.com.nexus.ultrabarber.twa`
- **URL HTTPS Oficial de Produção (GRATUITA, JÁ NO AR):** `https://ultrabarber-oficial.vercel.app`
- **Verificação TWA (`assetlinks.json`):** `https://ultrabarber-oficial.vercel.app/.well-known/assetlinks.json` ✅ ATIVO
- **Manifesto PWA:** `https://ultrabarber-oficial.vercel.app/manifest.webmanifest` ✅ ATIVO
- **Política de Privacidade:** `https://ultrabarber-oficial.vercel.app/privacidade.html` ✅ ATIVO
- **Termos de Uso:** `https://ultrabarber-oficial.vercel.app/termos.html` ✅ ATIVO
- **Modo Desktop do Dono em Produção:** `ULTRABARBER_OWNER_DESKTOP=0` (`POST /api/auth/owner-desktop` retorna `403` ✅)

---

## 1. Keystore Oficial Android (Já Criada com Segurança em Drive D)
- **Arquivo:** `D:\RadarNexus\ops\secrets\android\ultrabarber-upload.keystore` (fora do Git)
- **Credenciais salvas localmente:** `D:\RadarNexus\ops\secrets\android\ultrabarber-keystore-info.txt`
- **Alias:** `ultrabarber`
- **SHA-256 Fingerprint (Upload Key):**
  `48:D6:B8:DD:D9:85:2E:5A:B4:E2:26:C4:5E:37:0A:8A:83:A3:7A:FC:DC:7B:BC:1A:E6:B4:7D:2E:B9:EC:43:5D`
- **Atenção:** Após subir o primeiro `.aab` no Google Play Console, o Google cria a **Chave de Assinatura do App (Play App Signing)** em *Configuração → Integridade do app → Assinatura de apps*. Basta copiar o SHA-256 dela e adicionar na variável de ambiente `TWA_SHA256_FINGERPRINTS` do projeto `ultrabarber-oficial` na Vercel (separado por vírgula) para o app abrir em tela cheia sem barra de endereço do Chrome.

---

## 2. Sobre Vários Apps no Mesmo Lugar & Reaproveitamento de Testadores
- **Hospedagem:** Todos os seus aplicativos Nexus podem ficar organizados juntos no mesmo painel gratuito da Vercel (`ultrabarber-oficial.vercel.app`, `igreja-master-oficial.vercel.app`, `radar-nexus-oficial.vercel.app`, etc.), cada um com seu HTTPS gratuito e isolado.
- **Google Play Store:** Cada app precisa ter seu próprio `packageId` (`br.com.nexus.ultrabarber.twa`, `br.com.nexus.ultragestao.twa`, etc.), **mas você PODE criar UMA ÚNICA lista de e-mails de testadores (12+ pessoas)** no Google Play Console e reutilizar essa mesma lista em todos os seus apps no Teste Fechado de 14 dias!

---

## 3. Sobre Google OAuth e Pix Automático (Não Travam o Teste Fechado!)
- **Pix Automático (Webhook Bancário):** Serve apenas para um banco/gateway (Mercado Pago, Asaas, Efí) avisar automaticamente quando um pagamento caiu. **Não é obrigatório agora:** o UltraBarber já gera **QR Code Pix oficial do Banco Central + Copia e Cola** 100% gratuito com a chave Pix de cada barbearia.
- **Login com Google (Google OAuth Client ID):** O login por **E-mail + Senha + Recuperação** já está 100% operacional em produção e atende integralmente a aprovação da Google Play. O botão "Entrar com Google" pode ser ativado depois em 2 minutos no Google Cloud Console sem precisar republicar o `.aab`.

---

## 4. Passo a Passo Final no Google Play Console (`isaiasmariano148@gmail.com`)
1. Acesse `https://play.google.com/console` → **Criar app** → Nome: **UltraBarber — Gestão de Barbearia** → Português (Brasil) → App → Gratuito.
2. Em **Testar e lançar → Teste → Teste fechado**:
   - Crie uma lista de e-mails com **12 ou mais testadores** (salve o nome da lista como `Testadores Nexus` para reutilizar nos próximos apps).
   - Faça upload do arquivo **`app-release-bundle.aab`** gerado em `D:\RadarNexus\Products\ultra-barber\android-twa\`.
3. Preencha **Política de Privacidade** com `https://ultrabarber-oficial.vercel.app/privacidade.html` e **Segurança de dados** (coleta: nome, e-mail, dados de barbearia criptografados em trânsito via HTTPS; sem venda de dados a terceiros).
4. Envie para revisão do Teste Fechado e mantenha os 12 testadores ativos por **14 dias corridos** para liberar o botão **Produção**.
