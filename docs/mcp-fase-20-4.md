# Fase 20.4 — Preparação de sincronização comercial por responsável exclusivo

## Decisão operacional e limite de confiança

Em 20/12/2026, após a missão anterior, João Pedro informou que a conta BotConversa não possui departamentos cadastrados. Georgiana distribui manualmente as demandas pela Inbox e atende exclusivamente assuntos comerciais, assim como os vendedores comerciais. A estratégia aprovada para estudo local reaproveita os responsáveis da origem e dispensa novas tarefas dos atendentes, etiquetas, campos ou departamentos.

O identificador estável de responsável do BotConversa, combinado com uma vinculação administrativa individual e uma declaração explícita de exclusividade, passa a ser a prova operacional candidata para a Master Agenda. Não é uma prova independente fornecida pelo BotConversa. A autorização MCP de leitura abrange a companhia 210917 inteira. A verificação, filtragem e restrição são internas à Master Agenda, antes de persistir ou exibir informações. A estratégia ainda depende de homologação e aprovação explícita.

As provas independentes existentes, a validade de cinco minutos e os controles das migrations 019–028 foram preservados. Nenhuma vinculação antiga é automaticamente convertida em exclusiva. O novo modo da migration 029 começa em DESABILITADA; sua única outra opção é SIMULACAO. Não existe modo de ativação real ou agendador nesta entrega.

### Matriz de comportamento

| Observação válida | Efeito |
|---|---|
| ID de Georgiana confirmado para o perfil ADMIN | Pendências comerciais, com possibilidade de assumir localmente. |
| ID de vendedor comercial confirmado | Visível ao vendedor correspondente e à supervisão autorizada. |
| Nova atribuição entre dois responsáveis comerciais comprovados | Somente novo responsável vê a demanda na área pessoal. Registro detectado da transição, sem hora original ou autor inventados. |
| Retorno ao responsável da supervisão | Retorno à fila, respeitando classificação local e mudança de responsável. |
| Responsável explicitamente confirmado como não comercial no ensaio | Ocultar de todas as filas ativas, registrar saída somente com prova anterior vigente e snapshot comercial anterior. |
| Responsável desconhecido, não vinculado, suspenso, encerrado, sem responsável ou incompatível | Bloquear visibilidade ativa. Nenhum setor específico é inferido. |
| Encerramento confirmado | Retirar das filas, manter histórico verificado. |
| Retorno comercial | Nova observação consciente da atribuição e vinculação; nenhum evento produzido fora do Comercial é importado. |

A primeira observação de um vendedor é uma atribuição detectada. A captação é o momento em que a Master Agenda observou pela primeira vez a demanda comercial, sem reconstituir a chegada original no BotConversa. As distribuições, redistribuições e encerramentos inferidos de transições têm fonte OBSERVACAO, ocorrido e autor nulos; os indicadores de eventos confirmados da origem permanecem separados.

## Administração das vinculações

- A conta técnica designada (TECHNICAL_OWNER) consulta o diretório simulado e realiza os ensaios exclusivamente por sessão vigente. Depois da 030, Georgiana e qualquer ADMIN ativo possuem supervisão comercial derivada do perfil e da sessão. Apenas o proprietário tem acesso técnico.
- IDs são escolhidos a partir de list_managers e confirmados explicitamente pelo administrador. Nome pode auxiliar na comparação humana, mas não identifica vínculo. O laboratório valida agente ativo, habilitado para receber chats e permissão live_chat.
- O perfil interno deve ser VENDEDOR ou ADMIN ativo. A autorização comercial da pessoa depende também do vínculo e da prova de exclusividade, independentes do papel. Unicidade por origem e por perfil interno é imposta pelos índices existentes. A migration 029 acrescenta exclusividade confirmada (autor e data) e suspensão (autor e data), sem duplicar a tabela de vínculos.
- Suspender bloqueia imediatamente a elegibilidade e impede reativação do mesmo vínculo. Após revisão administrativa, encerrar e criar outro vínculo confirmado. Apenas nova observação permite visibilidade.
- A auditoria existente registra criação, confirmação, suspensão e encerramento, incluindo a referência interna do vínculo. A lista das Configurações do Sistema apresenta os novos estados e as datas. O serviço de administração e consulta de diretório foi implementado para testes. O cadastro real pela interface fica condicionado à futura autorização e seleção do diretório homologado, portanto não há formulário ou rota de escrita real nesta fase.
- Nenhum nome interno ou identidade foi renomeado. Todos os IDs e perfis de ensaio são fictícios.

