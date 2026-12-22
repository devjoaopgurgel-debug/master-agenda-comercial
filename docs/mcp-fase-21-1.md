# Fase 21.1 — Preparação técnica da homologação MCP real

## 1. Base, alcance e estado

Branch `feature/maju-mcp-integration`, HEAD inicial `85b5ae19a00da10a6772876105a68ed0bfb92d5f`, árvore inicialmente limpa. A fase 20.7 tinha 212 testes aprovados e migrations 001–030 homologadas. Preservamos as migrations, a política de acesso da 030, os componentes de sincronização e reconciliação, a identidade única de João Pedro como proprietário técnico e os perfis ADMIN e VENDEDOR. Georgiana segue como ADMIN comercial, sem tarefas adicionais na rotina.

A fase é exclusivamente local. Nenhuma autorização antiga foi usada, nenhuma credencial real foi recebida, nenhuma operação de rede foi feita com o BotConversa, e nenhum job, rota de autorização ou conexão externa foi ativado. O registro e o transporte da 05B.2 estão bloqueados no código antes de DNS e da abertura de sessão, independentemente de parâmetros do runner. Cinco ferramentas candidatas foram preparadas, com execução de protocolo apenas em servidor HTTP fictício de loopback e PGlite em memória. A execução real permanece com zero ferramentas autorizadas.

## 2. Componentes reaproveitados e preparação

- 05A/05B.2/05B.3: `mcp-crypto`, tentativa OAuth descartável com PKCE S256, state vinculado à sessão, emissor e URI literal, cofre AES-256-GCM com AAD, reserva de renovação por linha e auditoria tipada, `mcp-homologation` (destinos fixos, proteção de DNS, redirecionamento e TLS, diagnóstico sanitizado), runner supervisionado e cliente JSON-RPC compartilhado com o `tools/list`.
- 20.4/20.7: `SimulatedCommercialSource` valida contexto, filtros, paginação e identidade, e projeta somente a observação mínima. `mcp-commercial-cycle`, reconciliador, proteção de histórico verificado e controles de concorrência continuam iguais. O modo por responsáveis permanece restrito à simulação da migration 029. Nenhuma migration 031 foi criada.
- O transporte compartilha initialize, notifications/initialized, tools/list, negociação de versão, sessão, parse de JSON/SSE, prazo, limite de 512 KiB por resposta e encerramento. O cliente corporativo recebe apenas catálogo. Um ponto de entrada distinto, local e protegido, exercita as chamadas das cinco ferramentas em ordem, com schema idêntico ao histórico, entradas estritas e resposta minimizada. Não segue URLs de paginação do provedor.
- O ensaio verifica uma única companhia 210917, evidência simulada de leitura, diretório elegível e sem duplicidades, uma busca de casos abertos por ID de responsável e detalhe coerente do contato fictício previamente selecionado. Limite de 20 páginas de catálogo, 20 do diretório, 20 de busca, até 30 itens por página de ferramenta e prazo total de 15 s para o ensaio MCP. Uma falha interrompe a sequência sem persistência de conteúdo.

## 3. Contratos das cinco ferramentas

A fixture `tests/fixtures/mcp-historic-candidates.json` contém apenas os cinco schemas (entrada/saída, anotações e nomes) extraídos do catálogo histórico de 64 ferramentas da Missão 07. As impressões digitais SHA-256 canônicas estão em `lib/server/mcp-historic-contract.ts`. As anotações `readOnlyHint` são metadados do catálogo. A autorização efetiva e a compatibilidade do catálogo atual exigem nova homologação.

| Ferramenta | Entrada de ensaio | Validação/restrição local e uso pretendido |
|---|---|---|
| `list_companies` | `{}` | A saída histórica é um objeto aberto. Fixture exige `result` contendo exclusivamente `id: 210917`. Confirmar estrutura real, companhia e ausência de acesso adicional. |
| `get_connection_info` | `company_id: 210917` | Saída histórica aberta. Fixture exige `company_id: 210917`, `mode: "read"`. Provar evidência autenticada do modo e da companhia no formato real, sem inferir pelas ferramentas listadas ou `company_admin`. |
| `list_managers` | `company_id`, `page` (1–20), `page_size: 30` | `count`, `next`, `results`, com ID, nome, atividade, capacidade de receber chats e `permissions.live_chat`. O diretório deve ser completo e sem duplicidades. Vínculos comerciais dependem de confirmação explícita do proprietário técnico e de identidade estável. |
| `search_subscribers` | `company_id`, `page`, `page_size: 30`, `assigned_manager_id`, `case: "open"` | `count`, `next`, `results`; ID, nome, `assigned_to.id` (ou null), `is_case_opened`. Rejeitar filtro contraditório. Demais filtros históricos (nome/telefone, e-mail, tags, sequência, campanha, `is_assigned`, fechamento, período de inscrição, canal) não são usados pelo ensaio. |
| `get_subscriber` | `company_id`, `subscriber_id` | Consultar somente ID fictício conhecido e permitido. Confirmar ID, responsável e estado aberto/encerrado. A consulta periódica pontual de conhecidos precisará também confirmar saídas e encerramentos mesmo sem mensagens novas. |

