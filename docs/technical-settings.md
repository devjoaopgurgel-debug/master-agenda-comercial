# Configurações do Sistema

A Central é acessada pelo menu da identidade técnica em **Configurações do Sistema**. A navegação interna reúne Visão geral, Integrações, Vinculação de usuários, Sincronização, Permissões técnicas, Segurança, Logs e auditoria e Diagnóstico. João Pedro é a identidade prevista para o pacote técnico. Georgianna e todos os ADMINs ativos têm a mesma supervisão comercial na [Central de Leads](commercial-lead-center.md). Desde a migration 030, esse acesso deriva do papel ADMIN e da sessão vigente. Somente o proprietário técnico recebe concessão individual.

## Consultas locais

| Seção                           | Dados disponíveis                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Visão geral e Integrações       | Cadastro local da companhia prevista 210917, estado gravado, ativação, aprovação da fonte e data do último evento de auditoria. A conexão permanente fica indisponível nesta fase.                                                                                                                                                                              |
| Vinculação de usuários          | Vínculos e vigência, identificador externo, identidade interna e classificação derivada do perfil atual. Um ADMIN ativo vinculado recebe a classificação de supervisão. Um vendedor ativo recebe a classificação de vendedor. Os demais aparecem fora da operação de leads. O vínculo não atesta o departamento externo nem altera permissões. |
| Sincronização                   | Estado desativado e disponibilidade futura de frequência, próximas execuções, processamento, falhas e histórico.                                                                                                                                                                                                                                                |
| Permissões técnicas e Segurança | Concessões efetivas, capacidades previstas e procedimentos aplicáveis. A recuperação privilegiada continua no procedimento homologado da Fase 02.                                                                                                                                                                                                               |
| Logs e auditoria                | Eventos administrativos tipados gravados para a companhia prevista, com data em horário de Brasília e nome interno do responsável. Há filtro por tipo e paginação de até 15 registros por página. O modelo atual registra o acontecimento administrativo, sem resultado de execução externa ou identificador de correlação.                                     |
| Diagnóstico                     | Verificação da API autenticada e do caminho de leitura do cadastro no banco conectado.                                                                                                                                                                                                                                                                          |

### API e banco

Os endpoints de leitura seguem a rota GET `/api/technical/:aba`. As chaves são `visao-geral`, `integracoes`, `vinculos`, `sincronizacao`, `permissoes`, `seguranca`, `auditoria` e `diagnostico`. `vinculos` aceita `page` e `auditoria` aceita `page` e `action`. Os demais parâmetros e duplicatas são rejeitados. Identidades, companhia e alcance dos dados são resolvidos pelo servidor ou pela projeção SQL. As respostas de sucesso são privadas e não armazenáveis em cache.

A migration 020 depende de 018 e 019. Ela cria quatro funções de consulta com colunas explícitas, `search_path` restrito, validação da sessão vinculada à identidade técnica e `EXECUTE` para `master_app`. Esse papel continua sem acesso direto às tabelas privadas e sem escrita no histórico. A migration não insere configurações, eventos ou concessões. A consulta de auditoria não cria eventos. Novas operações administrativas deverão gravar eventos reais na mesma transação das respectivas alterações.

Em homologação, aplicar 018, 019 e 020 em ordem pelo procedimento habitual de migrations para uma base que ainda esteja na 017. Em uma base descartável já homologada até 019, aplicar somente 020, com o proprietário das estruturas privadas usado nas fases anteriores. Reproduzir a verificação de grants, projeções e papéis com o roteiro em [Fundação de dados da Central de Leads](commercial-lead-foundation.md#reproduzir-a-homologação).

### Decisões antes de ativar a integração

- Homologar a exclusividade comercial por ID de responsável. A autorização Somente leitura abrange a companhia inteira.
- Aprovar o fluxo corporativo de OAuth, as responsabilidades pela recuperação e a distinção entre desconectar localmente e revogar no fornecedor.
- Homologar os vínculos exclusivos, o contrato de sincronização, a frequência e as cotas antes de permitir uso real.
- Aprovar a política de retenção. A proposta é rever dados comerciais e distribuição identificável após 12 meses, eventos e logs operacionais após 30 dias e auditoria de segurança após 12 meses. A preservação prolongada de indicadores anonimizados e o tratamento de backups também exigem aprovação. Nenhum descarte automático está implementado.

A homologação externa e a ativação dependem de aprovação posterior. A interface desta fase não envia requisições ao BotConversa, não gerencia credenciais nem registra execuções de sincronização.

## Atualização da fase 20.4

A projeção comercial_mapping_directory mostra confirmação de exclusividade, suspensão e encerramento por vínculo. O resumo commercial_sync_summary expõe somente o último ensaio técnico e contadores. O serviço de administração é restrito ao TECHNICAL_OWNER e à simulação, com diretório fictício e validação explícita por ID. A estratégia está desabilitada para a operação real. Consulte [o runbook 20.4](mcp-fase-20-4.md).
