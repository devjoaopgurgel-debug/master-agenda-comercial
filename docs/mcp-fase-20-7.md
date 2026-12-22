# Fase 20.7 — Otimização da sincronização e identidade das demandas

## Estado e escopo

Base consolidada local `88115ea607ba80723855009a13553cc8a15a3a85`, branch `feature/maju-mcp-integration`, inicialmente limpa. Release conhecida em produção `129dd21`, sem consulta remota. A Fase 20.6 do CRM WEB apontou o risco de esgotamento do orçamento e a ambiguidade do identificador da demanda. A documentação de continuidade registra a conclusão da 20.5.3-A/B e da 20.5.5, com 197 testes gerais e 24 verificações direcionadas da consolidação.

Foram revisados os runbooks 20.4, 05A e 05B.2, a Central de Leads, as Configurações do Sistema, o roteiro histórico de release e o catálogo local de 64 ferramentas da Missão 07. A integração continua em ambiente simulado. Nenhuma chamada externa, OAuth real, alteração de perfil, migration nova, commit, push, deploy ou agenda periódica.

### Compatibilidade com a migration 030

O reconciliador anterior e o novo gravador/sincronizador já aceitam perfis internos ativos ADMIN e VENDEDOR. O ADMIN é apto a receber uma atribuição comercial válida somente após vinculação por ID e confirmação de exclusividade. A migration 030 preserva a associação, o estado e o histórico comercial comprovados, invalida a prova corrente nas alterações de identidade relevantes, deriva a supervisão de sessão ADMIN vigente e mantém a concessão técnica individual. O proprietário técnico continua exclusivo; a equivalência de administradores foi ensaiada com dados fictícios. A 030, o modelo de papéis, ACLs, RLS, cofre OAuth, ações locais e interface de vendas não foram alterados nesta fase.

## 20.7.2 — Ciclo com orçamento independente

A versão anterior percorria até 60 detalhes conhecidos antes de iniciar as buscas. Em 4,5 s por consulta, somente os detalhes poderiam consumir 270 s. Os seis lotes de busca acrescentariam 27 s, acima da reserva de 55 s.

O novo motor `lib/server/mcp-commercial-cycle.ts` é compartilhado pelo adaptador PGlite de teste e pelos testes de capacidade com relógio virtual. Ele utiliza relógio monotônico para o orçamento e data UTC da observação no início de cada consulta, conservadora em relação à chegada da resposta. O caller `mcp-commercial-sync.ts` continua restrito a PGlite em memória e fixtures, com comprovação de contexto 210917/Somente leitura, fonte aprovada, conexão operacional e modo SIMULACAO. Nenhuma rota ou agendamento de integração foi acrescentado.

| Atividade | Proposta inicial |
|---|---:|
| Consultas pontuais de conhecidos | 24 s |
| Descoberta, incluindo reconsulta de conflito | 18 s |
| Persistência, consultas locais e checkpoints | 8 s |
| Reserva de encerramento | 5 s |
| Total máximo configurável | 55 s |

O timeout de cada consulta continua em até 4,5 s. O motor só inicia uma nova consulta se a janela da fase e da execução puder acomodar o timeout integral, evitando uma falha artificial por iniciar uma consulta já sem tempo suficiente. Os limites são opções validadas do laboratório (`timing`, `knownBatch`, `discoveryPages`). Por padrão, 60 itens conhecidos e seis páginas; máximos de 100 itens e 20 páginas para ensaios. O intervalo proposto continua 60 s, a interface 30 s e a prova comercial vigente cinco minutos. Nenhum desses números constitui uma garantia do fornecedor.

