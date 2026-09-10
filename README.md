# Master Agenda Comercial

Aplicação Next.js com autenticação própria e PostgreSQL para a Master Produções e Eventos. Esta é a base única do projeto, com ambiente local e publicação na Netlify.

## Executar no computador

Requer Node.js 22.13+ e pnpm. Copie `.env.example` para `.env.local`, execute `pnpm install`, `pnpm db:setup` e `pnpm dev`. A aplicação abre em http://127.0.0.1:3100.

No modo local de demonstração, PGlite persiste o PostgreSQL em `data/master-demo`. A publicação usa PostgreSQL gerenciado pela Netlify e nunca usa esse diretório.

## Demonstração

A tela de login oferece Georginia (ADMIN) e Carlos, Maria e Pedro (VENDEDOR). Os dados e a senha exibida são exclusivamente de demonstração. Não cadastrar informações reais enquanto esse acesso público de teste estiver habilitado.

## Publicação

Projeto Netlify: `master-agenda-comercial`, na conta do proprietário. Endereço: https://master-agenda-comercial.netlify.app.

`netlify.toml` usa o adaptador oficial Next.js, incluindo renderização no servidor, API e cookies. O build de hospedagem usa webpack para evitar a necessidade de criar symlinks privilegiados no Windows. Com a CLI Netlify autenticada e vinculada a este diretório, execute `netlify deploy --prod --context production`.

Variáveis de servidor: `APP_URL` deve ser a URL HTTPS pública e `DEMO_MODE=true` mantém a apresentação. O serviço injeta `NETLIFY_DB_URL`, lido por `@netlify/database`. Em outra hospedagem, configure `DATABASE_URL` com PostgreSQL e TLS. Nunca coloque credenciais em variáveis `NEXT_PUBLIC_`, no Git ou no navegador.

Migrations versionadas estão em `db/migrations`. Execute `pnpm db:setup` com a conexão de destino definida no ambiente; o script aplica apenas migrations ainda não registradas e popula demonstração apenas se a tabela de usuários estiver vazia. Faça backup antes de futuras migrations em produção. Não resete o banco para atualizar código.

## Permissões e segurança

Senhas usam scrypt com salt; sessões usam tokens aleatórios armazenados como hash e cookies HttpOnly/SameSite, Secure em HTTPS. Escritas verificam a origem. Cada operação comercial assume a role restrita `master_app` em uma transação com contexto do usuário autenticado. RLS limita vendedores aos próprios compromissos. A administradora vê a equipe; motivo é obrigatório para não realizada/cancelada. Há controle de conflito de horário e versão para evitar gravações simultâneas inconsistentes.

## Verificações

`pnpm test`, `pnpm typecheck`, `pnpm lint` e `pnpm build`. Os testes exercitam RLS real, isolamento entre vendedores, sessões, validação, concorrência e histórico.

## Integrações opcionais

Agenda, quadro, equipe e relatórios CSV funcionam sem serviços Google. Google Calendar/Sheets dependem de um cliente OAuth e de `TOKEN_ENCRYPTION_KEY`; recuperação por e-mail depende de SMTP. O worker e `/api/jobs` existem para integração com um agendador, protegido por `CRON_SECRET`. Esses serviços devem ser configurados e testados antes de anunciar sincronização ou envio de e-mails como disponíveis.

O plano gratuito tem franquia de uso: pode suspender atendimento ao atingir o limite mensal. Não foi contratado plano pago, comprado domínio ou alterado DNS.
