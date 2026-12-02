# UltraBarber v1.0.0 — Distribuição Multiplataforma

O **UltraBarber** foi arquitetado em **Node.js nativo zero-dependências (`node:http` + `node:sqlite` WAL) + PWA instalável**, permitindo distribuição imediata em todas as plataformas principais:

## 1. Windows (Desktop Portátil — Sem Janela Preta)
- Baixe `UltraBarber-v1.0.0-win-portable.zip` em **GitHub Releases**.
- Extraia em qualquer pasta e dê duplo clique em **`UltraBarber-Iniciar.vbs`**.
- O servidor inicia em segundo plano sem abrir janela preta do console e abre automaticamente em `http://127.0.0.1:18790`.
- Requisito: Node.js 22+.

## 2. Web / PWA (Android, iOS, Windows, macOS, Linux)
- O app inclui `/manifest.webmanifest`, `/sw.js` (Service Worker offline-first) e ícones oficiais (`icon-192.png` e `icon-512.png`).
- **Android (Chrome):** Abra a URL do UltraBarber → toque em **Instalar App** (ou menu `⋮` → *Adicionar à tela inicial*).
- **iOS (Safari):** Abra a URL → toque em **Compartilhar** → *Adicionar à Tela de Início*.
- **Windows / macOS / Linux (Chrome/Edge):** Clique no botão **⬇ Instalar App** no topo ou no ícone da barra de endereço.

## 3. Android Play Store (TWA — Trusted Web Activity)
- O endpoint `/.well-known/assetlinks.json` já está pronto no `server.cjs`.
- Após publicar o UltraBarber em HTTPS (Render, Railway, Fly.io ou VPS com Docker), gere o `.aab` assinado com `@bubblewrap/cli`:
  ```bash
  npx @bubblewrap/cli init --manifest https://SEU_DOMINIO/manifest.webmanifest
  npx @bubblewrap/cli build
  ```
- Atualize o `sha256_cert_fingerprints` em `server.cjs` com o fingerprint do Google Play App Signing e envie o `.aab` ao Google Play Console.

## 4. Linux / macOS / Cloud (Docker ou Node.js direto)
```bash
# Direto com Node.js 22+
PORT=18790 HOST=0.0.0.0 node server.cjs

# Ou via Docker
docker build -t ultrabarber:1.0.0 .
docker run -d -p 18790:18790 -v ultrabarber_data:/app ultrabarber:1.0.0
```
