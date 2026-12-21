# Central de Leads Comercial

A Central reúne a Visão geral, as Pendências, os Distribuídos, o Atendimento próprio e o Histórico. A distribuição continua a cargo da supervisão no BotConversa. Na Master Agenda, a supervisão pode assumir uma demanda e devolver o atendimento próprio à fila local. Essas ações conservam o responsável da origem e registram autor, horário e tipo no histórico.

## Indicadores e filtros

| Indicador                         | Definição                                                                                                                                                                                                                                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Recebidos                         | Demandas únicas pela data da captação. Com um vendedor selecionado, restringe a contagem às demandas também encaminhadas a ele com confirmação no período.                                                                                                                                        |
| Aguardando distribuição           | Visão corrente das demandas abertas atribuídas à supervisão vinculada, com atribuição conhecida e fora do atendimento próprio. Uma informação vencida retira a demanda da fila ativa até nova confirmação comercial.                                                                                 |
| Atendimento próprio               | Visão corrente das demandas abertas atribuídas à supervisão e classificadas localmente como atendimento próprio.                                                                                                                                                                                  |
| Distribuídos                      | UUIDs distintos com encaminhamento confirmado para vendedor vinculado no período.                                                                                                                                                                                                                 |
| Eventos de distribuição           | Encaminhamentos confirmados no período. Excluem autoatribuições e encaminhamentos sem vendedor comercial identificado.                                                                                                                                                                            |
| Redistribuições e devoluções      | Eventos confirmados entre vendedores distintos, ou de um vendedor para a supervisão, respectivamente. A tabela atribui a redistribuição ao destinatário e a devolução ao vendedor anterior.                                                                                                       |
| Encerrados                        | Demandas únicas com evento de encerramento confirmado no período. Com vendedor selecionado, usa o responsável anterior do evento. O encerramento não contabiliza venda.                                                                                                                           |
| Tempo até a primeira distribuição | Média e mediana entre uma entrada confirmada na fila e o primeiro encaminhamento confirmado da demanda, quando esse encaminhamento pertence ao período selecionado. A data de captação não preenche horários faltantes.                                                                           |
| Espera das pendências             | Média e mediana desde a entrada mais recente na fila, separadas por horário confirmado na origem, horário de detecção e horário de retorno local. A distribuição em faixas usa somente a amostra confirmada. Demandas sem evidência temporal aparecem na fila e ficam fora das amostras de tempo. |
| Evolução e composição             | Recebimentos e distribuições únicas por dia. Uma redistribuição em outro dia pode aparecer de novo na série. A composição inclui somente demandas comerciais abertas com confirmação vigente.                                                                                                                       |

A participação por vendedor usa os eventos confirmados como denominador. Uma demanda redistribuída pode aparecer para mais de um vendedor na tabela. A coluna de demandas únicas é deduplicada por vendedor. Os gráficos e a tabela medem distribuição de atendimentos.

Os períodos usam a data operacional de Fortaleza. O início é inclusivo e o fim é o início do dia seguinte. O período, o segmento, o serviço, o vendedor, o estado atual e a busca são validados no servidor. Busca por nome ou início do UUID interno. As filas atuais são independentes de período e vendedor. A composição do dashboard conserva essa mesma regra. Em Distribuídos, o período e o vendedor filtram o encaminhamento. A lista também apresenta encaminhamentos detectados, marcados explicitamente, e pode mostrar um responsável atual diferente do destinatário histórico. O histórico usa o horário registrado do evento quando disponível, ou o horário de detecção identificado como tal.

## Acesso e consistência

- **Consulta** exige sessão vigente e `leads:read`. Todo ADMIN ativo, inclusive o proprietário técnico, recebe essa capacidade com sessão válida. A RLS limita a leitura a fontes aprovadas e bloqueia fontes desabilitadas por segurança.
- **Operação** exige `leads:self-service`. A função de banco delimita as duas transições, valida a atribuição à própria supervisão, revalida fonte e vínculo e exige observação confirmada dentro dos últimos cinco minutos. O intervalo é um limite técnico conservador para operações locais e depende de homologação com a fonte real. Não representa SLA comercial nem prazo de atendimento.
- A função bloqueia a demanda durante a transição e grava classificação e evento na mesma transação. A versão permite rejeitar comandos de uma tela desatualizada. O UUID de solicitação permite repetir uma chamada sem repetir a alteração ou o evento.
- Um estado de origem aceito que mude o responsável, encerre a demanda ou a encaminhe para outro setor invalida a classificação local. Informação vencida oculta a demanda das filas e bloqueia operações. O histórico comercial verificado permanece independente. Um futuro consumidor deverá validar a origem e ordenar as atualizações antes de atualizar o estado e inserir o evento na mesma transação.
- O histórico usa snapshots verificados da identidade comercial na data do evento. Os nomes e tipos preservados são consultados independentemente dos vínculos atuais.

