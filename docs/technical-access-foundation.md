# Acesso técnico e supervisão comercial

**Atualização 030:** as regras abaixo descrevem a fundação histórica da migration 018. A supervisão comercial passou a ser inerente ao ADMIN ativo e autenticado. A proteção individual permanece exclusiva do proprietário técnico, inclusive quando seu acesso técnico é revogado. As concessões legadas de supervisão são preservadas como registros históricos.

A migration 018 cria uma tabela privada de concessões, inicialmente vazia. O vínculo usa o UUID interno e só produz capacidades para contas ADMIN ativas. O papel ADMIN, por si só, mantém as permissões comerciais existentes. Uma concessão ou revogação invalida sessões e tokens pendentes de recuperação da conta afetada.

O papel `master_app` consulta a modalidade apenas quando o UUID e a sessão vigente correspondem. O backend calcula o hash do cookie e o define apenas na transação da consulta. O papel sem login `master_identity_runtime` fornece ao login de execução do backend as duas verificações internas de identidade protegida. Esse papel não acessa a tabela de concessões. Configurar sua associação separadamente na homologação. A administração comum não pode gerenciar contas com acesso especial. A recuperação habitual da supervisão continua funcionando pelo e-mail protegido. A conta técnica mantém a proteção mesmo depois de perder o acesso e não recebe recuperação por e-mail pelo fluxo comum.

As rotas `/central-leads` e `/configuracoes-tecnicas` são páginas de preparação. Seus endpoints GET em `/api/access` verificam a mesma matriz, sem operações de escrita. A capacidade de atendimento próprio pertence à supervisão. Os demais privilégios técnicos não incluem leitura de credenciais.

Em uma implantação futura e autorizada, validar a migration 018 e os privilégios dos papéis de banco em homologação. Aplicar a migration antes de publicar o código que consulta suas funções. Validar a recuperação e confirmar os UUIDs com o responsável antes de qualquer concessão real.

## Recuperação técnica proposta para aprovação

1. Suspender acessos e rotinas técnicas afetadas por perda ou suspeita de comprometimento.
2. Validar a identidade por canais corporativos independentes e registrar a autorização em um incidente. Usar uma identidade separada de operação da infraestrutura, com MFA e acesso temporário.
3. Usar um procedimento dedicado, revisado e ensaiado em ambiente isolado para restaurar a mesma conta aprovada, revogar sessões e invalidar tentativas de autenticação pendentes. Qualquer troca do UUID exige aprovação expressa e preservação do histórico.
4. Confirmar novamente a identidade e o segundo fator antes de restaurar capacidades técnicas. Se houver suspeita envolvendo uma futura integração, revisar a autorização do fornecedor e realizar a rotação aplicável antes da retomada.

O mecanismo de recuperação excepcional, o MFA para operações técnicas, a concessão a usuários reais e o registro de mudanças de permissões pela interface são etapas posteriores. A fundação não contém rotas para conceder acesso ou substituir credenciais.

### Ensaio e continuidade

| Ocorrência                  | Ação proposta                                                                                                                                                                                                                                   |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Perda da senha              | Confirmar identidade por canal corporativo independente. Invalidar sessões e tokens e restaurar o acesso à mesma identidade.                                                                                                                    |
| Perda da caixa postal       | A verificação não depende da caixa perdida. O responsável corporativo confirma o novo endereço e o operador mantém o UUID.                                                                                                                      |
| Suspeita de comprometimento | Suspender a concessão técnica e as rotinas associadas. Inventariar as sessões e autorizações afetadas e restabelecer o acesso após validação.                                                                                                   |
| João Pedro indisponível     | Um responsável corporativo previamente designado autoriza a ação e um operador de infraestrutura autenticado com MFA a executa com acesso temporário. Um segundo responsável revisa a evidência. Georgianna mantém suas atribuições comerciais. |

O ensaio local usa um proprietário de banco autenticado separado do runtime. Com trava exclusiva na tabela de perfis e em uma única transação, o operador recupera a identidade fictícia, restaura a proteção antes do commit e registra responsável, UUID, motivo e data em uma tabela exclusiva do ensaio. Uma falha reverte a transação. O teste verifica sessão antiga revogada, recuperação comum indisponível, nova autenticação, acesso técnico suspenso até nova concessão e proteção ativa após o restabelecimento. O MFA, a verificação independente e a autorização organizacional são controles humanos propostos, não serviços simulados pelo teste.

### Confirmação futura dos UUIDs

Com autorização expressa, confirmar primeiro as identidades por canal corporativo independente. Um operador autenticado consulta apenas `id`, papel, estado e identificador corporativo estritamente necessário, em uma sessão administrativa de leitura. Um segundo responsável confere a correspondência com as duas contas ativas. Registrar a correspondência e a aprovação em local restrito. Antes de conceder, reler o registro sob trava e conferir que os dados confirmados ainda correspondem ao UUID aprovado. Validar as permissões por sessão nova e registrar o resultado. A concessão usa o UUID conferido, sem procurar nomes ou e-mails dentro do código da aplicação.
