# Continuidade da integração Master Agenda Comercial, MAJU e BotConversa

Data local da execução: 20/12/2026. Ambiente de desenvolvimento local.

## 1. Estado inicial

Branch feature/maju-mcp-integration, HEAD ec02b13. Último release conhecido, por histórico local, 129dd21. O estado remoto ou a Vercel não foram consultados. O trabalho manual tinha oito arquivos modificados e quatro arquivos novos não rastreados. A suíte inicial executou 177 testes com zero falhas.

## 2. Alterações manuais preservadas

Commits 6889b86, 2aba45f, 3003d62 e ec02b13 continuam no histórico original. As migrations 023 e 024, a fundação da área Meus Leads, os testes e as mudanças locais nas migrations 025 a 027 foram reaproveitados. Não houve reset, restauração indiscriminada nem publicação.

## 3. Problemas que a inspeção confirmou

- A Central mantinha o último resultado em caso de erro, sem atualização periódica segura.
- Meus Leads tinha atualização periódica, mas não abrangia a restauração de páginas pelo navegador da mesma maneira.
- A confirmação de uma ação podia continuar aberta após invalidar a consulta que apresentou o registro.
- O detalhe e as projeções antigas consultavam classificações locais sem histórico verificado; um retorno ao Comercial podia reexpor eventos sem comprovação comercial.
- A atribuição local registrava apenas o evento bruto; faltava a captura atômica no histórico verificado.
- A função de leitura das partes comerciais dependia de uma política que aceitava outras fontes aprovadas.
- O teste PostgreSQL antigo esperava a exposição de registros da companhia fictícia 903. Essa expectativa deixou de ser compatível com o escopo aprovado de 210917.
- As alterações de metadados comerciais também precisam invalidar a confirmação de escopo.

## 4. Correções realizadas

- Atualização compartilhada por Central, detalhes ativo e histórico e Meus Leads. Intervalo 30 s, limite 10 s, cancelamento, resultado atual identificado por token transitório, invalidado durante qualquer nova consulta, falha ou suspensão. O estado anterior é retirado da interface.
- Ações locais continuam versionadas e idempotentes. A confirmação depende do resultado atual; o servidor bloqueia perfil, sessão, demanda, integração e vínculo conforme a transação e revalida a validade após a espera.
- Consultas antigas e filtros usam somente a companhia 210917 e fatos do histórico verificado, além da RLS de filas ativas.
- A classificação local é gravada juntamente com seu snapshot de histórico na mesma transação. Eventos verificados e snapshots ficam protegidos contra UPDATE, DELETE e truncamento do histórico. A inserção de snapshot deve corresponder ao evento de origem.
- A alteração de campos comerciais ou identificadores invalida o escopo confirmado.
- Os serviços retornam somente as colunas aprovadas. Respostas de erro também usam cache privado no-store. Os rótulos de segmentos e serviços foram apresentados em português.
- O gravador simulado exige evidência independente de setor, demanda, companhia, observação recente e responsável vinculado. Não grava informação recebida depois de uma transferência para outro setor. Atribuição apenas observada não recebe horário original ou autor inventado.

## 5. Arquivos trabalhados nesta execução

| Área | Arquivos |
|---|---|
| Atualização e telas | lib/lead-refresh.ts, components/master/use-lead-request.ts, components/master/lead-center.tsx, components/master/lead-overview.tsx, components/master/seller-leads.tsx |
| API e consultas | app/api/[...path]/route.ts, lib/server/commercial-leads.ts |
| Histórico de laboratório | lib/server/simulated-commercial-history.ts |
| Banco | db/migrations/028_commercial_history_guard.sql |
| Testes | tests/lead-refresh.test.ts, tests/commercial-leads-operational.test.ts, tests/commercial-leads.test.ts, scripts/homologate-postgres.ts |
| Prévia/documentação | scripts/review-commercial-leads.ts, docs/commercial-lead-center.md, este relatório |

As demais modificações anteriores continuam no estado local, inclusive lib/commercial-leads.ts, tests/fixtures/commercial-leads.ts, tests/seller-lead-access.test.ts e tests/special-access.test.ts.

## 6. Migrations

| Migration | Situação |
|---|---|
| 023 seller_lead_access | Preservada, commit manual |
| 024 commercial_scope_guard | Preservada, commit manual; a 028 amplia a invalidação |
| 025 supervisor_commercial_scope | Preservada, local |
| 026 commercial_history | Preservada, local |
| 027 commercial_integration_status | Preservada, local |
| 028 commercial_history_guard | Nova, local. Escopo de fonte, proteção de evento e histórico, captura transacional local e invalidação de mudanças dos dados |

Todas as migrations foram ensaiadas com dados fictícios. A nova migration não faz backfill. Eventos antigos sem prova comercial ficam fora das projeções, mesmo se a demanda retornar ao Comercial.

## 7. Funcionalidades concluídas localmente

Central de Leads, Meus Leads, atualização automática, consulta individual de histórico preservado, controles de escopo e acesso, ações de atendimento próprio e retorno à fila local, indicação dos oito estados da integração e ensaio da escrita verificada em ambiente de laboratório.

A integração continua somente como fundação local. Não há consumidor automático da fonte externa neste trabalho.

## 8. Testes do ciclo comercial

