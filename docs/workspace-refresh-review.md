# Master Agenda · Revisão de usabilidade e notificações internas

**SOMENTE PARA REVISÃO. NÃO FAZER MERGE NEM DEPLOY.**
O PR #6 está em rascunho. O `vercel.json` contém `"ignoreCommand":"exit 0"` para impedir build automático; nenhuma migração deve ser executada no Supabase de produção.

## Revisão atual · consolidação da operação comercial

Na branch `feature/targets-funnel-weekly-agenda-20261123`, execute `.\node_modules\.bin\tsx.cmd scripts/review-local.ts` na raiz do projeto. Abra http://127.0.0.1:3100 e use **Entrar como ADMIN DEMO** ou **VENDEDOR DEMO**. O script prepara dados fictícios em PGlite e inicia o site em loopback.

| Módulo | O que conferir |
|---|---|
| Navegação | A barra grafite e o conteúdo claro aparecem também para quem havia escolhido Escuro. Recolha a barra no desktop e use Mais no celular. |
| Agenda e início | Nos cartões, escolha uma situação pelos ícones. Não realizada e Cancelada pedem motivo. Abra os detalhes para ler o histórico. No mês, o clique no compromisso abre essas ações. |
| Agenda, Funil, Vendas, Metas e Equipe | O botão Exportar abre os relatórios do próprio módulo. A janela mostra o período e os filtros que serão usados. Consultar abre a tabela, com páginas de 10 registros. Baixar Excel inclui o recorte completo. |
| Vendas | Registros de vendas reúne a busca, a listagem e o CSV existente. Resultados do período reúne indicadores, projeção e ranking administrativo. O antigo link de relatórios do ADMIN leva a essa visão. Minhas metas continua disponível ao vendedor no endereço anterior. |
| Desempenho | A configuração mostra ativação, métricas e sensibilidade. Os limites e o dia inicial estão em Ajustar dia de início e limites. O simulador usa esperado até hoje e realizado na mesma unidade. Apenas Salvar configuração altera as regras. |
| Excel | A primeira aba traz os registros. As abas seguintes detalham agrupamentos e a última contém o resumo. Início e fim da Agenda incluem a data e a hora de Brasília, inclusive em compromissos que terminam no dia seguinte. |

As 14 modalidades anteriores continuam disponíveis. **Vendas detalhadas** e **Contratos fechados** consultam os mesmos negócios ganhos. As metas de adesões têm apenas o valor cadastrado. O limite continua em 731 dias e 20 mil registros por origem. A exportação e a prévia consultam a base no instante da emissão. Mudanças feitas entre consultas podem atualizar os resultados.

As seções abaixo registram revisões anteriores. As orientações desta seção descrevem a interface vigente.

## Referências de sistemas reconhecidos

