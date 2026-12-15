# Integração local do portal com o SC9

O coletor usa a biblioteca original [API Anything 0.7.0](https://github.com/goodnight000/api-anything). Ele abre um Chrome próprio, no qual você faz login normalmente. A cada 100 segundos, `call('implacil-estoque', 'painel')` consulta `GET https://equipe.implacilosstem.com.br/api/estoque/painel` e envia o JSON para `POST /api/portal/ingest` no SC9. Somente dados de filial 01/armazém 01, sem filtro de transportadora ou data histórica, são aceitos.

`api-anything-source.js` registra uma operação local baseada na URL e na resposta observadas. `fetchImpl` usa o contexto autenticado do Playwright e converte a resposta para o formato esperado pela biblioteca. Cookies permanecem nesse contexto, sem valores no código ou na operação. A execução usa `callOnly: true`, `allowWrites: false`, `maxTier: 1`, sem catálogo, publicação ou telemetria. O motor classifica as respostas; `ok: false` nunca é tratado como coleta válida, mesmo com HTTP 200. O prazo de `retryAfterMs` é respeitado.

## Executar no Windows

Requer Node.js 22.13+, Google Chrome instalado e acesso ao registro npm. Não precisa baixar Chromium separado: usa `playwright-core` com o Chrome instalado. O estado privado do motor fica em `.api-anything`, ignorado no Git.

1. Abra PowerShell na pasta do projeto.
2. Execute `./configurar-coletor.ps1 -AutoStart`. Instala dependências, pede uma senha para o SC9 local e configura início ao fazer logon no Windows. Sem `-AutoStart`, a inicialização é manual.
3. Execute `./iniciar-coletor.ps1`.
4. Faça login/MFA na janela própria do Chrome. Deixe a janela aberta.
5. Acesse `http://127.0.0.1:3000` e entre com a senha definida. Abra o dashboard. Confirme a faixa com a fonte e a última leitura.

Os scripts respeitam a política de execução do Windows. Caso sejam bloqueados pela política corporativa, use os comandos Node manualmente ou solicite a execução aprovada ao responsável pelo ambiente; não é necessário desativar as proteções.

As credenciais de integração ficam cifradas com DPAPI do seu usuário Windows em `.collector-config.json`. O perfil do Chrome guarda a sessão local em `.portal-profile`; ambos estão ignorados no Git. Não compartilhe esses arquivos. Não há senha do portal no código nem transferência dos cookies para o SC9.

## Sem os scripts

### Instalação offline

O workflow Windows instala as dependências e testa a biblioteca original e o listener HTTP. O pacote da execução validada está em https://github.com/Wtvitin/sc9-control/actions/runs/49543664742/artifacts/16881596102 (artefatos expiram após três dias). Baixe o ZIP e execute `./configurar-coletor.ps1 -DependenciesArchive 'CAMINHO_DO_ZIP' -AutoStart`. O instalador verifica o SHA-256 do artefato, extrai as dependências e verifica os imports sem acessar o npm.

Em 15/12, a execução acima passou nos 24 testes, sem testes ignorados. A correção posterior de preservação de respostas grandes também foi enviada à execução Windows. A validação com o portal autenticado continua dependendo de uma sessão local válida.

No terminal do servidor, configure `PORTAL_INGEST_TOKEN` (segredo aleatório de pelo menos 32 caracteres), `APP_PASSWORD` e `SESSION_SECRET` e execute `node server.js`. Em outro terminal, configure o mesmo `PORTAL_INGEST_TOKEN`, `SC9_URL=http://127.0.0.1:3000` e execute `node collector.js`. Não coloque segredos em commits.

Para usar o SC9 hospedado, publique as alterações revisadas e configure o mesmo token no ambiente do servidor e no coletor. O envio exige HTTPS para destinos externos. Este trabalho não publicou alterações no servidor hospedado.

## O que é atualizado

- Dashboard operacional: pedidos presentes no retorno atual do portal, transportadoras, marcos e volumes.
- Leitura do portal e recebimento são horários distintos. Falha de coleta, sessão expirada ou leitura com mais de cinco minutos ficam sinalizadas, inclusive no modo TV.
- Importações originais, valores de faturamento, detalhes de produtos/lotes, usuários e bipagens ficam preservados. As demais abas continuam usando essas fontes; esta integração não substitui todo o modelo de dados do SC9.
- O número `etapa` do portal é guardado para diagnóstico; a classificação usa os marcos explícitos, sem adivinhar sua enumeração. Conferência aproximada e atendimento parcial são preservados.
- Histórico diário não recebe novas métricas a partir de uma coleta marcada desatualizada.

## Funcionamento contínuo e login

Rede ou destino indisponível: tenta novamente no próximo ciclo, sem apagar a última coleta. Ao detectar 401, tenta o fluxo normal de login no máximo uma vez por dez minutos, se não houver formulário de login em andamento. O SSO pode reaproveitar a sessão do provedor. Quando o portal exigir senha/MFA, é necessário concluir o login; a integração não contorna essa regra. 403 é tratado como acesso negado.

O computador e a sessão Windows precisam continuar ativos. A tarefa inicia após logon e pode reiniciar o processo em caso de falha; não funciona com o computador desligado. Fechar a janela do coletor encerra o processo.

## Testes

`node --test *.test.cjs` executa regressão dos filtros existentes, normalização, falhas, sessão, proteção e ciclo do coletor. O teste do listener percorre autenticação, ingestão, dashboard e reinício em processos isolados por IPC, sem sockets externos. Os testes do adaptador usam um motor simulado para verificar seu contrato; um teste adicional usa a biblioteca original e só executa quando ela estiver instalada. A amostra real enviada pelo usuário foi validada localmente: 27 pedidos e 7 transportadoras. Ela permanece em `data/`, fora do Git.

Neste ambiente, o download das dependências falhou com ENOTFOUND no npm e a conexão ao listener por socket foi recusada com EACCES. Resultado: 22 testes passaram; 1 teste da biblioteca original não executou por dependência ausente. Portanto testes do listener por IPC e da amostra não comprovam coleta autenticada contínua via Playwright ou execução do motor original. Após instalar, rode novamente a suíte e valide duas coletas consecutivas no console, comparando o dashboard com o painel antes de publicar.

## Desligar e voltar à fonte importada

Pare o coletor e remova `PORTAL_INGEST_TOKEN` do servidor; reinicie o SC9. As importações e bipagens continuam disponíveis. Para remover apenas a inicialização automática, use `Unregister-ScheduledTask -TaskName 'SC9 Portal Collector'` no seu Windows. Não é preciso apagar dados.