| Cenário exigido | Cobertura |
|---|---|
| 1–5 Entrada, supervisão, distribuição, redistribuição, devolução | Simulação transacional e verificações de leitura restrita. |
| 6 Atendimento próprio | Ação real da aplicação em banco fictício, concorrência, idempotência e histórico protegido. |
| 7–12 Saída do Comercial, remoção das filas, preservação histórica, bloqueio de outros setores, retorno e nova confirmação | Simulação transacional e testes SQL de RLS, com tentativa de leitura de evento legado não verificado. |
| 13–16 Encerramento, reabertura, responsável desconhecido e setor desconhecido | Simulação; histórico continua acessível somente à supervisão autorizada. |
| 17–19 Vencimento, substituição de vínculo e sessão revogada | Suíte de segurança de vendedor e supervisão; bloqueio concorrente de vínculo também ensaiado em PostgreSQL. |
| 20–22 Respostas concorrentes, duplicação de eventos e desativação por segurança | Testes do controlador, reconciliação, chaves únicas, ações idempotentes e RLS por estado. |

Testes novos incluídos: três de atualização e restauração de página, dois de estados da integração e ciclo comercial completo. A suíte cobre também integração de autorização e cofre com dados fictícios. A evidência da operação comercial real ainda depende de homologação do BotConversa.

## 9–11. Comandos de verificação

Os resultados finais dos comandos são registrados na seção de conclusão abaixo.

## 12. Validação visual

Prévia Next.js em 127.0.0.1:3101 com banco PGlite novo, somente dados fictícios e página marcada como demonstração. Observado no desktop em 1440 × 900 e mobile em 390 × 844:

- Visão geral: 9 demandas recebidas, 2 distribuídas, 3 encaminhamentos, 1 redistribuição, 1 devolução, 1 encerramento confirmado, três pendentes e uma em atendimento próprio no início.
- Pendências: três registros elegíveis, detalhe Projeto Lume e tela de confirmação. A ação Assumir foi feita apenas no registro fictício e apareceu na aba Atendimento próprio e no histórico com autor e horário.
- Distribuídos: dois registros, um detectado e um confirmado pela origem.
- Histórico: abertura da janela individual de Projeto Lume e da demanda fictícia encerrada Projeto Horizonte. A consulta histórica não oferecia ação de classificação e exibia somente o snapshot comercial.
- Meus Leads: vendedor fictício viu exclusivamente Projeto Verde, em desktop e mobile. O navegador foi colocado offline temporariamente no escopo da prévia, retirando o registro e exibindo “Sem conexão. Os dados foram ocultados.” Na reconexão, a observação já havia vencido e o total passou a zero.
- A sessão da supervisão foi encerrada e o vendedor autenticado normalmente. Sessões inválidas e revogadas foram verificadas por testes automatizados de servidor e banco; não foi executada uma adulteração manual de sessão no navegador.
- O retorno automático, expiração e atualização sem retenção foram verificados por testes de controlador e pelas consultas periódicas da prévia. A restauração de página e aba oculta foram exercitadas por eventos de teste, não por reinício real do navegador.
- A viewport e a conexão foram restauradas, a aba e o servidor de prévia encerrados.

## 13. Riscos e limites de segurança

- O consentimento MCP de leitura abrange a empresa inteira. O isolamento desenvolvido é interno, no servidor, banco e interface.
- A resposta de get_subscriber e a associação de funcionários aos departamentos não comprovam o setor atual. Ainda não há prova real de escopo, atualização em transferências manuais ou descoberta de demandas sem nova mensagem.
- O papel privilegiado proprietário do banco é uma fronteira administrativa de confiança. A proteção do histórico impede alterações normais, inclusive pelo aplicativo. Qualquer manutenção excepcional da estrutura exige procedimento administrativo auditado e autorização.
- A validade de cinco minutos e a frequência de 30 s são parâmetros provisórios. Precisam ser ajustados com evidência real, volume e limites da fonte.
- A interface oculta dados ao revalidar. Revogação ocorrida entre duas consultas não é uma notificação em tempo real. A operação no backend revalida sessão e escopo.
- A integração habilitada não representa por si só sincronização saudável.

## 14. Decisões técnicas

Foi reutilizado o controlador compartilhado da interface, sem duas implementações divergentes. A confirmação de ação usa uma autorização transitória em memória, emitida somente após leitura bem-sucedida. O histórico foi mantido separado do estado atual. A prova de setor no laboratório é sintética e explícita. Eventos históricos sem prova não são recuperados automaticamente. A primeira observação de um responsável, sem transição comercial prévia comprovada, é registrada como atribuição observada, evitando fabricar uma distribuição histórica.

## 15. Bloqueios externos

- Definição e homologação de um mecanismo confiável de indicação de setor atual no BotConversa, inclusive transferência manual e retorno.
- Confirmação pelo suporte de que os quatro registros OAuth antigos foram excluídos e as duas autorizações revogadas.
- Validação futura do catálogo real e das permissões de leitura, após autorização, com a empresa 210917.
- Persistência e rotação de credenciais, sincronização automática e controle de volume ainda exigem homologação real. Não houve ativação ou uso do MCP/OAuth, WhatsApp, Supabase de produção ou Vercel.

## 16. Decisões de João Pedro

Confirmar a fonte de prova do setor e o procedimento operacional de atualização, a lista de vínculos comerciais válidos e a política de retenção. Autorizar expressamente nova homologação OAuth somente após confirmação da limpeza dos registros antigos. Autorizar separadamente commit, push, migrations de produção e deploy depois da homologação.

## 17. Estado Git

Branch feature/maju-mcp-integration, HEAD ec02b13. Mudanças locais anteriores e desta execução disponíveis no diretório de trabalho. Os históricos do desenvolvimento e backups anteriores foram preservados.