- [Linear, 2026](https://linear.app/now/behind-the-latest-design-refresh): ações essenciais à frente, hierarquia consistente e menos ruído visual.
- [Nielsen Norman Group — Progressive Disclosure](https://www.nngroup.com/articles/progressive-disclosure/): opções avançadas aparecem apenas na etapa pertinente.
- [Atlassian — Messaging](https://atlassian.design/foundations/content/designing-messages/): avisos devem indicar um próximo passo; não sobrecarregar o usuário com banners.
- [Android Developers — Adaptive Navigation](https://developer.android.com/design/ui/mobile/guides/layout-and-content/layout-and-nav-patterns): navegação principal adaptada ao desktop e ao celular.

## Revisão tela por tela

| Área | O que foi reorganizado | Como testar |
|---|---|---|
| Início | Prioridades para venda e agenda em cartão compacto; indicadores e atividades com mais respiro | Entre em ADMIN DEMO e VENDEDOR DEMO; verifique a central de atenção |
| Agenda | Filtros e calendário com largura limitada, data e ações próximas | Teste semana/mês e cadastrar compromisso |
| Funil | Categorias com seleção múltipla; datas agrupadas; rolagem somente dentro das colunas | Selecione Casamento + Corporativo e altere datas |
| Vendas | Filtros curtos e adaptáveis, valores com quebra; tabela rolável no próprio quadro | Filtre por área e vendedor |
| Relatórios | Campos agrupados, KPIs menores e espaço correto para tabelas | Alterne datas e relatórios |
| Metas e desempenho | **Resumo**, **Definir metas** e **Alertas** substituem a longa página contínua | Selecione vendedor, clique Definir metas, salve só uma área |
| Metas semanais | Área exclusiva na aba Definir metas; campo semanal compacto | Cadastra uma área, depois as duas |
| Equipe e convites | Cards menores, labels legíveis e botões responsivos | Abrir perfis e testar botões |
| Meu perfil | Somente configuração de conta; removida opção de WhatsApp | Entre como VENDEDOR DEMO |
| Notificações | Sino abre avisos internos; início mostra negociações paradas e agenda semanal | Entre novamente na DEMO e confira alertas |

### Regras dos avisos (sem WhatsApp)

- **Risco de venda**: oportunidade em Prospecção, Orçamento ou Negociação, sem atualização há **7 dias ou mais**. É um sinal de acompanhamento, não uma previsão de perda.
- **Agenda semanal**: no domingo avisa para conferir a **próxima semana**; de segunda a sábado informa o planejamento **da semana atual**. Conta compromissos da Agenda, não oportunidades do Funil.
- **Vendedor**: vê seus próprios riscos e o próprio número de compromissos.
- **Admin**: vê riscos da equipe e quantos vendedores estão com a agenda semanal sem nenhum compromisso.
- Os avisos são **consultados ao abrir a aplicação** e revisados periodicamente. Não há push, WhatsApp ou custo com serviço externo.
- Alertas históricos de desempenho e lembretes de compromissos continuam no sino. Marcar um desses como lido não exclui a atenção do início enquanto a condição estiver presente.

### Densidade e responsividade

A interface nova coloca uma camada de CSS sobre o layout anterior sem alterar rotas nem permissões. Testar em 1440px, 1024px, 768px, 390px e 360px.

Meta: nenhuma rolagem horizontal da página; rolagem local apenas em tabelas e colunas do Funil quando necessário. Os campos de **Formatura** e **Corporativo / Social** devem aparecer na mesma linha que seus respectivos quadradinhos, sem texto isolado abaixo.

### Como abrir a revisão

```powershell
cd "$env:USERPROFILE\OneDrive\Documents\master-agenda"
git fetch --no-prune origin feature/targets-funnel-weekly-agenda-20261123
git switch --detach FETCH_HEAD
npx.cmd --yes pnpm@10 exec tsx scripts/review-local.ts
```

Endereço: http://127.0.0.1:3100 — **Entrar como ADMIN DEMO** ou **VENDEDOR DEMO**.

O banco de revisão é local e separado do Supabase. Os testes automáticos não substituem a revisão visual pelo responsável.


## Master Studio — revisão de 24/11/2026

Nova estrutura de interface, sem alterar modelo de dados, regras comerciais ou permissões.

- Menu claro com grupos **Meu trabalho**, **Resultados**, **Administração**, **Minha conta**. Os vendedores têm acesso direto a **Minhas metas** (relatório mensal existente).
- Início reconstruído: agenda Hoje/Próximos, ritmo da semana, prioridades e acesso às metas. Detalhamento por tipo, situação, área e responsável fica recolhido.
- Agenda: Calendário/Lista com Dia, Semana, Mês.
- Funil: Quadro/Lista, áreas multisseleção recolhíveis, filtro de criação preservado. Ambas as visualizações usam as mesmas operações de mudança de etapa e exclusão segura.
- Metas e desempenho: navegação antes de filtros; formulário mensal e semanal em modos independentes; alertas separados.
- Relatórios: Resultados/Contratos; sem indicadores duplicados. Vendedor abre o segmento compatível com suas áreas, com opção de trocar.
- Análise comercial: Resultados/Negociações/Atividades, filtros avançados opcionais.
- Identidade Master Studio: superfícies claras, índigo, tipografia consistente, menus e controles compactos. Sem alteração do logo original.

Referências: [HubSpot Sales Workspace](https://knowledge.hubspot.com/prospecting/review-sales-activity-in-the-sales-workspace), [Salesforce Kanban](https://trailhead.salesforce.com/content/learn/modules/leads_opportunities_lightning_experience/visualize-success-with-path-and-kanban), [Linear design refresh](https://linear.app/now/behind-the-latest-design-refresh).

Validação visual necessária: ADMIN e VENDEDOR, desktop 1440/1024, celular 390/360. Verificar cada alternância e formulário, inclusive abrir e salvar um compromisso e avançar oportunidade. Não publicar antes da aprovação.


### Refinamento para revisão no PR #6

- Funil com cartões mais compactos e menu contextual no quadro e na lista. Busca e responsável na primeira linha; áreas e período de criação em filtros recolhíveis, com contagem e limpeza conjunta. O painel lateral abre em leitura e mantém detalhes, atividades vinculadas e histórico. A mudança de etapa continua disponível por menu; ganho, perda e exclusão usam as confirmações existentes.
- O início do vendedor resume a meta de faturamento do mês e o valor ainda necessário. O aviso de chegada aparece uma vez por perfil na sessão do navegador. A central do sino inclui histórico e filtro de não lidas.
- Agenda semanal e mensal mostram até três atividades por dia. “Ver todos” abre o dia selecionado. O restante das operações da Agenda usa os formulários existentes.
- O vendedor consulta as próprias metas semanais ao lado da visão mensal. Formatura mostra contratos de negócios ganhos e registra somente a meta de adesões. Corporativo/Social mostra valor ganho. ADMIN continua responsável por cadastrar ou alterar metas.
- Aparência Claro, Escuro e Automático na barra superior, com preferência local. A transparência é reservada às superfícies de navegação, com alternativas para redução de transparência e movimento.

Referências centrais: [Apple HIG](https://developer.apple.com/design/human-interface-guidelines/), [Liquid Glass](https://developer.apple.com/documentation/technologyoverviews/liquid-glass), [Apple Calendar](https://support.apple.com/en-asia/guide/iphone/iphfd1054569/ios), [Linear Board](https://linear.app/docs/board-layout), [Attio Kanban](https://attio.com/help/reference/managing-your-data/views/create-and-manage-kanban-views) e [Attio record previews](https://attio.com/help/reference/managing-your-data/records/create-and-view-records).

A DEMO usa uma base PGlite separada das revisões anteriores, iniciada com os perfis fictícios. O roteiro inclui nome longo e valor alto no Funil, compromissos no mesmo dia, metas nos dois segmentos, vendedor sem meta, convite pendente e avisos internos. Os dados e as capturas são locais.

No navegador, o quadro ADMIN e o início VENDEDOR foram medidos em 360, 390, 430, 768, 1024, 1280, 1440 e 1920 px. O documento não rolou na horizontal. A rolagem do quadro entre 768 e 1280 px ficou contida no próprio Kanban. A revisão visual cobriu os fluxos principais, incluindo Agenda, metas, painel lateral, notificações e os temas claro e escuro. O movimento por menu, os fechamentos e as duas entradas da confirmação de exclusão foram exercitados somente em registros fictícios. O gesto nativo de arrastar não foi confirmado no navegador integrado e fica para a revisão manual.

### Central de relatórios e refinamento da aparência

A Central aparece em Resultados para ADMIN e VENDEDOR. A consulta usa a sessão atual e as permissões do banco. ADMIN pode organizar a visão por equipe ou responsável. VENDEDOR tem acesso ao próprio recorte, inclusive na exportação. O relatório comercial anterior continua disponível.

- A Agenda usa o início dos compromissos. O Funil usa a data de cadastro e a etapa atual. Ganhos, perdas e conversão usam a data de fechamento. O relatório de acompanhamento considera oportunidades abertas com sete dias completos sem atualização na data da consulta.
- Metas mensais e semanais incluem períodos que cruzam o intervalo selecionado. Cada meta é comparada aos ganhos do seu período completo e segmento. As metas mensais legadas aparecem quando ainda são a fonte daquele período. Adesões realizadas e valores recebidos ficam fora dos cálculos.
- A prévia mostra até oito registros por aba. O Excel inclui registros completos, com limite de 20 mil linhas por consulta de origem e 731 dias por período. Ao ultrapassar o limite, a aplicação pede um recorte menor. Datas seguem Brasília e os valores em reais permanecem numéricos. Texto de cliente ou justificativa permanece uma célula de texto no Excel.
- Claro, Escuro e Master Clássico estão disponíveis junto com Automático. Master Clássico mantém a barra lateral grafite e o conteúdo claro. A escolha fica registrada no navegador.

O roteiro de desenvolvimento tem uma base PGlite própria para esta etapa. A configuração do deploy e as migrations existentes continuam preservadas.

A validação desta rodada confirmou o arrastar e soltar nativo no Chrome no DEMO, com a etapa preservada após recarregar. As planilhas dos 14 tipos de relatório foram baixadas e reabertas em dois leitores de XLSX.