## Rotas e migration

- `GET /api/leads/{visao-geral|pendencias|distribuidos|atendimento-proprio|historico}`.
- `GET /api/leads/demandas/{id}` com paginação do histórico da demanda ativa.
- GET /api/leads/historico/{id} com consulta independente do histórico comercial preservado.
- GET /api/meus-leads para o vendedor autenticado, restrita às próprias demandas vigentes.
- `POST /api/leads/demandas/{id}/assumir` e `POST /api/leads/demandas/{id}/retornar`. O corpo aceita somente a versão observada e o UUID da solicitação.

A migration `021_commercial_lead_workspace.sql` depende de 018–020. Ela adiciona versão, índices, projeções de leitura com RLS, funções restritas e trigger de reconciliação. Preserva tabelas e eventos existentes. Os identificadores externos de contatos, atendimentos e autores permanecem fora dos retornos da aplicação.

## Homologação e pendências

`tests/fixtures/commercial-leads.ts` prepara dados exclusivamente fictícios. O roteiro PostgreSQL em cluster descartável verifica as migrations até 028 com proprietário, usuário de aplicação e papéis separados. A prévia visual usou PGlite novo em loopback. `LEADS_LOCAL_PREVIEW=1` identifica a demonstração somente com PGlite local, URL de loopback e sem banco remoto. A variável não cria registros.

O modelo contém nome, segmento, serviços e data do evento. Telefone, quantidade de convidados e espaço dependem da aprovação da coleta e de uma fonte confiável. Os detalhes e o histórico ficam disponíveis dentro da Central, sem visualização de conversas.

Antes de qualquer integração real, homologar fonte, exclusividade comercial dos responsáveis, mapeamentos, taxonomia, origem e precisão dos eventos, recuperação, frequência e retenção. O BotConversa não é consultado, e a aplicação não agenda nem executa captação ou sincronização nesta fase.

## Continuidade da integração

A atualização automática de todas as listas e detalhes utiliza o mesmo controlador. Intervalo de 30 segundos, timeout de 10 segundos, cancelamento de consulta substituída, invalidação dos dados em erro, offline, aba oculta e pagehide, nova consulta em pageshow e retorno à aba. Uma confirmação de ação só pode ser executada com o resultado atual da lista e um token de validade em memória. A operação ainda é validada no banco.

A migration 028 restringe a fonte à companhia 210917, elimina a leitura de eventos antigos sem histórico verificado, protege eventos e snapshots confirmados e grava a classificação local e o histórico em uma única transação. A confirmação de escopo é invalidada também por alterações nos dados e identificadores comerciais. Não há preenchimento retroativo.

O gravador de observações simuladas exige prova explícita do setor, identificação e vínculo presentes em dados de teste, e roda exclusivamente com PGlite em memória, sem banco remoto. A resposta real de get_subscriber ainda não permite comprovar o setor. A integração real permanece desativada.

Consulte [continuidade da integração](continuidade-integracao-maju.md) para resultados, limites e próximos passos.

## Fase 20.4

A estratégia candidata por responsável comercial exclusivo foi preparada exclusivamente para simulação. Ela exige confirmação individual pelo proprietário técnico, ID estável, vínculo elegível, estado de autorização simulado e observação vigente de até cinco minutos. A prova independente anterior continua preservada. A nova migration 029 mantém a Central e Meus Leads isolados, inclusive após suspensão, perda de autorização e substituição de vínculo. O catálogo histórico indica que a origem oferece responsável e estado do atendimento, enquanto o controle comercial depende da regra operacional aprovada e da futura homologação. Consulte [o runbook 20.4](mcp-fase-20-4.md).
