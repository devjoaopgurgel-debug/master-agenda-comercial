# Acesso técnico e supervisão comercial

A migration 018 cria uma tabela privada de concessões, inicialmente vazia. O vínculo usa o UUID interno e só produz capacidades para contas ADMIN ativas. O papel ADMIN, por si só, mantém as permissões comerciais existentes. Uma concessão ou revogação invalida sessões e tokens pendentes de recuperação da conta afetada.

O papel da aplicação só pode consultar a própria modalidade de acesso por meio de uma função limitada. A aplicação obtém o UUID da sessão e não aceita concessões em campos do cadastro ou do convite. A administração comum não pode gerenciar contas com acesso especial. A recuperação habitual da supervisão continua funcionando pelo e-mail protegido. A conta técnica mantém a proteção mesmo depois de perder o acesso e não recebe recuperação por e-mail pelo fluxo comum.

As rotas `/central-leads` e `/configuracoes-tecnicas` são páginas de preparação. Seus endpoints GET em `/api/access` verificam a mesma matriz, sem operações de escrita. A capacidade de atendimento próprio pertence à supervisão. Os demais privilégios técnicos não incluem leitura de credenciais.

Em uma implantação futura e autorizada, validar a migration 018 e os privilégios dos papéis de banco em homologação. Aplicar a migration antes de publicar o código que consulta suas funções. Validar a recuperação e confirmar os UUIDs com o responsável antes de qualquer concessão real.

## Recuperação técnica proposta para aprovação

1. Suspender acessos e rotinas técnicas afetadas por perda ou suspeita de comprometimento.
2. Validar a identidade por canais corporativos independentes e registrar a autorização em um incidente. Usar uma identidade separada de operação da infraestrutura, com MFA e acesso temporário.
3. Usar um procedimento dedicado, revisado e ensaiado em ambiente isolado para restaurar a mesma conta aprovada, revogar sessões e invalidar tentativas de autenticação pendentes. Qualquer troca do UUID exige aprovação expressa e preservação do histórico.
4. Confirmar novamente a identidade e o segundo fator antes de restaurar capacidades técnicas. Se houver suspeita envolvendo uma futura integração, revisar a autorização do fornecedor e realizar a rotação aplicável antes da retomada.

O mecanismo de recuperação excepcional, o MFA para operações técnicas, a concessão a usuários reais e o registro de mudanças de permissões pela interface são etapas posteriores. A fundação não contém rotas para conceder acesso ou substituir credenciais.
