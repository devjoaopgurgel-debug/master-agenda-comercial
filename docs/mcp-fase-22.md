# Fase 22 — Execução automatizada, preparação consolidada

## Estado inicial e alcance

Branch `feature/maju-mcp-integration`, commit `578470b199d68ca28969d3d5d6b02f35386153dd`, árvore inicialmente limpa, 220 testes aprovados e migrations 001–030 consolidadas. O planejamento 22.1–22.3 foi autorizado para desenvolvimento local conjunto. A nova migration 031 é dedicada à segurança e execução automatizada simulada. Nenhuma operação real do BotConversa, OAuth, Vercel ou banco de produção foi iniciada.

## Arquitetura

O fluxo futuro é agendador independente → executor dedicado → cofre e transporte autorizados → motor comercial → operações PostgreSQL restritas → Central de Leads, Meus Leads e diagnóstico. A execução desta fase tem apenas o caminho `runSimulatedServiceTick` com um horário de ocorrência, provedor fictício e PGlite em memória; não existe rota HTTP, tarefa agendada, configuração de produção ou cliente corporativo habilitado. A função de agendamento calcula o slot a partir de intervalo configurável (60–300 segundos). A aprovação no banco também exige o intervalo e aceita somente slots alinhados, não futuros, dentro de dois intervalos; uma rodada mais nova já aceita descarta a antiga. O transporte corporativo da Fase 21 continua bloqueado por constante independente de ambiente. A 031 não acrescenta modo de operação real, e o papel de serviço não pode ativar fonte ou se atribuir aprovação.

O motor `runCommercialCycle` da Fase 20.7, `SimulatedCommercialSource`, `McpVault`, os checkpoints e a reserva de `commercial_sync_runs` são reutilizados. A persistência de observações por responsáveis foi centralizada na nova rotina SQL privada `apply_owner_observation`, chamada pelo gravador fictício anterior e pelo executor sob a identidade de serviço. O fluxo anterior baseado em prova independente continua separado. A invalidação de segurança também usa uma rotina transacional compartilhada entre a simulação de segurança da 21.1 e os comandos novos. A separação atual de demanda/contato, comportamento de saída, retorno, encerramento e histórico imutável permanece; nenhuma nova função do CRM foi criada.

## Migration 031 e privilégio mínimo

- Papel PostgreSQL `master_mcp_service` é `NOLOGIN`, `NOINHERIT`, `NOSUPERUSER`, `NOBYPASSRLS`, sem capacidade de criar papéis, bases ou replicação. É a identidade de privilégios do executor. O teste PostgreSQL cria um login descartável independente com essa associação e sem sessão de usuário; o provisionamento de um login persistente só ocorrerá mediante aprovação da infraestrutura real. Não existe perfil ou conta operacional de serviço no cadastro. O papel não é membro de `master_app`, `master_mcp_runtime` ou dos demais papéis da aplicação.
- Schema privado `master_automation`, sem execução PUBLIC. Nenhuma tabela comercial, de usuários, vínculos, cofre, auditoria ou configuração foi concedida diretamente ao serviço. Funções `SECURITY DEFINER` com `search_path` fixo e permissões explícitas retornam somente as projeções necessárias. RLS nas tabelas novas e regras/ACLs anteriores preservadas. A autoridade de execução de funções é delimitada pelo seu código, companhia, reserva e geração; não é um privilégio de bypass do papel. Os helpers privados não podem ser chamados pelo serviço nem por usuários normais.
- `mcp_service_control`: aprovação de simulação, responsável técnico, intervalo e geração. Sem aprovação padrão. As funções de aprovação e parada de proprietário exigem sessão própria e `TECHNICAL_OWNER`, companhia 210917, fonte operacional simulada e aprovação vinculada ao proprietário atual. O serviço nunca altera vínculos, perfis, fontes aprovadas ou permissões administrativas. A perda da concessão do proprietário invalida a configuração, a reserva e as provas comerciais no banco; logout não interfere nas rodadas.
- `commercial_sync_runs`: acrescenta geração de aprovação, slot agendado, geração da credencial e latência máxima. Índice exclusivo de slot por conexão/geração, além da reserva de execução única da 029. O cursor paginado e os contadores da estrutura anterior continuam duráveis; novas rodadas podem recuperar a posição da execução interrompida.
- `mcp_credentials.generation` é uma UUID rotacionada automaticamente em alterações da credencial, validade ou status. Uma rodada ligada a uma geração não pode trocar silenciosamente para outra. `mcp_service_events` registra somente eventos técnicos padronizados, sem dados comerciais ou credenciais.
- Operações concedidas ao serviço: `reserve_run`, `check_run`, `take_credential`, `finish_refresh`, `finish_uncredentialed`, `known_contacts`, `eligible_managers`, `observe`, `unavailable`, `checkpoint`, `stop_service_run`. O serviço pode invalidar ou desligar a autorização de sua própria reserva, mas não aprovar, reativar ou indicar arbitrariamente um setor externo. `approve_simulation`, `owner_stop`, `diagnostics` são funções da aplicação técnica com validação de proprietário; ainda não há endpoint de escrita ou botão de ativação.