As formas de `structuredContent`, os valores de companhia e modo e os exemplos de paginação são fixtures. O catálogo histórico disponibiliza schemas, mas não garante essas estruturas de envelope, semântica, filtros efetivos ou limites em execução. A operação de escrita, leitura de mensagens, ícones/mídias, campos personalizados, Inbox completa e ferramentas de outros setores ficam fora da lista de ensaio. Não há seleção de campos comprovada no provedor; a minimização acontece no servidor da Master Agenda, antes de qualquer persistência. A resposta do ensaio contém somente resumo técnico, sem nomes/corpos de respostas.

## 4. Segurança operacional e recuperação

O cofre existente vincula o envelope cifrado à conexão, emissor, client ID, recurso e versão de chave. A rotação mantém reserva persistente com prazo de 15 s, confirmado antes de chamada externa; a conclusão compara a reserva, revalida a sessão técnica e troca atomicamente os dois tokens. A preparação simula rejeição HTTP 401/403, perda de resposta, token rotacionado omitido/reutilizado, revogação da sessão, desconexão, reautorização concorrente e perda entre retorno do provedor e persistência. Após uma falha ambígua, a reserva vencida obriga nova autorização, sem repetição do refresh antigo. O cliente verifica a geração da credencial antes e depois da consulta, rejeitando uma resposta de autorização substituída. A impressão digital do envelope é utilizada internamente e não vai à interface/auditoria.

O diagnóstico do simulador permite ao proprietário técnico consultar somente estado, expiração e presença/validade da reserva. O console real de Configurações / Diagnóstico continua restrito ao TECHNICAL_OWNER e exibe a situação local, quantidade histórica, ferramentas candidatas, zero ferramentas autorizadas, cofre não inspecionado, situação da última rodada local e bloqueio externo. Não contém botão de autorização ou de ativação nem concede leitura do cofre ao `master_app`.

A transição de segurança foi preparada como função de fixture privilegiada, exclusiva de PGlite em memória, com sessão técnica vigente e companhia fixa. Pausa, reautenticação, desconexão, desligamento emergencial e preparação de homologação executam transação com ordem de bloqueio de perfis, leads e conexão, desativam fonte e estratégia, removem a aprovação anterior da fonte e invalidam provas comerciais vigentes. Cancelam tentativas OAuth pendentes, finalizam rodadas em andamento como parciais e apagam o grant local. O histórico comercial verificado permanece intacto. A pausa exige nova autorização mesmo que o grant anterior ainda esteja válido, política conservadora de recuperação nesta fase. O desligamento emergencial não pode ser revertido pela função. A preparação de nova homologação mantém fonte desabilitada, sem restaurar provas. Remover credenciais localmente não revoga a concessão no fornecedor.

O cofre e o runtime atuais exigem conexão desabilitada e sessão do proprietário. Não foram acrescentados privilégios para operação em produção. Antes de um job serverless, será necessário aprovar uma identidade de serviço de escopo mínimo, comandos de transição sob privilégio estreito, chave por ambiente, sessão técnica exclusivamente para configuração, controle de geração de autorização e consistência do estado entre bancos, egress allowlist, persistência com rotação atômica e autorização de execução. A chave deverá ficar fora do PostgreSQL, com política de rotação e acesso segregado. Backup restaurado pode reintroduzir grant obsoleto; em caso de dúvida exige reautorização. Uma falha ou pausa após o envio de uma consulta pode receber resposta tardia, que deverá ser descartada; não é possível cancelar retroativamente uma chamada entregue ao fornecedor.

## 5. Roteiro de homologação futura

