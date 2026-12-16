# Fundação de dados da Central de Leads

A migration 019 reserva as estruturas com contrato interno definido:

| Estrutura                                   | Responsabilidade                                                                                                                                                                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `master_leads.commercial_leads`             | Demanda com UUID próprio, origem vinculada à integração e à companhia, IDs externos e dados comerciais mínimos. A chave da demanda por conexão permite deduplicar reenvios. Um contato ou atendimento pode ter várias demandas. |
| `master_leads.lead_events`                  | Linha do tempo por demanda, com unicidade por fonte e chave de evento, data de detecção, horário ocorrido quando comprovado e autor quando conhecido. Uma observação não aceita autor nem horário da ocorrência.                |
| `master_internal.integration_connections`   | Registro da companhia e modo Somente leitura, conexão e ativação separadas. Toda configuração nasce desabilitada. Uma futura ativação exige aprovação registrada da fonte e estado operacional.                                 |
| `master_internal.integration_user_mappings` | Identidade externa e UUID interno com vigência. Índices impedem dois vínculos ativos para a mesma identidade na mesma conexão.                                                                                                  |
| `master_internal.integration_audit_log`     | Registro reservado para ações administrativas tipadas com autor e data. Não usa campos livres para payloads ou credenciais.                                                                                                     |

O estado atual separa atendimento aberto ou encerrado, responsável, atendimento próprio e confiabilidade da informação. Retorno e redistribuição são acontecimentos na linha do tempo. A futura captação deve inserir a demanda e seu evento na mesma transação. A futura atualização de estado deve persistir a mudança com o evento correspondente, deduplicando pela mesma chave. A observação de um responsável não prova quem transferiu o atendimento ou quando isso ocorreu.

`master_app` tem somente leitura comercial, via RLS, para as sessões vigentes com as capacidades da Central. A aplicação não possui escrita nessas tabelas nem acesso direto ao schema técnico. Nenhum perfil ganha acesso por ser ADMIN genérico. O modelo não cria oportunidades, compromissos ou agendamentos.

## Contratos adiados

- **Credenciais e OAuth** dependem de revisão do cofre, autenticação corporativa, criptografia, rotação e revogação.
- **Execuções de sincronização, filas e checkpoints** dependem de fonte homologada, regras de paginação e ordenação, cotas e confirmação de escopo comercial. A deduplicação do histórico comercial já tem chave própria.
- **Captação e atualização** dependem de comprovar o evento do fornecedor, a origem comercial e a disponibilidade de identificadores estáveis. Os códigos internos de serviço e segmento ficam sujeitos à confirmação de mapeamento. A camada de dados recebe dados comerciais mínimos, sem mensagens, notas, documentos, telefone ou corpo original.

## Retenção proposta para aprovação

| Categoria                     | Referência inicial                                                                                                                                                   |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dados comerciais              | Manter enquanto a demanda está ativa. Rever a necessidade dos registros identificáveis 12 meses após encerramento, contemplando um ciclo comercial anual.            |
| Histórico de distribuição     | Alinhar ao prazo do lead. Após esse prazo, avaliar conservar somente agregados sem identificação para comparação de períodos.                                        |
| Execuções e logs operacionais | Propor 30 dias, suficientes para suporte inicial e reprocessamento controlado. Guardar código de falha e contagens.                                                  |
| Auditoria e segurança         | Propor 12 meses sob acesso restrito, com extensão aprovada para incidentes em andamento.                                                                             |
| Eventos técnicos normalizados | Propor até 30 dias, sujeito à janela real de repetição do fornecedor. Não guardar payload bruto.                                                                     |
| Credenciais                   | Reter somente o material ativo e o estritamente necessário durante rotação. Revogar e retirar material substituído conforme contrato e política de backup a aprovar. |

Essas referências não são regras de descarte nem rotinas do sistema. Aprovar finalidade, prazo, anonimização e tratamento de backups antes da coleta real.

## Reproduzir a homologação

Com os binários locais do PostgreSQL e as dependências do projeto instaladas, executar:

```powershell
.\node_modules\.bin\tsx.cmd scripts/homologate-postgres.ts 'C:\Program Files\PostgreSQL\17\bin'
```

O ensaio cria seu próprio cluster protegido por credenciais descartáveis, escuta apenas em loopback, roda as migrations em sequência e encerra a instância ao terminar. Usa papéis separados de bootstrap, proprietário de migrations e runtime. O runtime de laboratório usa BYPASSRLS nas rotinas legadas e assume `master_app` nas consultas com RLS. O acesso ao schema novo continua restrito por grants. O trigger legado de áreas exige privilégios de escrita em tabela com FORCE RLS, por isso o proprietário recebe BYPASSRLS apenas durante a carga fictícia de vendedores. Nenhum desses papéis é uma proposta de provisionamento definitivo para produção.