- A primeira seleção de conhecidos avança o cursor circular por UUID e as seguintes intercalam essa rotação com a observação mais antiga. Um contato problemático não mantém todo o lote preso no mesmo identificador. A consulta local devolve somente dois recortes limitados por lote e não lê conteúdo comercial.
- Metade do orçamento de persistência fica reservada para descoberta; o tempo de persistência não utilizado na primeira fase pode ser aproveitado pela segunda. O limite geral impede iniciar trabalho adicional quando resta a margem de encerramento. Não há concorrência de chamadas à origem.
- Descoberta alterna IDs de vínculo elegíveis mesmo quando há múltiplas páginas. A continuação numérica de cada vínculo permanece no ledger; uma página só avança após tratar todas as linhas. Falha mantém sua página, com rotação para outros responsáveis. Uma varredura concluída volta à página 1 nos ciclos seguintes. URLs retornadas em `next` não são seguidas.
- Observações positivas e completas de busca atualizam também contatos conhecidos ainda não atendidos pela reconciliação direta. Duplicatas com estado e responsável iguais são descartadas sem nova gravação. Divergência de responsável **ou** estado aberto/encerrado exige nova consulta pontual. Se ela falhar ou faltar tempo, a confirmação daquele contato é invalidada na reserva vigente. A falha direta anterior bloqueia reaproveitamento de uma página do mesmo ciclo, por prudência.
- Ausência em busca, resposta incompleta e vencimento não fabricam atribuição, transferência ou encerramento. Consulta pontual malsucedida marca o estado desatualizado, sem renovar o horário nem alterar a atribuição. A condição temporal protege observações mais novas.
- O checkpoint de conhecida e a posição de descoberta são gravados durante a execução, após a unidade tratada, usando o ledger privado da 029. Só o ID da reserva atual, em execução e não vencida, pode avançar a posição. A conexão é revalidada nos checkpoints intermediários. Interrupção antes do checkpoint repete a unidade anterior em vez de pulá-la. Persistências anteriores continuam sujeitas a deduplicação, verificação de data e histórico transacional.
- Um resultado parcial indica trabalho ainda não demonstrado como completo, inclusive quando páginas positivas cobriram todos os conhecidos observáveis mas o lote pontual foi limitado. Métricas técnicas de tempo e contagem ficam na saída do ensaio, sem dados pessoais ou respostas brutas.

O tempo monotônico, a margem de encerramento, o timeout das fixtures e a reserva no PostgreSQL são barreiras complementares. Esperas locais de banco ou suspensão do processo não podem ser interrompidas de forma absoluta pelo relógio JavaScript. Uma transação de segurança ou conclusão de checkpoint pode terminar depois do orçamento da fase; nenhuma nova unidade é iniciada com orçamento esgotado. Fencing e ordem de bloqueios evitam gravar sobre uma reserva mais nova. Antes de operação serverless, homologar limites de espera do banco, duração de função, cancelamento HTTP real, cotas e estratégia de recuperação. O ledger conserva checkpoints e contadores em execução interrompida; a reserva expirada é encerrada na próxima tentativa.

## 20.7.3 — Capacidade e desempenho simulado

Os cinco testes de volume exercitam o mesmo motor por doze ciclos virtuais espaçados em 60 s, em três latências fixas cada. Cada cenário tem carteira inicialmente conhecida, distribuída entre responsáveis fictícios, mais um novo contato no último responsável, após os existentes na ordenação da fixture. A busca entrega até 30 linhas por página; o custo artificial de persistência é 8 ms por observação, 2 ms por checkpoint e 10 ms por leitura local de lote. Nenhum contato, chamada ou latência é do BotConversa real.

### Resultados finais da suíte (segundos virtuais)

| Leads ativos iniciais | Responsáveis | Latência | Máx. consultas/ciclo | Mín. páginas/ciclo | Máx. duração do motor | Novo lead aplicado | Todos os responsáveis visitados | Todos os conhecidos observados pela primeira vez | Máx. vencidos | Ciclos parciais |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 50 | 3 | 0,1 | 54 | 3 | 5,9 | 5,8 | 5,8 | 5,5 | 0 | 0/12 |
| 50 | 3 | 1,2 | 20 | 3 | 24,5 | 24,5 | 24,4 | 24,5 | 0 | 12/12 |
| 50 | 3 | 4,5 | 8 | 3 | 36,4 | 36,4 | 36,3 | 36,4 | 0 | 12/12 |
| 100 | 5 | 0,1 | 65 | 5 | 7,5 | 7,5 | 7,4 | 7,4 | 0 | 12/12 |
| 100 | 5 | 1,2 | 22 | 5 | 27,3 | 27,3 | 27,1 | 27,3 | 0 | 12/12 |
| 100 | 5 | 4,5 | 9 | 4 | 41,2 | 87,2 | 87,1 | 87,2 | 0 | 12/12 |
| 250 | 8 | 0,1 | 66 | 6 | 8,3 | 127,0 | 66,9 | 120,9 | 0 | 12/12 |
| 250 | 8 | 1,2 | 23 | 6 | 29,1 | 145,4 | 83,2 | 129,7 | 0 | 12/12 |
| 250 | 8 | 4,5 | 9 | 4 | 41,5 | 220,6 | 101,3 | 220,6 | 0 | 12/12 |
| 500 | 12 | 0,1 | 66 | 6 | 8,4 | 187,5 | 68,2 | 187,5 | 0 | 12/12 |
| 500 | 12 | 1,2 | 23 | 6 | 29,2 | 208,3 | 88,9 | 208,3 | 0 | 12/12 |
| 500 | 12 | 4,5 | 9 | 4 | 41,5 | 340,9 | 161,3 | 340,9 | 116 | 12/12 |
| 1.000 | 20 | 0,1 | 66 | 6 | 8,5 | 367,4 | 186,9 | 367,4 | 222 | 12/12 |
| 1.000 | 20 | 1,2 | 23 | 6 | 29,2 | 386,0 | 203,2 | 386,0 | 280 | 12/12 |
| 1.000 | 20 | 4,5 | 9 | 4 | 41,5 | 581,2 | 281,3 | 581,2 | 585 | 12/12 |

