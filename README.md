# Master Agenda Comercial

Aplicação Next.js com autenticação própria e PostgreSQL para a Master Produções e Eventos. A versão oficial está publicada em https://master-agenda-comercial.netlify.app.

## Executar no computador

Requer Node.js 22.13+ e pnpm. Copie `.env.example` para `.env.local`, execute `pnpm install`, `pnpm db:setup` e `pnpm dev`. A aplicação abre em http://127.0.0.1:3100.

O ambiente local usa PGlite no diretório configurado por `PGLITE_PATH`. A publicação usa PostgreSQL persistente e nunca utiliza o banco local. O comando `db:setup` aplica somente migrations pendentes; ele não cria contas nem insere conteúdo.

## Publicação

Projeto Netlify: `master-agenda-comercial`. O `netlify.toml` usa o adaptador oficial Next.js para renderização no servidor, rotas de API e cookies. O build da hospedagem aplica migrations pendentes antes de compilar a aplicação.

`APP_URL` deve conter a URL HTTPS pública. A Netlify fornece a conexão gerenciada no servidor; em outra hospedagem, configure `DATABASE_URL` com PostgreSQL e TLS. Nunca coloque credenciais em variáveis `NEXT_PUBLIC_`, no Git ou no navegador.

Migrations versionadas estão em `db/migrations`. Para atualizar o banco, execute `pnpm db:setup` com a conexão correta. O script registra cada migration aplicada e não volta a executá-la. Faça backup antes de futuras alterações estruturais e não resete o banco para atualizar código.

## Acesso e segurança

Senhas usam scrypt com salt. Sessões usam tokens aleatórios armazenados como hash e cookies HttpOnly, SameSite e Secure em HTTPS. Escritas validam a origem. Cada operação comercial assume a role restrita `master_app` em uma transação com o contexto do usuário autenticado.

RLS limita vendedores aos próprios compromissos e à área comercial atribuída no banco. ADMINs gerenciam a equipe. Motivo é obrigatório para compromissos não realizados ou cancelados. Há controle de conflito de horário, versão para gravações concorrentes e proteção do último ADMIN ativo no serviço e no banco.

Novos acessos são criados por Convites. O destinatário confirma o e-mail e define a senha em `/ativar`; cargo e área vêm do banco. O token tem 256 bits aleatórios, hash SHA-256 no banco, validade de 48 horas e consumo atômico. Reenviar gera um link novo e invalida o anterior. Não há cadastro público.

O envio de convites é manual: a tela exibe o link privado uma vez para ser encaminhado por um canal seguro. Recuperação automática por e-mail depende de SMTP.

## Verificações

Execute `pnpm test`, `pnpm typecheck`, `pnpm lint` e `pnpm build`. Os testes usam banco isolado em memória e exercitam RLS, privacidade entre vendedores, sessões, validação, concorrência, convites e histórico. Eles não acessam o PostgreSQL de produção.

## Integrações opcionais

Agenda, funil, metas, vendas, equipe e relatórios CSV funcionam sem serviços Google. Google Calendar depende de um cliente OAuth e de `TOKEN_ENCRYPTION_KEY`. O worker e `/api/jobs` existem para integração com um agendador protegido por `CRON_SECRET`.