Condição prévia: suporte confirmar limpeza dos quatro registros anteriores (dois com autorizações válidas). Obter aprovação específica de João Pedro para registro e consentimento de um cliente corporativo novo, com destino oficial, ambiente, prazo, operador, ferramentas e casos de teste. O cliente não depende de ChatGPT ou LLM. A preparação local desta fase não libera cadastro nem uso de credenciais anteriores.

| Ordem | Ensaio controlado | Evidência ou condição de aprovação |
|---|---|---|
| 1 | 05B.2, autorização supervisionada | Registrar cliente separado após aprovação. Conferir callback, issuer, recurso, consentimento explícito somente leitura para 210917 e evidência autêntica do grant. Interromper se outro escopo, company ou modalidade estiver presente. Listar catálogo completo e guardar somente schemas e metadados sanitizados. |
| 2 | 05B.3, rotação e falhas OAuth | Em ambiente apartado medir validade real, renovação antes da expiração, rotação exclusiva, concorrência, revogação, reserva vencida e falha ambígua. Uma chamada de renovação por reserva; nenhuma repetição de token anterior. Testar recuperação e desligamento local. |
| 3 | Avaliação individual das ferramentas | Somente após autorização separada, testar `list_companies`, `get_connection_info`, `list_managers`, `search_subscribers` e `get_subscriber` em sequência. Aprovar cada resposta projetada, filtro e limite. Usar exclusivamente casos fictícios acordados com o proprietário. |
| 4 | Vinculação inicial | Confirmar IDs estáveis de Georgiana e dos vendedores autorizados, elegibilidade e exclusividade comercial. Nenhum departamento/etiqueta adicional. Conferir suspensão, perfil inativo, duplicidade e responsável desconhecido. |
| 5 | Demanda nova na supervisão | Caso fictício aberto com Georgiana. Após observação válida aparece na Central; vendedor não vinculado não tem acesso. |
| 6 | Distribuição manual Georgiana → vendedor A | Mesma operação habitual na Inbox sobre o caso de teste. Lead visível só ao vendedor A e supervisão. Histórico registra observação, sem autor/horário fabricados. |
| 7 | Redistribuição A → B, depois retorno a Georgiana | A deixa de receber o lead, B passa a receber, depois volta à fila da supervisão. Testar troca sem mensagem nova, respostas atrasadas e duplicadas. |
| 8 | Saída do Comercial e retorno | Responsável fora do escopo confirmado, desconhecido, sem responsável ou com vínculo suspenso bloqueia fila. Preservar apenas histórico comercial já autorizado. Retorno exige nova confirmação, sem importar eventos do intervalo. |
| 9 | Encerramento e reabertura | Mesmo quando o responsável anterior permanece associado, `is_case_opened=false` encerra a fila. Reabertura exige observação comercial nova; não criar outra oportunidade automaticamente. |
| 10 | Falhas e capacidade | Testar interrupção de paginação, falsos negativos, erros 429/5xx, latência, duplicidades, falha de origem, concorrência, resposta fora de ordem, pausa, desligamento e retomada. Ausência em página/incompletude não prova encerramento ou transferência. |

O ensaio com a equipe será único e supervisionado, em horário e dados explicitamente acordados. Não acrescenta rotinas manuais a Georgiana. A exclusividade comercial por responsável é uma regra operacional de João, não um isolamento nativo do MCP. Se ela deixar de ser verdadeira, suspender imediatamente o vínculo, bloquear novo processamento e invalidar provas vivas. A credencial de leitura abrange a empresa; o processo ainda poderá receber dados não comerciais e deve minimizá-los antes da persistência. Essa exposição residual exige aprovação expressa.

## 6. Critérios objetivos de aprovação e parada

