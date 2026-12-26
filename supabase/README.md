# Publicação controlada do executor Supabase

O motor de sincronização permanece compartilhado com a simulação. A chamada real exige três barreiras independentes: `MCP_SYNC_ENABLED=true`, despacho autenticado e reservado no banco, e aprovação real do proprietário técnico. A migration 032 preserva a 031 e não cria login, credencial, extensão ou agendamento. O OAuth anterior continua bloqueado.

## Preparação local
- `pnpm.cmd run build:maju-sync` gera o único artefato de publicação a partir dos módulos compartilhados. `supabase/functions/maju-sync/index.js` é gerado e ignorado pelo Git.
- `supabase/config.toml` usa autenticação HMAC por slot (o verificador JWT da plataforma é desligado apenas para esta função). O segredo HMAC exclusivo fica no Vault e no ambiente da Edge Function. O cabeçalho da fila contém somente uma assinatura de uso único, nunca o segredo ou tokens. A identidade PostgreSQL deve ser um login independente `master_mcp_worker`, NOINHERIT, sem capacidades administrativas, membro apenas de `master_mcp_service`, com TLS validado e credencial própria.
- Segredos/configuração: `MCP_SYNC_ENABLED` (inicialmente false), `MCP_CONNECTION_ID`, `MCP_OAUTH_CLIENT_ID`, `MCP_SUPABASE_PROJECT_REF`, `MCP_SCHEDULER_SECRET`, `MCP_VAULT_KEY_ID`, `MCP_VAULT_KEY`, `MCP_SERVICE_DATABASE_URL` e `MCP_DB_CA` para o pooler. Chaves de 32 bytes em base64url sem padding. Nunca reutilizar tokens ou chave da autorização antiga.
- O controle de consumo usa o painel Usage do Supabase e os contadores internos. O proprietário técnico confirma o plano Free e registra, em `master_internal.mcp_quota_baseline`, a data da leitura, o fim do ciclo e os totais da organização de invocações, tráfego (cacheado e não cacheado, somados em bytes) e logs ingeridos (em bytes). Atualizar a única linha quando necessário. A leitura vale por até sete dias, limitada pelo fim do ciclo. Sem leitura válida o banco bloqueia o despacho antes de chamar a função.
- O banco acrescenta aos totais observados a reserva de uma invocação, 128 KiB de tráfego e 16 KiB de logs por alocação na janela de 32 dias, mais a próxima rodada antes de despachar. O teto é menor que 350.000 invocações, 3,5 GB de tráfego combinado, 0,7 GB de logs e 350 MB de banco. Continuam os limites de 720 despachos por dia e 23.040 por janela de 32 dias. As reservas estimam a contribuição do executor. O consumo dos demais serviços após a leitura é visível no painel do Supabase.
- O SQL de despacho `supabase/maju-sync-cron.sql` é um roteiro separado, sem ativação automática. Ativar extensões e validar o projeto/segredos somente mediante autorização de publicação. Conferir permissões da fila pg_net. O despacho mantém sete dias dos registros técnicos exclusivos do novo job, preservando o histórico comercial e os demais jobs.

## Renovar a leitura de consumo

1. No painel **Usage** da organização, confirme o plano **Free**, selecione **All projects** e **Current billing cycle**. Anote o fim do ciclo, as invocações de Edge Functions, a soma de **Egress** e **Cached Egress** e o total de **Log Ingestion**.
2. Converta o tráfego e os logs para bytes decimais e arredonde para cima quando o painel mostrar valores arredondados. No **SQL Editor** do projeto, o proprietário técnico substitui os quatro campos abaixo pelos valores recém-conferidos e executa o comando.

~~~sql
INSERT INTO master_internal.mcp_quota_baseline
  (measured_at, cycle_ends_at, invocations, egress_bytes, logs_bytes)
VALUES
  (clock_timestamp(), TIMESTAMPTZ '<FIM_DO_CICLO_UTC>',
   <INVOCACOES>, <EGRESS_TOTAL_EM_BYTES>, <LOGS_INGERIDOS_EM_BYTES>)
ON CONFLICT (singleton) DO UPDATE SET
  measured_at = EXCLUDED.measured_at,
  cycle_ends_at = EXCLUDED.cycle_ends_at,
  invocations = EXCLUDED.invocations,
  egress_bytes = EXCLUDED.egress_bytes,
  logs_bytes = EXCLUDED.logs_bytes
WHERE mcp_quota_baseline.measured_at < EXCLUDED.measured_at;

SELECT master_automation.local_quota_has_headroom() AS margem_validada,
  least(cycle_ends_at, measured_at + interval '7 days') AS leitura_valida_ate
FROM master_internal.mcp_quota_baseline;
~~~

Repita a leitura antes de vencer, ao mudar o ciclo ou quando o consumo da organização aumentar significativamente. A renovação registra o consumo e deixa a ativação da integração e do Cron sob controle do proprietário técnico.

## Autorização e homologação
Após a confirmação da limpeza OAuth anterior, o procedimento supervisionado deve provar companhia 210917, consentimento Somente leitura, os contratos das ferramentas atuais, rotação do refresh e propriedades reais do atendimento. `prepareRealService` e `approveRealService` exigem a sessão autenticada do proprietário, nova confirmação das vinculações comerciais e credencial cifrada sob contexto exclusivo do cliente corporativo. As funções são internas sem rota pública; a execução real permanece desativada até o consentimento e aprovação final, com uma nova credencial corporativa.

Validar em homologação autorizada o runtime Edge (TLS/DNS fixado, Node APIs, PostgreSQL pooler), a leitura de referência e a margem de consumo, a latência, a cobertura e a CPU real (2 s por worker) com perfis controlados. O limite de validade comercial continua 5 minutos e a interface continua 30 segundos. Nenhum conteúdo de mensagens é consultado ou armazenado. Preservar o plano gratuito.