Tempos de descoberta e varredura são cumulativos desde o primeiro ciclo, incluindo as pausas virtuais. A visita ao responsável significa resposta positiva da primeira página, enquanto a observação de toda a carteira pode exigir outras páginas e consultas pontuais. A medição de vencimento é o maior número de conhecidos cuja confirmação tinha passado de cinco minutos (ou fora invalidada) ao término dos ciclos. O tempo do motor inclui consultas, persistência simulada e checkpoints, excluindo criação e conclusão final da reserva no banco. Nos 15 cenários não houve falha simulada de origem; os ciclos parciais refletem os orçamentos ou lotes limitados. Os testes adicionais introduzem uma página inválida, falha de detalhe, conflito de observações, interrupção no checkpoint e persistência mais lenta, com asserções de recuperação, bloqueio e continuidade.

Resultados: em todas as combinações houve descoberta em cada ciclo, todos os responsáveis foram visitados, todos os conhecidos iniciais receberam ao menos uma observação e o novo lead foi descoberto. O custo de uma carteira de 500 sob latência de 4,5 s já provocou expiração. Em 1.000, todos os cenários tiveram vencimentos; no mais lento, 585 registros. A segurança oculta os vencidos. A operação de 1.000 leads e a de 500 com alta latência precisam de redimensionamento; não autorizar o volume real com base nestas fixtures. Os resultados de 50–250 são somente referência de laboratório. Medir p50/p95/p99, volume por responsável, cotas, recuperação após interrupção, cobertura no intervalo de vigência e pressão do banco. Avaliar cobertura positiva antes de consultas pontuais e ajuste dos lotes dentro das cotas aprovadas; concorrência real continua pendente de autorização e medição.

## 20.7.4 — Identidade e histórico

O schema histórico de `search_subscribers` entrega o ID do contato, nome, responsável e estado de caso. `get_subscriber` recebe `subscriber_id` e retorna dados semelhantes mais campos extensos. Nenhum apresenta um ID inequívoco da oportunidade comercial. Mesmo `chat_id` identifica conversa e não comprova um evento ou negociação. A identidade automática atual `mcp-subscriber:<id>` continua limitada a uma demanda interna inequivocamente associada ao contato por conexão. Um contato novo gera um UUID local quando está aberto, comercial e atribuído a responsável exclusivamente vinculado.

- Mudança de responsável, atualizações de nome, encerramento e reabertura não criam automaticamente uma segunda demanda. O histórico registra transições observadas no estado, sem autoria ou horário original inventados.
- Se mais de uma demanda interna tiver o mesmo contato, a nova observação não seleciona uma delas. As filas ativas ambíguas são invalidadas, com guarda temporal. Identificadores, responsável registrado, último horário e snapshots permanecem preservados. Um vínculo desconhecido ou sem exclusividade permanece bloqueado.