## 18. Próxima etapa

Definir e validar a prova de setor e de vínculo com o BotConversa. Somente depois, realizar a homologação OAuth de leitura aprovada, seguida de sincronização controlada e nova validação de segurança. A integração de adicionar leads ao funil fica reservada para etapa posterior.

## Conclusão técnica

A implementação local está pronta para a etapa de configuração e homologação da origem. A coleta de informações comerciais e as operações externas continuam pendentes.

### Resultado final dos comandos

| Comando | Resultado |
|---|---|
| pnpm.cmd run typecheck | Aprovado, código de saída 0 |
| pnpm.cmd run lint | Aprovado, código de saída 0 |
| pnpm.cmd run test | 182 testes aprovados, 0 falhas, 0 ignorados. Duração de aproximadamente 39 segundos na última rodada. |
| git diff --check | Aprovado, código de saída 0. Avisos de conversão LF/CRLF do Git em Windows, sem erro de whitespace. |
| pnpm.cmd exec tsx scripts/homologate-postgres.ts | Aprovado em PostgreSQL 17 local, cluster novo descartável, código de saída 0. Migrations 001–028, ACLs, RLS, sessões, ações concorrentes, substituição concorrente de vínculo, snapshots históricos e cofre MCP isolado. O cluster foi encerrado. |

A primeira execução do roteiro PostgreSQL encontrou uma expectativa antiga de acesso aos dados da empresa 903. O roteiro foi corrigido para verificar o bloqueio dessa empresa e validar operações em um registro fictício separado da empresa 210917. As execuções seguintes passaram. Nenhum controle de segurança foi afrouxado.

As alterações estão disponíveis localmente na branch de desenvolvimento, sem commit ou publicação. O servidor de prévia e os clusters PostgreSQL de teste foram encerrados. Os arquivos de ensaio e backups fictícios foram preservados.

# Fase 20.4 — Preparação da integração por exclusividade comercial

Data local: 20/12/2026. Esta seção consolida a missão nova, sem substituir os resultados da missão anterior.

## 1. Estado encontrado

Branch feature/maju-mcp-integration, HEAD ec02b13, último release conhecido pelo histórico local 129dd21. A missão começou com 12 arquivos rastreados modificados e 10 arquivos novos ainda não commitados, incluindo as migrations 025–028. O estado remoto não foi consultado. Foram examinadas as migrations 019–028, os serviços de reconciliação, histórico, vinculações, permissões, OAuth e documentação 05B.2/05B.3/05C. As duas últimas fases estavam descritas como dependências dentro dos runbooks, sem arquivo independente identificado.

## 2. Implementações preservadas

Central de Leads, Meus Leads, histórico protegido, ações locais, controle de sessões, atualização de 30 segundos e validade de cinco minutos, migrations 001–028 e todos os 182 testes anteriores. Não houve alteração aos fluxos MAJU, pipeline comercial ou agenda existente. Nenhum nome ou identidade real foi editado.

## 3. Nova arquitetura

A regra informada por João Pedro estabelece exclusividade comercial de Georgiana e dos vendedores vinculados. A prova candidata é a observação atual mais o ID estável do responsável, associação administrativa explícita, perfil elegível, exclusividade confirmada e vigência. Essa prova operacional é interna. O MCP de leitura continua abrangendo toda a empresa 210917 e não oferece isolamento por departamento. Os controles anteriores de prova independente permanecem disponíveis. O modo padrão da nova estratégia é DESABILITADA, com apenas SIMULACAO como alternativa para o laboratório.

## 4. Vinculação dos responsáveis

A migration 029 acrescenta confirmação e suspensão aos vínculos existentes, preserva unicidade e associa auditoria ao vínculo. A administração simulada exige sessão TECHNICAL_OWNER, diretório fictício confirmado, IDs estáveis e compatibilidade interna. A interface técnica lista situação, exclusividade, atualização e o resumo de sincronização. Georgiana conserva apenas a supervisão. Criação e manutenção pela interface real e listagem real de agentes dependem da homologação, não possuem endpoint de escrita nesta missão. A suspensão bloqueia novas leituras ativas e uma nova vinculação após encerramento requer observação nova.

## 5. Estrutura da sincronização

O catálogo histórico de 64 ferramentas foi consultado. O adaptador de fixtures implementa search_subscribers por responsável/open, get_subscriber por ID conhecido e list_managers paginado. list_companies e get_connection_info têm resposta aberta no catálogo histórico; a prova de identidade e escopo reais permanece futura.

O ensaio executa reserva única por conexão e valida seu ID e prazo em cada gravação. Utiliza cursor de demandas conhecidas e página por vínculo, alternância de responsáveis, projeção mínima, comparação de observações atuais, deduplicação, resposta concorrente, falha parcial e contadores privados de auditoria. A fonte ausente não encerra atendimento. A consulta pontual malsucedida não renova o dado e retira sua confirmação. A proposta de 60 s depende de cotas, capacidade e evidência real. O limite inicial é 60 consultas pontuais e seis páginas por ciclo, cada página com 30 linhas, e reserva de 55 s. Não há cron, worker real ou sincronização automática iniciada.

## 6. Preparação OAuth

O cofre AES-256-GCM, reserva persistente, rotação atômica, PKCE, state, validação da companhia e consentimento simulado foram reutilizados. Corrigida a aceitação de refresh token omitido ou idêntico ao anterior durante uma renovação. A falha ambígua invalida o material local e exige nova autorização. Uma reserva vencida bloqueia repetição do token que pode ter sido rotacionado pelo provedor. Os testes usam apenas credenciais fictícias. A arquitetura de reserva é compatível com processos efêmeros e depende de PostgreSQL persistente e chaveiro protegido para uso real.

