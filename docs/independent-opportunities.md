# Agenda e Funil independentes

## Modelo e compatibilidade

A migration 016 adiciona um discriminador à tabela existente, sem copiar ou
atualizar linhas históricas. `APPOINTMENT` mantém as datas obrigatórias;
`OPPORTUNITY` possui datas nulas e nenhum lembrete. Os campos comerciais,
UUIDs, auditoria, RLS, vendas e cálculo de metas continuam na mesma fonte.

`opportunity_id` liga vários compromissos a uma negociação. O compromisso
vinculado não é outra oportunidade. O vínculo exige o mesmo responsável e
área, tanto no servidor quanto por constraint trigger no banco. Ao reatribuir
oportunidades durante arquivamento, suas atividades acompanham o responsável.
Uma mudança avulsa de área/responsável com vínculos incompatíveis é bloqueada.
Na edição do compromisso, o vínculo não é removido nem reatribuído silenciosamente.
Se responsável/área mudar, a tela mantém a negociação selecionada, identifica o
vínculo incompatível e pede outra oportunidade compatível ou desmarcação explícita
para desvincular somente a atividade. O servidor e o trigger também rejeitam o
payload incompatível; a transação preserva compromisso e negociação sem mudanças.

Registros antigos permanecem duais, com seus IDs, campos e histórico originais.
Não há desmarcação automática. Arquivar uma atividade histórica remove sua
presença na Agenda (`agenda_archived_*`), preservando a negociação e as vendas.
A API antiga de criação de oportunidade agendada continua compatível; a nova
interface usa criação independente e vínculo opcional, na mesma transação.

## Aplicação controlada

Não aplicada em produção. Conferir migrations 001–015 e contagens/UUIDs/histórico
antes de executar 016 pelo processo transacional controlado. Aplicar antes do
código desta branch. Não executar db:setup no build nem reaplicar migrations.
Depois, conferir constraints, índices e triggers, contagens preservadas e um
smoke em ambiente isolado. Não alterar vendas ou metas reais para validar.

Rollback seguro: reverter aplicação e manter colunas/linhas aditivas. Um rollback
físico apagaria os novos vínculos e não deve ser automatizado.

## Validação

Testes em PGlite exclusivamente em memória: oportunidade sem agenda, compromisso
sem oportunidade (suíte existente), vários vínculos, unlink, soft delete mantendo
GANHO, contagem única, ADMIN responsável, áreas e tentativa de UUID forjado tanto
pela API quanto diretamente pelo papel RLS. Nenhuma credencial de produção usada.
