# Dashboard Comercial 2.0

## Ordem de revisão

1. PR Agenda/Funil, branch `feature/independent-commercial-opportunities`.
2. Este PR, branch `feature/commercial-dashboard-v2`, com base no primeiro para
   manter os diffs separados. Após integrar o primeiro, retargetar este para main.
3. Aplicação manual/controlada da migration 016, antes de publicar o código.

Nenhuma migration adicional para o dashboard. Nenhum SQL ou dado de produção
foi alterado. Não há execução de migration no build.

## Indicadores e recortes

- Criadas: oportunidades cuja **criação** ocorreu no período.
- Abertas, funil e distribuição: situação **atual** dessa safra de criação;
  não simulam uma fotografia histórica da etapa de uma negociação.
- Ganhas/perdidas: **fechamento** no período, inclusive oportunidades criadas antes.
- Conversão: ganhos / (ganhos + perdas), pelo fechamento. Sem fechados: indefinido.
- Valor ganho: soma de `opportunity_value` dos GANHOS; não é recebimento financeiro.
- Em negociação: valor previsto das abertas na safra; não é faturamento.
- Atividades: data de início de compromissos não arquivados. Um vínculo com vários
  compromissos não multiplica oportunidades/vendas.
- Metas: soma das metas mensais cadastradas, proporcional aos dias do período.
  Fallback legado somente sem qualquer meta/histórico segmentado para aquele mês.
  Metas arquivadas não voltam pelo fallback. Meta não definida retorna null.
  Recortes de situação/etapa e de uma área social individual não exibem uma meta
  artificial; o modelo armazena Corporativo/Social em conjunto.
- Sem atualização: abertas da safra sem mudança no registro há 14 dias, em relação
  ao momento atual. Em registros legados, editar a atividade também altera esse
  timestamp; essa limitação é preservada, não inventamos um histórico de contato.
- Não são calculadas adesões realizadas, contratos novos ou faturamento financeiro.
  O cálculo de contratos/metas existente nas demais páginas permanece como antes.

Cada série usa seu eixo temporal declarado. Por isso, negócios ganhos no período
podem superar oportunidades criadas nele; são populações distintas, explicitadas
na página. Filtros se aplicam à mesma origem comercial; quando se filtra etapa ou
situação, atividades sem negociação vinculada ficam fora desse recorte.

## Permissões

Consultas dentro de `asUser`, com RLS existente; vendedor forçando owner alheio
recebe 403. O servidor fixa owner=user.id para qualquer vendedor. Comparação de
equipe é omitida no payload pessoal, não apenas escondida. Dados de oportunidades
e atividades respeitam áreas pela política existente. As próprias metas mantêm
o modelo de segmentos já aprovado (não dependem da área de cadastro do perfil).
ADMIN com negócios entra nos totais e comparação, sem duplicidade. Meu Desempenho
fixa owner no próprio ADMIN sem alterar seu papel.

## Interface e validação

Recharts existente, sem nova dependência. Evolução de criadas/ganhas, comparação de
responsáveis, funil clicável, distribuição, meta × valor ganho e atividades.
Filtros automáticos: hoje, semana, mês, trimestre, ano, personalizado, responsável,
área, situação e etapa. Estados de loading/erro e ausência real de dados.

86 testes em memória aprovados após a revisão de Meu Dia e dos vínculos. Lint, typecheck e build aprovados.
Navegação local isolada ADMIN e VENDEDOR em 1366×768 e 390×844, sem overflow
horizontal e sem erros relevantes de console. Verificados filtros de período,
etapa, visão pessoal, redirecionamento de vendedor fora de /acompanhamento,
formulário do Funil sem data/hora e opção da Agenda desmarcada por padrão.
Preview sem registros comerciais; cenários preenchidos cobertos nos testes.

## Revisão: preservação de Meu Dia

A página inicial abre em **Meu Dia**, reutilizando `Dashboard`: agenda de hoje,
próximos compromissos, pendências e resumos semanais, com atalhos para Agenda e
novo compromisso. A segunda aba **Inteligência Comercial** mantém todo o BI e a
alternância equipe/pessoal do ADMIN. O workspace busca `/api/appointments` também
na página inicial, sem os filtros do BI; oportunidades independentes e atividades
arquivadas ficam fora da Agenda pelo serviço existente. RLS mantém o escopo do
VENDEDOR. Alterações salvas recarregam os compromissos e a inteligência comercial.

## Riscos e aplicação

Não integrar antes do PR de independência e da aprovação manual da migration 016.
Os registros legados continuam compartilhando origem; não há backfill silencioso.
O painel consulta os registros do intervalo (até cinco anos) e agrega no servidor;
volumes muito maiores devem ser medidos com plano real antes de otimização.
Validação visual com grande volume real e smoke de produção devem ocorrer depois
da autorização, sem alterar dados para forçar resultados.