## 7. Segurança

Escopo de fonte 210917, perfil e sessão, suspensão, validação de vigência e desativação de segurança preservados. A prova de vínculo exclusivo é referenciada na demanda e no histórico verificado, que continuam protegidos contra alterações. A pausa e a mudança de configuração exigem nova confirmação exclusiva. Nenhuma resposta integral de origem é persistida. Os registros fora do escopo não são criados, e demandas conhecidas recebem apenas o estado mínimo necessário para bloquear acesso. Campos adicionais e nomes posteriores de outro setor são descartados. As observações não fabricam hora de ocorrência ou autor.

## 8. Arquivos alterados nesta fase

| Área | Arquivos |
|---|---|
| Banco | db/migrations/029_commercial_exclusivity_simulation.sql |
| Adaptadores | lib/server/mcp-commercial-simulation.ts, lib/server/mcp-commercial-sync.ts, lib/server/commercial-mapping-simulation.ts |
| Persistência e OAuth | lib/server/simulated-commercial-history.ts, lib/server/mcp-oauth.ts |
| Consulta técnica | lib/server/technical-settings.ts, lib/technical-settings.ts, components/master/technical-settings.tsx |
| Testes | tests/commercial-mcp-sync.test.ts, tests/mcp-foundation.test.ts, scripts/homologate-postgres.ts |
| Documentação | docs/mcp-fase-20-4.md, docs/technical-settings.md, docs/commercial-lead-center.md, docs/mcp-corporate-05b2.md, docs/mcp-foundation-05a.md, este relatório |

## 9. Nova migration 029

Acrescenta modo desabilitado/simulação, validade da estratégia, confirmação, suspensão e autoria do vínculo, referência de prova na demanda e histórico, auditoria do vínculo, ledger privado de execuções e projeções de consulta técnica. Reutiliza a estrutura das migrations anteriores, sem criar um cadastro paralelo de responsáveis ou copiar eventos legados. As migrations anteriores não foram regravadas.

## 10. Resultados completos dos testes

| Verificação | Resultado final |
|---|---|
| pnpm.cmd run typecheck | Código 0 |
| pnpm.cmd run lint | Código 0 |
| pnpm.cmd run test | **195 testes aprovados, 0 falhas, 0 ignorados**, cerca de 42,7 s |
| pnpm.cmd exec tsx scripts/homologate-postgres.ts 'C:\Program Files\PostgreSQL\17\bin' | Código 0. Migrations 001–029, segregação de papéis, restauração de backup fictício, preservação de dados anteriores, concorrência de classificação, exclusividade, suspensão, histórico com referência de prova, reserva única e cofre. |
| git diff --check | Código 0. Apenas avisos de conversão CRLF do Git para Windows. |
| git status | Branch mantida, mudanças anteriores e novas locais; nenhum commit. |

Foram acrescentados 12 cenários de sincronização comercial e um de renovação OAuth. As falhas intermediárias do novo ensaio decorreram de uma situação de perfil inválida e de sessões de fixture revogadas por concessão de acesso. As fixtures foram ajustadas para o estado reconhecido e autenticadas após a concessão; não se afrouxou segurança. A suíte final passou integralmente. O PostgreSQL 17 real foi usado somente em cluster local descartável, separado e com dados fictícios, encerrado ao final. A simulação de transporte permanece restrita a PGlite em memória. A validação visual da Central e Meus Leads da missão anterior foi preservada; a nova consulta técnica teve validação de tipos e testes de serviço/banco nesta fase, sem uma nova rodada visual.

| Cenário obrigatório | Evidência |
|---|---|
| 1, 2, 3 | Descoberta comercial, supervisão, vendedor autorizado, isolamento entre vendedores. |
| 4, 5, 6, 7, 8 | Desconhecido, vínculo legado sem exclusividade, suspensão, encerramento/recriação de vínculo e perfil interno desativado. |
| 9, 10, 11 | Companhia errada, ausência de responsável e atendimento encerrado. |
| 12, 13, 14, 15 | Redistribuição, devolução, saída e retorno comercial simulados. |
| 16, 17, 18 | Histórico anterior, descarte de campos privados e observação vencida. |
| 19, 20 | Resposta incompleta, paginação interrompida, retomada e continuidade de outros responsáveis. |
| 21, 22, 23 | Reserva concorrente, observações antigas/repetidas e falha direta da origem. |
| 24, 25 | Rejeição, omissão ou repetição do refresh token e rotação concorrente. |
| 26, 27, 28 | Revogação de sessão, pausa e desativação por segurança. |
| 29, 30 | Suspensão por perda de exclusividade e estratégia desabilitada antes de homologação. |

## 11. Decisões técnicas

Reutilizar tabelas de integração e histórico, com uma única migration adicional. Tratar responsável desconhecido como desconhecido. A enumeração de não comerciais usada em testes é evidência fictícia expressa e não uma classificação de outros funcionários reais. Buscar apenas responsáveis aprovados e reconsultar casos conhecidos sem depender de mensagens novas. Identificar a demanda pela chave estável de assinante no laboratório; múltiplas demandas internas para um contato são recusadas como ambiguidade.

## 12. Riscos remanescentes

