# CARTÃO: UltraBarber (dono) e UltraBarber Cliente (busca)
- Endereços: dono https://ultrabarber-oficial.vercel.app/ ; cliente https://ultrabarber-oficial.vercel.app/buscar ; cliente de uma só barbearia: /agendar/NOME
- Código: GitHub isaiasmariano148-eng/UltraBarber, ramo fix/revisao-7.11. Servidor: server.cjs.
- Publicar: enviar ao GitHub pelo computador do Isaías; implantação no projeto Vercel ultrabarber-oficial a partir do GitHub.
- Versão: APP_VERSION em server.cjs, public/sw.js, public/index.html (2 lugares) e ?v= nos arquivos.

## Onde editar
| Parte | Arquivo |
|---|---|
| Entrada, cadastro, código | public/index.html (authView), public/app.js ("Code step"), server.cjs (/api/auth/...) |
| Textos da entrada em 4 idiomas | public/i18n-auto.js (ele TROCA os textos do index.html; mude nos dois) |
| Acesso dos clientes (WhatsApp, e-mail) | public/app.js (openClientAccess), server.cjs (/api/clients/send-access) |
| Página de uma barbearia | public/agendar.* |
| Aplicativo do cliente | public/buscar.*, idiomas em public/buscar-lang.js, mapa em finder.cjs |
| E-mail | mail.cjs (UB_SMTP_USER e UB_SMTP_PASS na Vercel) |
| Planos e pagamento | stripe-plans.cjs |

## Quem é quem
- O primeiro que cadastra a barbearia é o DONO. O código dele (UB-000000) é o de gerente.
- Cliente da barbearia: link e código próprios, só naquela barbearia; trocar o código derruba o antigo.
- Cliente do aplicativo de busca: conta única, todas as barbearias.

## Testes (todos têm de terminar com 0)
`for t in test-*.cjs; do node $t; done` ; test-access.cjs cobre cadastro, aparelho novo, acesso, busca, barbearia adicionada. `--serve` deixa aberto para o navegador.

## Erros já resolvidos
| Sintoma | Causa | Correção |
|---|---|---|
| "Esqueci a senha" do cliente falhava em banco novo | coluna reset_attempts pedida antes de a tabela existir | criar de novo depois da tabela |
| Janelas transparentes no celular | classe "modal" sem estilo | usar "modal modal-box" |
| Texto novo voltava ao antigo | i18n-auto.js sobrescreve | mudar também lá |
| Depois de sair, busca lenta trocava a tela | resposta atrasada | ignorar resposta velha (state.turn) |
| Código sozinho abria conta já confirmada | faltava conferir | recusa com 409 |

| Sessão antiga criava conta vazia com o e-mail velho depois da troca | reconstrução automática da conta | sessão termina se a conta mudou de e-mail |
| "Digite sua senha / Ver" parecia pedir a senha de novo no cadastro | caixa do código aparecia trancada | código já visível no cadastro; senha só para ver depois |

## Ordem do cadastro (não inverter)
1. Nome, e-mail e senha -> "Continuar e verificar e-mail". 2. Código que chegou no e-mail -> abre o aplicativo. 3. "Finalizar cadastro": telefone e nome da barbearia; o código de acesso aparece para guardar.
Google: o Google já confirma o e-mail, vai direto ao passo 3, onde cria a senha (obrigatória). Entrar com Google em aparelho novo também pede o código de acesso (/api/auth/google-code).
Perdeu o e-mail: "Perdi meu e-mail" = telefone cadastrado + código de acesso + código no novo e-mail + senha nova. Os e-mails antigos são avisados. 5 erros por dia.
O e-mail principal não é editável no Perfil (a rota /api/profile/change-email continua no servidor, sem botão).

"Perdi meu e-mail" mostra um passo por vez: pedido, depois código e senha nova.

## Limites conhecidos
- Sem o e-mail configurado, o cadastro entra sem código e o envio por e-mail avisa que está desligado.
- Conferir telefone por SMS é pago: não usar. Google Maps dentro do app exige cartão: usamos OpenStreetMap e um botão para o Google Maps.
- Aviso com o aplicativo fechado: botão "Lembrar no celular" (agenda do aparelho).