## Segurança da sincronização e OAuth

O executor exercita cada operação em transação curta com `SET LOCAL ROLE master_mcp_service`; transações do simulador limitam espera de lock e statement. A prova vigente, a conexão, a autorização técnica e a geração da credencial são verificadas novamente antes e depois de consultas e a cada persistência. Consultas individuais têm timeout de até 4,5 s; o orçamento total configurado não ultrapassa 55 s, incluindo aquisição/renovação da credencial e margem de encerramento. Uma espera excepcional de banco, suspensão do processo ou resposta em trânsito pode ultrapassar uma meta temporal; a reserva expirada e os controles de geração seguem bloqueando a aceitação de resultados. Os limites são de laboratório, não cotas do fornecedor.

O cofre AES-256-GCM utiliza contexto próprio da credencial fictícia de serviço, com companhia 210917 e leitura, para impedir uso de material de outras fases. A renovação usa margem configurável (90 s padrão), reserva durável de 15 s, prazo de consulta, validação do envelope cifrado e do grant fictício, persistência atômica de access e refresh rotacionados e verificação do novo estado. Recusa, token repetido, contexto errado e reserva expirada levam ao bloqueio ou à reautorização. Perda após resposta e antes de persistência conserva a reserva ambígua; o refresh anterior não é repetido. Nenhum token de outra aplicação é utilizado e não há credencial real nesta fase.

Uma rodada não interpreta ausência de lead de uma página como transferência ou encerramento. Descoberta por responsáveis autorizados, reconciliação dos conhecidos, limites de página, deduplicação, respostas antigas e reentry são preservados. O serviço não fornece `confirmedOutside` arbitrário; responsável desconhecido, ausente ou sem vinculação elegível bloqueia a fila, preservando histórico anteriormente verificado. A classificação explícita de responsável não comercial requer comprovação futura. O mecanismo registra estado observado, sem inventar autor/horário de origem. Nenhuma recuperação de mensagens ou conversas, anexos ou campos personalizados; a projeção descarta respostas extras.

Pausa, emergência, reautenticação e desconexão desativam fonte/escopo e aprovação, encerram reservas parciais, invalidam as provas correntes e eliminam grant local. O histórico comercial verificado permanece intacto. A parada de segurança exige nova decisão, sem retomada automática. Uma resposta eventualmente entregue ao fornecedor antes da interrupção não pode ser desfeita; as barreiras impedem sua persistência tardia. A remoção local de credenciais não equivale à revogação remota.

## Configurações do Sistema e prévia

Nas seções Sincronização e Diagnóstico, o proprietário vê identidade de serviço preparada/desativada ou aprovada apenas para simulação, intervalo, última rodada, sinal de execução recente/atrasado, última observação, duração, maior latência, contadores e cobertura das confirmações comerciais, inclusive vencidas/inválidas. As métricas são agregadas; nenhum ID externo, resposta bruta, token, chave ou conteúdo de atendimento sai no diagnóstico. A cobertura contabiliza os candidatos conhecidos em fila, com prova vigente e vínculo elegível, inclusive provas independentes anteriores. Uma ausência de rodada permanece sem medição. A prévia local usa as quatro identidades fictícias existentes e um exemplo de registro técnico simulado. Nenhum consentimento/credencial de serviço foi instalado na prévia em disco; seu agendamento permanece bloqueado.

## Estratégia futura de infraestrutura

O agendador deve fornecer o horário da ocorrência e disparar o serviço dedicado, usando o mesmo motor, sem sessão, navegador, LLM ou computador ligado. A configuração corporativa deverá ser revisada após confirmar plano Vercel Pro/Enterprise, região, limites de execução e consumo, disponibilidade de banco/pooler. Criar projeto dedicado e login de PostgreSQL de privilégio mínimo, instalar chaves próprias por ambiente, autenticar a origem do agendamento, manter rota privada ou autenticação de máquina, evitar sobreposição e validar idempotência. Somente em uma fase autorizada será permitido acrescentar o adaptador de rede homologado, o modo de operação real e o mecanismo explícito de ativação pelo proprietário. Nesta fase não há caminho para ativar MCP real nem mediante variável de ambiente incorreta. O job existente de lembretes `/api/jobs` permanece independente.

## Riscos e pendências reais