O MCP de leitura possui abrangência total, sem isolamento de departamento. A exclusividade é um pressuposto operacional cuja perda exige suspensão do vínculo. A origem não expõe no catálogo histórico um cursor garantido de alteração de atribuição; paginação e descoberta precisam ser homologadas sob movimento de registros. Limites de volume podem exigir mais de um ciclo para cobrir toda a carteira; o vencimento de cinco minutos mantém falha fechada. Identidade do ciclo de atendimento, duplicações do fornecedor, estado do agente externo, volume e semântica dos estados dependem de evidência real. O login técnico e o papel privilegiado do banco são fronteiras de confiança. A política de retenção e o runtime servidor de sincronização real ainda dependem de aprovação.

## 13. Bloqueios externos

Confirmação da limpeza dos quatro registros OAuth antigos e revogação das duas autorizações válidas, homologação da prova operacional e IDs de responsáveis, evidência real de companhia e tipo de consentimento, schemas atuais, obtenção segura de credenciais e cotas. A decisão de seguir localmente não constitui autorização para conexão real.

## 14. Etapas que dependem de autorização

Consulta real do diretório e confirmação dos vínculos de Georgiana e vendedores, 05B.2/05B.3 real, aprovação das ferramentas mínimas, 05C controlada, estratégia/retention/ativação, commit, push, migrations de produção e deploy. Nenhuma autorização velha foi reutilizada. Nenhum contato com o suporte foi realizado.

## 15. Estado final do Git

Branch feature/maju-mcp-integration, HEAD ec02b13. Alterações não commitadas preservadas e ampliadas na pasta local. Sem push, merge, reset, git clean ou deploy. A produção conhecida permanece no release anterior, sem verificação remota efetuada durante o trabalho.

## 16. Próxima etapa

Quando autorizado e após confirmação da limpeza OAuth, homologar a conexão corporativa de leitura e o diretório real dos responsáveis. Conferir IDs e exclusividade, validar observações em contato fictício autorizado, medir capacidade e frequência e aprovar o mecanismo real antes de habilitar a sincronização. Adicionar ao funil permanece reservado.

**Fase 20.4 — execução local e simulada concluída. Integração real pendente e desativada.**

Runbook detalhado: [mcp-fase-20-4.md](mcp-fase-20-4.md).

## Fase 20.5.3-A — correção de permissões

- Cadastro e convite continuam limitados a ADMIN e VENDEDOR. A supervisão comercial é derivada no banco de uma sessão ADMIN válida e ativa. O proprietário também possui as mesmas capacidades comerciais. Configurações, auditoria técnica, OAuth, cofre e vínculos técnicos permanecem exclusivos da identidade TECHNICAL_OWNER.
- A migration 030 preserva a tabela de concessões legadas e os vínculos, os eventos e os snapshots de histórico. A observação de Georgiana com concessão histórica vigente não é invalidada. Confirmações de supervisores anteriormente inelegíveis são retiradas da fila até nova observação válida, sem alterar vínculo ou histórico. Alterações de cargo ou estado invalidam sessões e o escopo corrente dos leads do responsável, exigindo nova confirmação.
- A unicidade do proprietário técnico passa a ser imposta também por índice parcial, inclusive sobre identidade revogada, mantendo a proteção administrativa. A perda da concessão técnica restaura apenas capacidades comerciais após novo login, sem liberar a identidade protegida para alterações comuns. A migration não cria concessões, fontes, credenciais ou agendamentos.
- A revisão inclui as funções de gravação de observações e sincronização simulada, o diretório e os controles técnicos, os testes de RLS e de acesso e a prévia com cinco contas fictícias. A Fase 20.6 enviada por CRM WEB é referência para o planejamento posterior, sem implementação nem ativação nesta etapa.

### Resultado da homologação local da 20.5.3-A

- Estado inicial: feature/maju-mcp-integration, HEAD ec02b13, 20 arquivos modificados e 17 não rastreados. Candidato de produção relatado: 129dd21. Nenhuma alteração remota foi feita.
- Suíte completa: 197 aprovados, zero falhas (dois testes adicionais). Lint e typecheck aprovados. Build Next.js 16.3.4 via webpack aprovado. O Node/npm emitiu avisos de configuração e depreciação da ferramenta; nenhum erro de aplicação.
- PostgreSQL 17 descartável: migrations 001–030, backup/restauração fictício, RLS, ACLs, proteção de identidade, corrida de atualização, cofre, vínculo e auditoria aprovados.
- Teste específico de upgrade 029 → 030: igualdade integral de vínculos, eventos, snapshots de histórico, concessões e registro válido da supervisora. O ADMIN previamente inelegível não recupera uma observação antiga, mas pode operar após nova prova. O vendedor fica isolado e a desativação/reativação invalida sessão e escopo.
- Prévia: executar node --import tsx scripts/review-commercial-leads.ts. Endereço http://127.0.0.1:3101. Contas exclusivamente fictícias owner, supervisor, admin, seller e secondseller no domínio preview.example. A senha fictícia consta no roteiro. As observações obedecem à validade de cinco minutos do sistema.
- Pendências: validação visual do João, revisão final e aprovação antes de commit. A otimização 20.7, o OAuth real e a integração externa continuam pendentes. Antes de aplicar a 030 em produção, conferir que a identidade técnica existente é única; o índice abortará a aplicação se houver divergência, sem escolher uma conta.

### Arquivos trabalhados na 20.5.3-A