O administrador deverá suspender um vínculo se a pessoa passar a atender outros assuntos, deixar de ser comercial ou tiver associação duvidosa. A descoberta automática de uma mudança de função interna ou externa não substitui a responsabilidade administrativa pela exclusividade. Revisão periódica do diretório e procedimentos de alteração de carteira precisam ser homologados para a operação real.

## Catálogo histórico e adaptadores

Consultado catalogo-mcp.json, localizado nos registros técnicos reorganizados da MAJU, com 64 ferramentas únicas. A referência é histórica, não uma descoberta atual. Não houve conexão externa.

| Ferramenta | Schema histórico e decisão |
|---|---|
| list_companies | Entrada vazia, saída result com objetos de estrutura aberta. Verificar a companhia autorizada futuramente. |
| get_connection_info | company_id positivo ou nulo, saída objeto aberto. Homologar os campos reais de companhia e leitura antes de usar como prova. |
| list_managers | company_id, page, page_size até 30; count, next, results com id, full_name, is_active, can_receive_chats e permissions.live_chat. Projeção mínima em memória; e-mails e outras permissões descartados. |
| search_subscribers | company_id, página 1-based, page_size 30, assigned_manager_id, case=open. Retorna id, full_name, is_case_opened e assigned_to.id, entre outros dados. Filtro por responsável permite descoberta comercial com coleta mínima. |
| get_subscriber | company_id e subscriber_id positivo. Retorna id, full_name, is_case_opened e assigned_to, além de informações extras. Consultar somente demandas comerciais anteriormente conhecidas ou resultados conflitantes. Projeção descarta campos, canais, telefone, e-mail, tags, sequências e outros dados. |

Os schemas de search_subscribers e get_subscriber admitem assigned_to ausente ou nulo. A ausência do campo torna a resposta incompleta; apenas nulo explícito significa atendimento sem responsável. Uma página que não informa next, contém linhas incompatíveis com o filtro, resultados incompletos ou cardinalidade inválida é tratada como falha parcial. Nenhuma URL next é seguida. O paginador usa somente parâmetros numéricos limitados. Não existe filtro de modificação/transferência incremental confiável comprovado no catálogo, portanto não se usa último contato ou subscribed_after para excluir atendimentos antigos.

Foi criado um adaptador exclusivamente de fixtures (PGlite em memória, NODE_ENV=test, DATABASE_URL ausente) que exige contexto da empresa 210917 e leitura. A interface real das ferramentas de autorização permanece sem homologação. Nenhum get_chat_messages, list_chats, REST, webhook ou chamada MCP externa foi utilizado.

## Ciclo simulado de sincronização

1. Verificar companhia, consentimento simulado, conexão operacional e aprovada e modo SIMULACAO.
2. Reservar uma execução por conexão mediante transação e índice único. A reserva vence em 55 segundos; uma nova execução encerra uma reserva expirando sem permitir que a resposta antiga escreva.
3. Reavaliar até 60 demandas comerciais abertas conhecidas por ciclo, cursor pela chave interna. A consulta pontual independe de mensagens novas. Uma falha direta marca a informação desatualizada sem alterar atribuição, horário de observação ou situação de encerramento.
4. Percorrer os responsáveis exclusivos elegíveis por ordem estável, com cursor de paginação por vínculo, até seis páginas de 30 por ciclo. O limite administrativo do laboratório é 200 vínculos e 10.000 páginas por responsável. Os checkpoints são retomados em ciclos seguintes. Uma falha de página preserva o cursor, libera outros responsáveis e não se transforma em saída da fila.
5. Deduplicar assinantes no lote. Resultados conflitantes exigem consulta pontual nova. Checar empresa, situação, gestão da reserva, identidade da demanda, horário, vínculo vigente e confirmação de exclusividade em cada transação de persistência.
6. Descobrir apenas demanda aberta atualmente atribuída a responsável confirmado. Usar chave de demanda interna estável por companhia e subscriber ID; caso dois registros internos já representem o mesmo contato, a observação é descartada por ambiguidade. A identidade real de múltiplos ciclos/demandas deve ser homologada antes de ingestão.
7. Reutilizar o gravador transacional de estado, evento e histórico verificado. O snapshot comercial usa exclusivamente o nome fornecido na observação comercial, e preserva metadados comerciais locais quando ainda há continuidade comprovada. Não importa dados do intervalo fora do Comercial.
8. Registrar somente contadores, estado, horários técnicos e cursors internos no ledger privado. A consulta técnica apresenta o resumo; execução parcial nunca é apresentada como fila completamente sincronizada.