- Limpeza dos quatro registros OAuth antigos ainda sem confirmação. Nenhum novo contato com suporte foi realizado.
- Prova de consentimento Somente leitura para a companhia 210917, identificação confiável do grant, schemas e respostas correntes, rotação real, revogação, limites e eventuais mudanças do fornecedor continuam sem homologação.
- A extensão da credencial a toda a companhia é risco residual. A exclusividade comercial por responsável é um critério operacional a comprovar, suspender se mudar e revalidar antes de ativação. As funções da base e o transporte continuam com execução real bloqueada.
- Provar a capacidade e cobertura em 5 min com latências reais (a 20.7 demonstrou vencimentos a 500/1.000 leads em certos cenários). A latência exibida é observação do laboratório; não significa SLA do fornecedor.
- Aprovar projeto/ambiente de homologação e produção, login de serviço, acesso seguro ao cofre e retenção/backup, autenticação do agendador, execução real, operação de emergência e monitoramento/alertas. O modo real e os respectivos ACLs/RLS devem ser revisados antes de liberar a conexão; o estado `SIMULACAO` não autoriza operação externa. Nenhum estado real foi habilitado. O gerenciamento futuro de múltiplas demandas e Adicionar ao Funil continuam fora do escopo.

## Arquivos

- `db/migrations/031_mcp_automated_service.sql` (novo).
- `lib/server/mcp-automated-service.ts` (novo), `lib/server/simulated-commercial-history.ts`, `lib/server/mcp-safety-simulation.ts`.
- `lib/technical-settings.ts`, `lib/server/technical-settings.ts`, `components/master/technical-settings.tsx`.
- `tests/mcp-automated-service.test.ts` (novo), `scripts/homologate-postgres.ts`, `scripts/review-commercial-leads.ts`.
- `docs/mcp-fase-22.md` (novo), `docs/continuidade-integracao-maju.md`.

## Validação final

| Verificação | Resultado local |
|---|---|
| `pnpm.cmd run test` | **230 aprovados** (220 anteriores + 10 novos), zero falhas, ignorados e cancelados; 89,6 s. |
| `pnpm.cmd run typecheck` | Código 0. |
| `pnpm.cmd run lint` | Código 0. |
| `pnpm.cmd run build --webpack` | Código 0, Next.js 16.3.4; aviso de depreciação de `module.register()` do Node, sem erro de aplicação. |
| `pnpm.cmd exec tsx scripts/homologate-postgres.ts 'C:/Program Files/PostgreSQL/17/bin'` | Código 0. Migrations 001–031, restauração de backup fictício, RLS, ACLs, perfis, identidades, histórico, cofre, reserva, login de serviço independente, rotação, tentativa de reuso e desligamento. Cluster local descartável encerrado. |
| `git diff --check` | Código 0, avisos usuais de conversão de fim de linha do Windows. |

As dez provas adicionais incluem bloqueio padrão, tentativa de acesso indevido, execução sem sessão pessoal, isolamento comercial, idempotência, concorrência com pausa e resposta tardia, rotação concorrente e rejeição de refresh reutilizado, recuperação de checkpoint e substituição de geração, perda de persistência do refresh, alteração da credencial entre a rotação e sua utilização, revogação do proprietário, falha transitória seguida de recuperação, recusa de origem e desligamento emergencial. Os 220 testes anteriores, incluindo a capacidade simulada e a proteção do histórico e dos usuários, foram preservados. No ensaio intermediário, a expressão regular de validação do envelope causou uma falha de renovação; foi corrigida e a nova validação integral passou, inclusive no PostgreSQL 17.

Prévia local em `http://127.0.0.1:3101`, utilizando a fixture visual existente com banco descartável. Desktop 1440 × 900 e celular 390 × 844 conferidos nas seções Sincronização e Diagnóstico. Exemplo fictício: 7 observações, 1 falha, 1 descarte, duração de 13 s, maior latência de 1.200 ms, 6 de 7 confirmações válidas no momento da inspeção e agendamento bloqueado. Esses números são amostra de interface, não medição real. A validade das provas expira normalmente após cinco minutos na prévia, sem uma nova sincronização automática fictícia. O ensaio HTTP da aplicação confirmou código 200 nas duas consultas técnicas para o proprietário e código 403 para ADMIN comercial e ambos os vendedores; a projeção é agregada e permanece com zero ferramentas reais autorizadas.

Estado final previsto e conferido em Git: mesmo HEAD `578470b199d68ca28969d3d5d6b02f35386153dd`, branch `feature/maju-mcp-integration`, 8 arquivos rastreados modificados e 4 arquivos novos, sem exclusões e sem staging. As migrations 001–030 não foram modificadas. Nenhum commit, push, merge, deploy, agendamento externo ou acesso de produção. Aguardando aprovação para consolidação local.