| Área | Arquivos |
| --- | --- |
| Banco | db/migrations/030_admin_commercial_supervision.sql (nova) |
| Capacidade e operação | lib/server/special-access.ts; lib/server/mcp-lead-reconciliation.ts; lib/server/mcp-commercial-sync.ts; lib/server/simulated-commercial-history.ts |
| Configurações | lib/technical-settings.ts; components/master/technical-settings.tsx |
| Testes | tests/admin-commercial-supervision.test.ts (novo); tests/special-access.test.ts; tests/seller-lead-access.test.ts; tests/commercial-leads.test.ts; tests/commercial-leads-operational.test.ts; tests/commercial-mcp-sync.test.ts; tests/mcp-homologation.test.ts |
| Homologação e prévia | scripts/homologate-postgres.ts; scripts/review-commercial-leads.ts |
| Documentação | docs/technical-settings.md; docs/commercial-lead-center.md; docs/technical-access-foundation.md; docs/mcp-fase-20-4.md; docs/continuidade-integracao-maju.md |

Os demais arquivos locais continuam preservados. Os registros de supervisão legados permanecem para compatibilidade/histórico. A prévia usa um banco temporário isolado; nenhuma conexão real de integração foi criada.

- Smoke HTTP da prévia real em 127.0.0.1:3101: cinco identidades aprovadas (login, rota de página, Central de Leads, Configurações do Sistema e Meus Leads conforme o perfil). As listas dos vendedores não compartilham identificadores. HEAD ec02b13 mantido; estado final: 24 arquivos modificados, 19 novos, zero staged e zero exclusões. Git diff --check e checagem dos espaços finais dos dois novos arquivos aprovados.

## Fase 20.5.3-B / 20.5.5 — aprovação visual e consolidação

João aprovou a validação visual. A operação atual conta com João Pedro como único proprietário técnico, Georgiana como administradora comercial e a equipe de vendedores. O cadastro permanece restrito a ADMIN e VENDEDOR. Novos ADMINs recebem a supervisão comercial por papel e sessão vigente, e o acesso técnico continua exclusivo da identidade protegida.

A prévia manual foi ajustada para quatro identidades fictícias (proprietário, administradora e dois vendedores). O outro ADMIN fica exclusivamente nos testes automatizados de equivalência e segurança. Nenhuma migration incluída cria um usuário adicional.

Escopo da consolidação local: todas as alterações das fases 20.3–20.5 e migrations 025–030, sobre ec02b13, na feature/maju-mcp-integration. A etapa 20.7 do CRM WEB poderá partir do commit de consolidação nesse mesmo checkout. OAuth real, sincronização externa, push, merge e deploy permanecem fora desta autorização.

Validação final após aprovação: smoke HTTP das quatro identidades da prévia aprovado, sem ADMIN adicional. Testes direcionados de supervisão, controle de acesso e sincronização simulada: 24/24. Lint e typecheck aprovados. As validações completas de 197 testes, build e PostgreSQL 17 da etapa anterior permanecem registradas acima.

## Fase 20.7 — Otimização da sincronização simulada

- Base inicial consolidada e limpa na branch `feature/maju-mcp-integration`, HEAD `88115ea607ba80723855009a13553cc8a15a3a85`. O release de referência em produção permanece 129dd21, sem acesso remoto. Foram revisados a Fase 20.6, o catálogo histórico de 64 ferramentas e os runbooks 20.4, 05A, 05B.2, Central de Leads, Configurações do Sistema e release.
- A migration 030 e as permissões ADMIN/VENDEDOR foram preservadas. A compatibilidade de vinculação, exclusividade, sessões, RLS, Meus Leads, Central, histórico, proprietário técnico e cofre permanece validada pelos testes anteriores. Nenhum ADMIN recebe vínculo externo automaticamente.
- O motor compartilhado da sincronização simulada agora separa 24 s de consultas de conhecidos, 18 s de descoberta, 8 s para persistência/controle e 5 s para conclusão. Reserva metade da persistência para descoberta, alterna cursor circular com observação mais antiga, retoma páginas por responsável, não inicia consulta sem tempo para o timeout integral e registra checkpoints após unidades tratadas. Confirmação atual de página reaproveita a informação de um conhecido não alcançado no lote, enquanto discrepâncias de estado ou responsável exigem reconsulta. Falha não confirma transferência ou fechamento.
- A observação mínima continua restrita a ID, nome, responsável, estado e horário. Metadados comerciais comprovados são preservados da prova vigente ou restaurados do último snapshot imutável. Após múltiplas demandas encontradas para um mesmo contato, bloqueia-se a visibilidade ambígua sem reatribuir, unir ou criar nova demanda. Mudança de nome e reabertura mantêm a identidade atual. A separação definitiva de contato, ciclo de atendimento e oportunidade permanece proposta a aprovar, sem nova migration.
- A homologação de capacidade exercitou 50, 100, 250, 500 e 1.000 leads virtuais com três latências (0,1/1,2/4,5 s) e três a vinte responsáveis. Todos os 15 cenários fizeram descoberta em cada ciclo, mas a validade de cinco minutos não sustentou 500 leads na latência mais alta nem 1.000 em nenhuma das latências. O pior cenário alcançou 585 observações vencidas e descobriu o novo lead em 581,2 s cumulativos. A política de falha fechada foi mantida. O relatório específico contém a tabela integral, os critérios de homologação e a comparação com a arquitetura anterior.

### Verificações finais da 20.7