- Companhia única 210917, leitura comprovada no consentimento e no grant, cinco schemas e filtros validados, nenhuma operação de escrita, nenhum acesso não autorizado ou persistência além da projeção revisada. Divergência de schema, modo, destino, prova comercial ou ID interrompe o lote. Informação privada/financeira inesperada deve ser descartada e registrada apenas como categoria técnica.
- Todas as transições 5–9 reproduzidas com verificação cruzada de visibilidade para supervisão, vendedor anterior, vendedor atual e vendedor sem vínculo. Zero vazamento entre vendedores, zero atribuições para desconhecidos, zero eventos inventados, zero observação antiga renovando validade e zero histórico fora do Comercial.
- Cada lead só permanece visível enquanto a prova estiver dentro de cinco minutos, com atualização de interface de 30 s. Intervalo de sincronização proposto de 60 s, com cobertura e latências mensuradas no volume comercial real permitido. A 20.7 demonstrou que a validade não é sustentada com 500 leads a 4,5 s e 1.000 nas três latências testadas. Dimensionamento, cotas, custo e capacidade precisam ser reavaliados antes da ativação; não basta aprovar o happy path.
- Zero execuções externas concorrentes que reutilizem um refresh rotacionado; reserva ambígua obriga nova autorização. Uma sessão revogada, credencial expirada/recusada, pausa ou emergência impede novas consultas e descarta respostas tardias. Zero reativação automática após emergência. Falhas parciais mantêm atualização incremental e expiração conservadora.
- A aprovação da homologação não ativa produção. João deve aprovar separadamente riscos, vínculos, dados, limites, acesso de serviço, retenção, agendamento, observabilidade, regras de recuperação e operação real. Manter monitoramento de cobertura, observações vencidas, erros e quota. Em desvio, suspender job e vínculos afetados, desligar fonte, preservar histórico e decidir nova homologação.

## 7. Evidências e pendências

Arquivos de preparação: `lib/mcp-preparation.ts`, `lib/server/mcp-historic-contract.ts`, `lib/server/mcp-local-transport.ts`, `lib/server/mcp-homologation.ts`, `lib/server/mcp-oauth.ts`, `lib/server/mcp-safety-simulation.ts`, `scripts/homologate-mcp-corporate.ts`, `lib/technical-settings.ts`, `lib/server/technical-settings.ts`, `components/master/technical-settings.tsx`. Testes e fixture: `tests/mcp-foundation.test.ts`, `tests/mcp-rehearsal.test.ts`, `tests/special-access.test.ts`, `tests/fixtures/mcp-historic-candidates.json`. Documentação: este relatório e `docs/continuidade-integracao-maju.md`.

Pendências externas: confirmação da limpeza, autorização de novo cliente, compatibilidade efetiva do OAuth e evidência de leitura, schemas e respostas reais, limites, validade e revogação, isolamento comercial e dimensionamento. Pendências técnicas dependentes de aprovação: liberação explícita do transporte, ambiente real separado, identidade de execução automatizada e ACLs mínimas, configuração de cofre, operacionalização das transições, retenção e scheduler. Sem migration 031, múltiplas demandas ou Adicionar ao Funil nesta fase.

## 8. Validação final local

| Verificação | Resultado |
|---|---|
| `pnpm.cmd run test` | 220 aprovados (212 anteriores + 8 novos), 0 falhas, 0 ignorados, 0 cancelados; 55,1 s. |
| `pnpm.cmd run typecheck` | Código 0. |
| `pnpm.cmd run lint` | Código 0. |
| `pnpm.cmd run build --webpack` | Código 0, Next.js 16.3.4; compilação, TypeScript e páginas concluídos. Aviso de depreciação `module.register()` de Node durante build. |
| `pnpm.cmd exec tsx scripts/homologate-postgres.ts 'C:/Program Files/PostgreSQL/17/bin'` | Código 0. Cluster descartável encerrado. Backup/restauração fictícios, migrations 001–030, RLS, ACLs, sessões, cofre, histórico, vínculos e concorrência aprovados. As novas transições de segurança foram testadas em PGlite, sem novas permissões em PostgreSQL. |
| `git diff --check` | Código 0; avisos usuais LF/CRLF no Windows. |

As oito provas adicionais cobrem ensaio paginado das cinco ferramentas, catálogo/schema não autorizado, divergência de companhia/modalidade/filtros/identidade, rejeição e bloqueio de transporte corporativo, diagnóstico mínimo e recusa OAuth, perda de refresh após rotação sem repetição, resposta tardia de autorização substituída e transições de segurança com preservação do histórico. A consulta do diagnóstico existente foi também ampliada para conferir a projeção segura. A homologação de capacidade e todas as provas anteriores de supervisão, vendedores, proteção comercial e migration 030 continuam aprovadas.

Estado final: branch `feature/maju-mcp-integration`, HEAD de referência inalterado. Alterações locais disponíveis para revisão, 10 arquivos rastreados modificados e 6 novos, sem exclusões nem staging. Nenhum commit, push, merge, deploy ou acesso de produção. A integração real continua desligada; consolidação local somente após aprovação de João Pedro.
