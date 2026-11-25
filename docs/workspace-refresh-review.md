# Master Agenda · Revisão de usabilidade e notificações internas

**SOMENTE PARA REVISÃO. NÃO FAZER MERGE NEM DEPLOY.**
O PR #6 está em rascunho. O `vercel.json` contém `"ignoreCommand":"exit 0"` para impedir build automático; nenhuma migração deve ser executada no Supabase de produção.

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