| Comando | Resultado |
|---|---|
| pnpm.cmd run test | 212 testes aprovados, zero falhas, zero ignorados (197 anteriores e 15 adicionais), cerca de 64,9 s |
| pnpm.cmd run typecheck | Código 0 |
| pnpm.cmd run lint | Código 0 |
| pnpm.cmd run build --webpack | Código 0, Next.js 16.3.4 |
| pnpm.cmd exec tsx scripts/homologate-postgres.ts 'C:/Program Files/PostgreSQL/17/bin' | Código 0, migrations 001–030, RLS, ACLs, sessões, cofre, histórico, vinculações, concorrência e backup/restauração fictícios; cluster descartável encerrado |
| git diff --check | Código 0, avisos normais LF/CRLF no Windows |

Arquivos: lib/server/mcp-commercial-cycle.ts (novo), lib/server/mcp-commercial-sync.ts, lib/server/mcp-commercial-simulation.ts, lib/server/simulated-commercial-history.ts, tests/commercial-sync-capacity.test.ts (novo), tests/commercial-mcp-sync.test.ts, docs/mcp-fase-20-7.md (novo) e este relatório. HEAD mantido, alterações disponíveis para revisão local, sem commit, push, merge ou deploy. Todas as migrations históricas e a produção foram preservadas.

**Pendências:** aprovação da identidade das demandas e de eventual migration futura, limpeza dos quatro registros OAuth antigos, autorização e homologação 05B.2/05B.3, comprovação da abrangência do consentimento e dos schemas atuais, ferramentas e prova operacional 05C, limites reais, cobertura, retenção e aprovação da sincronização antes de qualquer uso real. Adicionar ao funil permanece reservado.

**Fase 20.7 — execução e validação locais concluídas. A integração real continua desativada.** Consulte [o relatório técnico 20.7](mcp-fase-20-7.md).

### Aprovação e consolidação local da Fase 20.7

CRM WEB e João aprovaram tecnicamente o conjunto dos oito arquivos. Revisão final: 39 testes direcionados aprovados, zero falhas (capacidade, sincronização, permissões e upgrade da 030), lint e typecheck aprovados. O relatório anterior registra 212 testes gerais, build e PostgreSQL 17 aprovados. Sem alterações de lógica nesta revisão e sem nova migration.

A separação entre identidade permanente do cliente, ciclo de atendimento e demanda comercial permanece uma proposta conceitual. A identidade inequívoca da negociação e a implementação estrutural de demandas múltiplas dependem de decisão específica. Nenhuma migration 031 ou etapa manual adicional para Georgiana. Papéis ADMIN e VENDEDOR preservados, acesso técnico exclusivo de João Pedro e integração externa desativada. Consolidação autorizada somente em commit local, sem push, merge, deploy, OAuth real ou alteração de produção.

## Fase 21.1 — preparação da homologação MCP real

Base inicial limpa, branch `feature/maju-mcp-integration` e HEAD `85b5ae19a00da10a6772876105a68ed0bfb92d5f`, com 212 testes aprovados. Esta fase acrescentou preparação técnica isolada, sem contato com o fornecedor e sem uso de autorizações antigas. O bloqueio de execução corporativa incorporado ao código prevalece sobre os procedimentos de execução dos runbooks 05B.2/05B.3 até aprovação específica posterior.

- Cliente de protocolo compartilhado, com sessão, JSON/SSE, catálogo paginado, schemas históricos e ensaio local das cinco ferramentas `list_companies`, `get_connection_info`, `list_managers`, `search_subscribers` e `get_subscriber`. A fixture contém somente contratos históricos, e as respostas ensaiadas são fictícias. Nenhuma ferramenta autorizada em modo real.
- Reuso do cofre cifrado e das reservas de renovação. A proteção verifica geração antes e depois da consulta, rejeita a autorização recusada e exige nova autorização diante de uma reserva de refresh ambígua expirada. Testes de falha após rotação e antes de persistência e de substituição concorrente da credencial.
- Transições de segurança simuladas para pausa, reautenticação, desconexão, emergência e preparação. Invalidam confirmação comercial e aprovação da fonte, cancelam rodada/consentimento em andamento e eliminam credencial local, preservando histórico imutável. Emergência não tem reabilitação automática. A operação real dessas transições ainda precisa da definição autorizada das ACLs de serviço.
- Configurações / Diagnóstico restritas ao proprietário técnico, com estado da integração, quantidade histórica, cinco candidatas, última rodada local, bloqueio externo e indicação de que o cofre não foi inspecionado. Georgiana continua ADMIN comercial. Nenhuma mudança de perfis, dos fluxos, da estratégia de identidade de demandas ou das migrations 001–030.
- Relatório [mcp-fase-21-1.md](mcp-fase-21-1.md) contém a arquitetura, as limitações, o roteiro de autorização e os casos de teste controlados de distribuição, redistribuição, retorno à supervisão, saída do Comercial, reentrada, encerramento, reabertura, concorrência, falhas e capacidade, além dos critérios de interrupção e ativação.

**Pendências:** limpeza dos quatro registros OAuth anteriores (dois com autorizações válidas), aprovação específica 05B.2 e 05B.3, confirmação da companhia/modalidade real, schemas e permissões atuais, homologação individual das cinco ferramentas e do critério de exclusividade, capacidade/limites medidos, identidade técnica para execução periódica e decisão de ativação. O desligamento real e os agendamentos permanecem pendentes de aprovação e desenvolvimento autorizado. Sem migration 031, múltiplas demandas ou Adicionar ao Funil.

Validação final: 220 testes aprovados (212 anteriores + 8 novos), zero falhas, zero ignorados e zero cancelados; typecheck, lint, build Next.js 16.3.4, homologação PostgreSQL 17 local com migrations 001–030 e `git diff --check` aprovados. As novas funções de ciclo de credenciais e segurança foram exercitadas com dados fictícios em PGlite. O build emitiu apenas aviso de depreciação de `module.register()`.

