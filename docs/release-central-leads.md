# Release da Central de Leads e Configurações do Sistema

**Roteiro histórico da release 129dd21.** Após a migration 030, a supervisão comercial é derivada do papel ADMIN. O registro legado LEAD_SUPERVISOR não é uma concessão a ser criada para futuros administradores. Consultar a documentação de continuidade antes de preparar outra release.

## Antes da publicação

O candidato parte de `main` em `ce51fd9`. A release exige aprovação consolidada antes do backup de produção, de mudanças no Supabase ou da publicação Git. Para aprovação, registrar o SHA completo do candidato e conferir novamente `origin/main`, o deploy atual e o vínculo entre o domínio oficial, o projeto da Vercel e o projeto Supabase. Uma mudança de base exige revalidar o candidato.

No Supabase confirmado, iniciar com uma consulta administrativa somente de leitura. Segredos, e-mails, UUIDs completos e conteúdo comercial ficam fora dos logs, do Git e da conversa.

```sql
BEGIN READ ONLY;
SELECT current_database(), current_setting('server_version_num')::integer >= 150000 AS supports_security_invoker;
SELECT name FROM public.schema_migrations ORDER BY name;
SELECT
  to_regnamespace('master_internal') IS NOT NULL AS internal_schema,
  to_regclass('public.sales_target_weeks') IS NOT NULL AS weekly_targets,
  to_regclass('master_internal.special_access') IS NOT NULL AS special_access,
  to_regnamespace('master_leads') IS NOT NULL AS leads_schema,
  to_regprocedure('master_internal.technical_access_directory()') IS NOT NULL AS technical_directory,
  to_regclass('master_leads.commercial_workspace') IS NOT NULL AS lead_workspace,
  to_regclass('master_internal.mcp_credentials') IS NOT NULL AS mcp_vault;
ROLLBACK;
```

Comparar nomes exatos com os arquivos 001–017. Verificar o papel de migração, o login efetivo usado pelo runtime da Vercel e as permissões para `SET ROLE master_app`. Antes de qualquer concessão, um responsável corporativo confirma por canal independente o identificador das contas de João Pedro e Georgianna. O operador cruza cada identificador com um único UUID em `public.profiles` e confirma ADMIN, ATIVO, `active=true` e contas distintas. O trigger da 018 recusa a concessão se a conta tiver convite em qualquer estado diferente de `ACEITO`. Preservar a associação identificador–UUID em registro restrito. Nome, semelhança ou ordem no cadastro são insuficientes.

## Backup e recuperação

- O roteiro `scripts/homologate-postgres.ts` usa um PostgreSQL descartável em loopback. O ensaio exporta em formato customizado com `pg_dump` após a 017 e restaura com `pg_restore --single-transaction --exit-on-error` em outro banco. Confere registros, sessões, metas e históricos representativos, o controle de migrations e a preservação dos dados após 018–022.
- Após aprovação e antes de qualquer alteração, registrar o ponto de recuperação do Supabase ou gerar backup lógico consistente das estruturas e dados da aplicação com o procedimento aprovado para o projeto. Guardar o artefato criptografado em armazenamento restrito fora do repositório. Conferir sucesso, data, escopo e integridade. Para arquivo customizado, verificar catálogo com `pg_restore --list` e registrar hash. Preservar também a configuração dos papéis, associações e privilégios, pois parte dela existe no nível do cluster. O ensaio local com dados fictícios verifica o método, e a confirmação do backup de produção é uma barreira separada.
- Em falha crítica após o deploy, interromper novos passos e fazer rollback na Vercel para o último deploy de produção saudável previamente identificado. Conferir domínio, SHA e smoke. Preservar as estruturas aditivas e transações válidas. Se houver exposição, suspender somente a concessão afetada pelo procedimento autorizado e testar invalidação de sessão.
- Em incidente de dados, proteger as escritas posteriores ao backup e avaliar recuperação em ambiente segregado de recuperação de produção conforme a política de dados. O ambiente de teste usa apenas dados fictícios. Restaurar sobre o banco ativo exige um plano específico que preserve ou reconcilie as escritas posteriores. [Supabase Backups](https://supabase.com/docs/guides/platform/backups) · [Vercel Instant Rollback](https://vercel.com/docs/instant-rollback)

## Ordem de implantação aprovada

1. Revalidar SHAs e alvo, concluir as verificações de leitura, confirmar as duas identidades e obter backup verificável. Parar diante de registro parcial, objeto inesperado, versão incompatível, divergência de UUID ou backup incompleto.
2. Aplicar **018 → 019 → 020 → 021 → 022**, uma migration por transação com registro em `public.schema_migrations` na mesma transação. Usar tempo de espera por bloqueio limitado e uma janela de menor tráfego. A 018 instala trigger em `profiles`; a 021 adiciona coluna, índices, visões e trigger às estruturas recém-criadas. A 018–022 é aditiva. A invalidação de sessões e tokens de recuperação de uma conta só ocorre ao inserir ou alterar sua concessão. Abortar ao primeiro erro. Evitar `db:setup` genérico e a reaplicação de migrations.
3. Validar cada etapa: 018, concessões vazias, RLS, trigger e funções de identidade; 019, tabelas e RLS, nenhuma conexão habilitada; 020, RPCs de leitura restritas por sessão/capacidade; 021, visões `security_invoker`, escopo por fonte, colunas privadas protegidas, ação reservada à supervisão; 022, cofre vazio, RLS e auditoria. Conferir ausência de EXECUTE público nas funções privilegiadas e `search_path = pg_catalog, pg_temp`. Nenhum processo real precisa assumir `master_mcp_runtime`.
4. Dar ao login de execução da Vercel acesso herdado a `master_identity_runtime` se necessário, sem novos privilégios sobre tabelas privadas. Verificar USAGE do schema, EXECUTE nos dois verificadores de identidade e `SET ROLE master_app`. O caminho de recuperação e os convites dependem desse acesso já na primeira requisição do código novo.
5. Publicar o SHA aprovado e integrar a branch sem reescrever histórico. Monitorar o deploy automático da Vercel e confirmar SHA e domínio. Primeiro validar os fluxos comerciais com a matriz de acesso fechada. Ela permanece assim enquanto a tabela de concessões estiver vazia.
6. Sob trava de perfis, reler os UUIDs conferidos e conceder atomicamente `TECHNICAL_OWNER` a João Pedro e `LEAD_SUPERVISOR` a Georgianna. Registrar operador, aprovação, momento e resultado em registro restrito. As sessões das duas contas são invalidadas pelo trigger; cada titular entra novamente. Vendedores e demais ADMINs continuam sem capacidades especiais.
7. Fazer smoke em produção com navegação e leitura. Conferir Central de Leads vazia, sem fontes configuradas, Configurações do Sistema exclusiva de João Pedro, perfil de supervisão preservado e módulos comerciais funcionando para ADMIN e VENDEDOR. Verificar logs de erro e ausência de tráfego da integração. Encerrar registrando SHA implantado, migrations, backup, concessões e resultados.

MCP, OAuth, REST do BotConversa, sincronização periódica, webhooks, captação pela MAJU e jobs de integração externa ficam desativados. O cofre não ganha chave nem credenciais, as tabelas de integração começam vazias e os scripts de homologação ficam fora de rotas e jobs de produção.