Proposta de frequência real 60 segundos, interface 30 segundos e observação válida cinco minutos. O ciclo tem limites e pode concluir parcialmente. É necessário dimensionar o volume e as cotas reais de pesquisa e consulta, medir latência e verificar se todos os leads conhecidos podem ser reavaliados dentro da validade. Sem leitura confiável, os leads vencem e desaparecem da fila. Nenhuma tarefa automática foi criada.

## Segurança e OAuth — continuidade das fases 05B.2, 05B.3 e 05C

Consultados mcp-corporate-05b2.md, mcp-homologation-05b.md e mcp-foundation-05a.md. As fases 05B.3 e 05C estão descritas como dependências futuras nesses runbooks, sem documentos separados encontrados no repositório.

A fundação com AES-256-GCM, PKCE, state de uso único, sessão técnica, cofre isolado, reserva de renovação persistente e auditoria minimizada foi reutilizada. O suporte informou duração aproximada de 10 minutos para access token e rotação obrigatória do refresh token. O código usa o expires_in retornado e reserva a renovação antes do transporte. Caso o provedor responda sem token rotacionado ou reapresente o antigo, o estado passa a REAUTENTICACAO e o material é removido. Em caso de falha ambígua ou perda da resposta antes da gravação, a reserva impede repetição; depois de vencida, exige novo consentimento. Um token anterior não é reutilizado. A substituição e desconexão em trânsito continuam protegidas.

Para Vercel, futuras operações deverão usar PostgreSQL persistente com transações curtas e reserva atômica, chaveiro protegido por ambiente e política de falha fechada. O novo ledger utiliza reserva e fencing no banco; nenhum timer de processo em produção ou armazenamento em disco serverless é presumido. Homologar a semântica do emissor e as credenciais antes da ativação real.

A migração 029 mantém RLS, ACLs, funções SECURITY DEFINER com search_path fixo, validação de sessão e perfis. O vínculo exclusivo é registrado como referência no escopo de cada demanda e evento histórico novo. Desabilitação ou pausa invalida a prova exclusiva para os registros ativos; o histórico comercial previamente verificado continua sujeito às políticas de fonte. Desativação por segurança bloqueia também a leitura do histórico. Suspensão e encerramento impedem a volta de provas antigas. A proteção contra alterações e truncamento do histórico é preservada.

## Aceite anterior à operação real

- João Pedro aprova a vinculação por ID após a conferência da identidade e da exclusividade comercial de Georgiana e dos vendedores atuais. Definir como monitorar perda da exclusividade sem exigir trabalho extra da supervisora.
- Confirmar a exclusão dos quatro registros OAuth antigos e a revogação das duas autorizações anteriores. A decisão de avançar localmente não permite reutilização ou novo registro.
- Autorizar de forma separada o procedimento 05B.2 e as validações de 05B.3 (rotação, falha, expiração, desconexão e revogação real).
- Conferir permissões efetivas, catálogo e schemas atuais, em leitura e na companhia autorizada. Aprovar as ferramentas mínimas individualmente.
- Homologar a dinâmica de distribuição manual, nova conversa e encerramento reais com dados de teste autorizados, a consistência do ID de responsável e de demanda, paginação, visibilidade de contatos, cotas e consultas pontuais.
- Aprovar retenção, resposta a incidentes, infraestrutura, permissões do runtime de sincronização e ativação operacional. A estratégia baseada em exclusividade só poderá ser utilizada em produção após homologação e alteração explícita do modo de autorização, com controles equivalentes.
- Commit, push, migrations remotas e deploy dependem de autorização. Adicionar ao funil permanece etapa futura.

A regra de exclusividade comercial é um pressuposto operacional sujeito a revisão. O risco residual de uma credencial capaz de ler toda a empresa permanece. A aplicação nunca deve atribuir ao fornecedor um isolamento de departamento que ele não oferece.