HEAD mantido em `85b5ae19a00da10a6772876105a68ed0bfb92d5f`. Árvore local com 10 arquivos rastreados modificados, 6 novos, sem staging ou exclusões. Arquivos e critérios estão detalhados no relatório de fase. Consolidação aguarda aprovação de João Pedro. Nenhuma alteração em produção; integração real permanece bloqueada.

### Aprovação e consolidação local da Fase 21.1

João aprovou a documentação e a interface. Na revisão final, os rótulos do console explicitam que o estado Operacional do cadastro local mantém a execução real bloqueada e que a última sincronização exibida é simulada. A prova existente de segurança foi ampliada para conferir esse estado com cadastro fictício habilitado: diagnóstico somente simulação, zero ferramentas autorizadas, transporte corporativo bloqueado e recusa de acesso ao catálogo. Os 30 testes direcionados, lint e typecheck foram reexecutados e aprovados. O relatório de homologação registra os 220 testes gerais, o build e PostgreSQL 17 aprovados na etapa anterior.

Os 16 arquivos foram revisados, sem padrões de credenciais reais encontrados. A estrutura de João Pedro e Georgiana e os perfis ADMIN/VENDEDOR permanecem íntegros. As 30 migrations foram preservadas, sem migration 031. Consolidação local autorizada, sem integração externa, OAuth real, push, merge, deploy ou alteração em produção.

## Fase 22 — Execução automatizada consolidada (22.1–22.3)

Base limpa na branch `feature/maju-mcp-integration`, HEAD `578470b199d68ca28969d3d5d6b02f35386153dd`, 220 testes consolidados. O planejamento foi aprovado para implementação local única, incorporando a migration 031 dedicada aos controles de segurança e à execução simulada.

- Identidade de privilégios `master_mcp_service` sem login permanente, sem BYPASSRLS, sem associação aos papéis de usuário e sem acesso direto às tabelas privadas. Funções específicas no schema `master_automation` cobrem reserva/idempotência, leitura mínima, rotação e geração do cofre, observação e checkpoint. O teste PostgreSQL utiliza login descartável independente da sessão pessoal. João Pedro mantém a decisão exclusiva das aprovações; perda da concessão invalida o serviço, e logout comum não interfere.
- Executor local de slots configuráveis de 60 segundos (padrão), com orçamento até 55 s, timeout de consulta até 4,5 s, observação válida por cinco minutos, reserva única, controle da geração de aprovação/credencial, proteção contra renovação dupla, descarte de respostas tardias, recuperação de checkpoint e desligamento transacional. OAuth simulado com credenciais fictícias e cofre compartilhado; material real e autorizações antigas não são aceitos.
- Motor 20.7 e adaptador de projeção reutilizados. A persistência por responsáveis e a invalidação de segurança foram centralizadas, sem duplicar a lógica entre a simulação anterior e o serviço. Mantidas as provas independentes, regras de isolamento comercial, reentrada, histórico imutável e as migrations 001–030. Sem alteração de usuários, perfil ADMIN/VENDEDOR, Georgiana ou do funil.
- Configurações / Sincronização e Diagnóstico exibem indicadores agregados da execução, latência, cobertura e falhas, exclusivos do proprietário. Prévia local com contas fictícias e amostra de uma rodada simulada, sem autorização nem agendamento externo. O transporte corporativo continua bloqueado mesmo com configuração incompatível; a execução real não foi ativada.

Relatório detalhado e próximos passos em [mcp-fase-22.md](mcp-fase-22.md). Pendentes de autorização: homologação do fornecedor e limpeza anterior, novo cliente corporativo e consentimento somente leitura, configuração de projeto/identidade dedicada, capacidade/cotas e execução real. A ativação continua desabilitada; somente após a homologação e aprovação específica será preparado o caminho real. Consolidação em commit local aguarda aprovação de João Pedro.

Validação local concluída: **230 testes aprovados (220 anteriores + 10 novos)**, zero falhas, zero ignorados e cancelados. Typecheck, lint, build Next.js 16.3.4 e homologação PostgreSQL 17 local com migrations 001–031 aprovados. `git diff --check` aprovado. O cluster descartável foi encerrado. A prévia técnica foi disponibilizada em `http://127.0.0.1:3101`, com banco novo e dados fictícios, e verificada em desktop e celular nas seções Sincronização e Diagnóstico. A produção e o transporte corporativo seguem desativados.

HEAD `578470b199d68ca28969d3d5d6b02f35386153dd` mantido. Oito arquivos rastreados modificados e quatro novos, sem staging ou exclusões. As migrations 001–030 permanecem intactas. Nenhum commit nesta etapa.

## Adaptação Supabase Cron + Edge Functions

Base local `c454a1e`. A decisão aprovada de orçamento R$ 0 e execução a cada 120 s usa o mesmo motor, cofre e funções de segurança. A migration 032 acrescenta apenas a autorização real condicionada ao proprietário, despachos únicos, verificação de franquia e barreira de consumo. O adaptador oficial aceita exclusivamente o contexto 210917 em leitura com contratos compatíveis, descartando dados extras. Interface de 30 s, validade de cinco minutos e histórico comercial preservados. O pacote e roteiro de publicação estão em [supabase/README.md](../supabase/README.md). Nenhuma extensão, OAuth, tarefa ou publicação remota realizada. O funcionamento no runtime Edge, a resposta real do MCP e a Management API de consumo permanecem dependentes da homologação autorizada; por padrão a execução é bloqueada.
