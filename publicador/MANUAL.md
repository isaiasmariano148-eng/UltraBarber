# Publicador Nexus: regra e caminho
Funciona sem IA. Qualquer agente, pessoa ou tarefa diária usa os mesmos comandos.

## Regra
Passou em tudo, publica sem perguntar. Falhou em algo, não publica. Falhou depois de publicar, volta sozinho à versão anterior.
Para e espera o dono somente quando muda: preço, cobrança, licença, texto de privacidade ou termos, permissões (`vercel.json`), a própria automação, ou quando um arquivo de banco apaga dados.
Quando o dono autoriza: `python3 publicador/publica.py aceitar ultrabarber "quem autorizou, quando e o quê"`. Agente nenhum registra autorização que o dono não deu.

## Caminho de uma correção
1. `publica.py buscar <palavra do erro>`: talvez já tenha solução guardada.
2. Comparar a tela com aplicativos parecidos que já funcionam (só telas públicas, sem copiar código).
3. Repetir o erro, corrigir a causa e escrever um teste que falhava antes.
4. Subir a versão em `server.cjs`, `public/index.html` e `public/sw.js`.
5. Gravar e enviar ao GitHub. O GitHub testa tudo e publica.
6. `publica.py licao "sintoma" "causa" "correção" "teste" ultrabarber` e a mesma lição em `licoes.json`.

## O que ele confere
Segredos e arquivos proibidos; itens sensíveis; todos os testes do servidor; cada tela num celular simulado; se o código testado é o mesmo do GitHub; e, no site oficial, versão, páginas, arquivos internos fechados e telas.

## O que ele não faz
Não inventa correções: isso é trabalho de uma IA ou pessoa. Não desfaz mudança de banco; por isso mudança de banco só acrescenta.
Não prova conta Google real, entrega de e-mail, câmera nem cartão real.

## Chave
A publicação usa `VERCEL_TOKEN`, guardada só nos segredos do GitHub ou na variável do computador. Nunca em arquivo ou conversa.

## Colocar outro aplicativo
Acrescente em `aplicativos.json`, com `"ativo": false`, até os testes passarem nele. Prove o publicador com `python3 publicador/autoteste.py`.