Proposta futura, dependente de aprovação: separar referência de contato (fornecedor, companhia, subscriber_id, canal quando necessário), identificação interna do ciclo de atendimento e UUID da demanda comercial. Ciclo pode apontar para zero ou mais demandas explicitamente correlacionadas. Separar o histórico de atribuição observado do histórico de negociação da demanda. Uma reabertura comprova mudança do estado de atendimento e não determina se a negociação é nova. Somente um evento de negócio inequívoco ou uma identidade estável homologada permite associar uma nova oportunidade. Quando o sinal for ambíguo, pausar a associação automática, preservar os registros anteriores e evitar incorporar dados ao histórico errado. Qualquer futura alteração estrutural exige modelo, estratégia segura de migração dos vínculos históricos e aprovação específica. Não há nova etapa manual imposta à Georgiana e não foi introduzida migration.

## 20.7.5 — Dados e segurança

O adaptador mantém apenas o ID estável, nome, responsável, estado, identidade da demanda e data da observação. Campos pessoais não necessários e conteúdo bruto são descartados por projeção do adaptador. Segmento, serviços e data do evento vêm de informação comercial previamente comprovada de forma independente. Quando há prova existente, a nova observação mínima preserva os metadados correspondentes; se o estado perdeu a prova, restaura o último snapshot comercial imutável. Um campo sem snapshot ou prova recuperável permanece opcional. A saída confirmada preserva o snapshot vigente anterior, sem importar campos do atendimento externo. Na reentrada usa-se uma nova observação comercial e a última prova verificada. Alterações mutáveis sem evidência não se tornam fatos verificados.

O catálogo histórico também confirma paginação de `search_subscribers` e `list_managers`, filtro por responsável em `search_subscribers` e detalhes por ID em `get_subscriber`. `list_companies` e `get_connection_info` aguardam prova de companhia e consentimento no real. Nenhuma dessas ferramentas permite projeção seletiva declarada de campos no servidor. `get_subscriber` pode trazer campos personalizados que contenham mensagens ou dados não comerciais. O descarte local não impede exposição transitória ao transporte. O MCP possui alcance corporativo; a exclusividade é uma regra operacional interna que pode precisar de suspensão. A origem e a estratégia real devem ser homologadas com dados fictícios, sem importar mensagens ou conversas, após autorização específica.

RBAC da migration 030, RLS, validade, verificações de sessão, ACLs, isolamento de vendedores, cofre OAuth, leases e histórico verificado permanecem. Autorização histórica ampla, limpeza de quatro registros OAuth e compatibilidade do cliente próprio ainda são pendências externas. Não houve registro de cliente, uso de token, consulta ao MCP real ou mudança de dados no BotConversa.

## 20.7.6 — Validação e próximos passos

| Validação | Resultado |
|---|---|
| Suíte geral | **212 aprovados, zero falhas, zero ignorados**, aproximadamente 64,9 s. Todos os 197 existentes preservados e 15 adicionados. |
| Capacidade | 5 testes de volume com 15 combinações, mais 6 cenários de controle virtual (orçamento, prioridades, persistência lenta, falha, interrupção, conflito). |
| Banco fictício | 4 testes adicionais de integração, incluindo metadados/reentrada, ambiguidade, checkpoint durável e timeout individual. |
| Typecheck | Código 0 |
| Lint | Código 0 |
| Build Next.js 16.3.4 Webpack | Código 0; aviso de depreciação do Node, sem erro de aplicação |
| PostgreSQL 17 | Código 0, cluster descartável loopback, migrations 001–030, backup/restauração, RLS, ACLs, sessões, cofre, história, concorrência e reserva única; servidor encerrado |
| Git diff --check | Código 0, avisos de conversão de fim de linha do Windows |

Arquivos de código: `lib/server/mcp-commercial-cycle.ts` (novo), `lib/server/mcp-commercial-sync.ts`, `lib/server/mcp-commercial-simulation.ts`, `lib/server/simulated-commercial-history.ts`, `tests/commercial-sync-capacity.test.ts` (novo) e `tests/commercial-mcp-sync.test.ts`. Documentação: este arquivo e `docs/continuidade-integracao-maju.md`. Nenhuma migration histórica ou camada administrativa alterada. HEAD mantido, mudanças locais para revisão.

Próxima etapa recomendada: aprovar a revisão local e a proposta de identidade antes de implementar persistência de múltiplas demandas. Confirmar a limpeza de OAuth anterior, autorizar a homologação corporativa 05B.2/05B.3 e aprovar separadamente as ferramentas e testes controlados 05C. Medir a cobertura de observações e definir cotas e critérios de ativação. A sincronização real, as alterações remotas e qualquer publicação exigem aprovação posterior.
