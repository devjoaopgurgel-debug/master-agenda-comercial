# Master Agenda Comercial

Aplicação Next.js com autenticação própria e PostgreSQL para a Master Produções e Eventos. Esta é a base única do projeto, com ambiente local e preparação de publicação na Netlify. A publicação definitiva ainda não foi concluída.

## Executar no computador

Requer Node.js 22.13+ e pnpm. Copie `.env.example` para `.env.local`, execute `pnpm install`, `pnpm db:setup` e `pnpm dev`. A aplicação abre em http://127.0.0.1:3100.

No modo local de demonstração, PGlite persiste o PostgreSQL em `data/master-demo`. A publicação usa PostgreSQL gerenciado pela Netlify e nunca usa esse diretório.

## Demonstração

O login é único e não exibe atalhos de perfis. Contas locais preservadas: georginia@demo.master.local (ADMIN); carlos@demo.master.local (Casamento), maria@demo.master.local (Formatura) e pedro@demo.master.local (Corporativo). Senha dessas contas fictícias: MasterDemo!2026. Não use essas credenciais em produção com dados reais.

## Publicação

Projeto Netlify: `master-agenda-comercial`, na conta do proprietário. Endereço reservado: https://master-agenda-comercial.netlify.app. Não há publicação funcional confirmada.

`netlify.toml` usa o adaptador oficial Next.js, incluindo renderização no servidor, API e cookies. O build de hospedagem usa webpack para evitar a necessidade de criar symlinks privilegiados no Windows. Com a CLI Netlify autenticada e vinculada a este diretório, execute `netlify deploy --prod --context production`.

Variáveis de servidor: `APP_URL` deve ser a URL HTTPS pública e `DEMO_MODE=true` mantém a apresentação. O serviço injeta `NETLIFY_DB_URL`, lido por `@netlify/database`. Em outra hospedagem, configure `DATABASE_URL` com PostgreSQL e TLS. Nunca coloque credenciais em variáveis `NEXT_PUBLIC_`, no Git ou no navegador.

Migrations versionadas estão em `db/migrations`. Execute `pnpm db:setup` com a conexão de destino definida no ambiente; o script aplica apenas migrations ainda não registradas e popula demonstração apenas se a tabela de usuários estiver vazia. Faça backup antes de futuras migrations em produção. Não resete o banco para atualizar código.

## Permissões e segurança

Senhas usam scrypt com salt; sessões usam tokens aleatórios armazenados como hash e cookies HttpOnly/SameSite, Secure em HTTPS. Escritas verificam a origem. Cada operação comercial assume a role restrita `master_app` em uma transação com contexto do usuário autenticado. RLS limita vendedores aos próprios compromissos E à área comercial atribuída no banco. A administradora vê a equipe; motivo é obrigatório para não realizada/cancelada. Há controle de conflito de horário e versão para evitar gravações simultâneas inconsistentes.

## Verificações

`pnpm test`, `pnpm typecheck`, `pnpm lint` e `pnpm build`. Os testes exercitam RLS real, isolamento entre vendedores, sessões, validação, concorrência e histórico.

## Integrações opcionais

Agenda, quadro, equipe e relatórios CSV funcionam sem serviços Google. Google Calendar/Sheets dependem de um cliente OAuth e de `TOKEN_ENCRYPTION_KEY`; recuperação por e-mail depende de SMTP. O worker e `/api/jobs` existem para integração com um agendador, protegido por `CRON_SECRET`. Esses serviços devem ser configurados e testados antes de anunciar sincronização ou envio de e-mails como disponíveis.

O plano gratuito tem franquia de uso: pode suspender atendimento ao atingir o limite mensal. Não foi contratado plano pago, comprado domínio ou alterado DNS.

## Convites, usuários e áreas

A migration 004 é aditiva e preserva registros. No ambiente local já foi aplicada; no PostgreSQL hospedado deve ser aplicada junto da próxima atualização do código. Contas antigas de vendedores sem área identificável ficam desativadas para revisão pelo ADMIN; os três vendedores DEMO têm áreas definidas acima. Compromissos de outras áreas permanecem acessíveis à administração.

Somente ADMIN cria convites. O destinatário confirma e-mail e define senha em /ativar; cargo e área vêm do banco. O token tem 256 bits aleatórios, hash SHA-256 no banco, validade de 48 horas e consumo atômico. Reenviar gera outro link e invalida o anterior. O link usa fragmento de URL, retirado do endereço ao abrir. Não há cadastro público.

O envio de convites nesta versão é manual: a tela exibe o link privado uma vez para copiar e encaminhar. Nenhum e-mail é anunciado como entregue. SMTP para recuperação continua opcional e separado.

Equipe permite mudar cargo, área e status, consultar auditoria e revogar sessões. Mudanças exigem confirmação, validação administrativa e revogam sessões. Proteção do último ADMIN existe no serviço e em trigger no banco, com serialização concorrente. Convites pendentes só podem ser ativados pelo fluxo de definição de senha.

Testes HTTP opcionais: defina TEST_PUBLIC_URL e TEST_DEMO_PASSWORD e execute node scripts/check-public.mjs. Eles criam apenas dados fictícios DEMO e deixam contas de teste desativadas; não apagam registros.

### Validação desta etapa (10/09/2026)

40 testes automatizados aprovados; 74 verificações HTTP aprovadas na aplicação compilada, além de logout de todas as sessões de teste. Lint e typecheck sem erros. Build aprovado com `next build --webpack`. Navegador: login/menus por cargo, formulário restrito à área, convite, validação do primeiro acesso, confirmação de gestão e cancelamento. Telas novas verificadas em viewport de 390 × 844, sem rolagem horizontal da página; não foi usado aparelho físico. Nenhuma chamada de e-mail foi enviada e nenhuma publicação foi executada nesta etapa.
