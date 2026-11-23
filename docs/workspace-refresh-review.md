# Master Agenda 2.0 — revisão visual (somente DEMO)

**NÃO PUBLICAR:** este PR permanece em rascunho. Não executar migrações 017/018 no Supabase de produção. Não fazer merge sem aprovação do responsável. O `vercel.json` contém `"ignoreCommand":"exit 0"` para ignorar builds na Vercel.

## Referências adotadas
- [Linear — UI refresh 2026](https://linear.app/now/behind-the-latest-design-refresh): hierarquia visual, abas discretas, sidebar e densidade confortável.
- [Attio — navegação](https://attio.com/help/reference/attio-101/introduction-to-navigating-attio): separação entre navegação e conteúdo CRM.
- [Material 3 — adaptive layout](https://developer.android.com/codelabs/adaptive-material-guidance): adaptar os padrões de navegação por largura.
- [Nielsen Norman Group — Data Tables](https://www.nngroup.com/articles/data-tables/): preserve a comparação e a legibilidade com overflow horizontal **somente dentro da tabela**.

A estética final é própria da Master: sidebar grafite, superfície clara, acentos discretos verdes, cantos moderados e tipografia compacta.

## O que mudou
1. Menu lateral agrupado em Visão comercial / Gestão da equipe / Minha conta, com rótulos mais curtos.
2. Navegação móvel de 5 destinos: Início, Agenda, Funil, Vendas e **Mais** (abre o menu completo).
3. Barra superior e títulos mais baixos, ferramentas e filtros em linhas que se adaptam, sem ultrapassar a largura.
4. Indicadores, painéis, metas, rankings e formulários menores e com proporções consistentes.
5. Funil horizontal com rolagem **somente dentro do quadro** no desktop/tablet. No celular, etapas acessíveis por abas.
6. Tabelas e campos grandes com contêiner responsivo e textos quebráveis quando adequado.
7. Simulação do lembrete pelo WhatsApp na aba Configurações do VENDEDOR DEMO, sem envio real.

## Como testar sem tocar em produção

Na pasta do repositório local, usando a branch de revisão:

```powershell
git fetch --no-prune origin feature/targets-funnel-weekly-agenda-20261123
git switch --detach FETCH_HEAD
npx.cmd --yes pnpm@10 exec tsx scripts/review-local.ts
```

Abrir http://127.0.0.1:3100 e clicar em **Entrar como ADMIN DEMO** ou **Entrar como VENDEDOR DEMO**.

O banco de revisão é PGlite isolado; o login original não tem efeito nesse banco.

## Roteiro de aprovação visual

| Largura | Perfil | Telas | Critério |
|---|---|---|---|
| Desktop 1440px | ADMIN | Visão geral, Agenda, Funil, Metas, Vendas, Relatórios | Cards alinhados; filtros e tabelas cabem; sidebar agrupada |
| Notebook 1024px | ADMIN | Funil, Relatórios, Acompanhamento | Não há barra horizontal na página; rolagem do Funil acontece dentro do quadro |
| Tablet 768px | ADMIN | Agenda, Metas, Funil | Abas e controles adaptáveis, sem cortar botões |
| Mobile 390px | VENDEDOR | Início, Agenda, Funil, Vendas, Configurações | Navegação inferior com 'Mais', texto legível, sem vazamento lateral |
| Mobile 360px | VENDEDOR | Metas pessoais, Funil | Indicadores compactos e cards sem romper limites |

### Teste do lembrete (apenas simulado)

1. Entrar como VENDEDOR DEMO, abrir **Mais → Meu Perfil**.
2. Em **Lembrete da Agenda pelo WhatsApp**, digitar um número **fictício no formato E.164** (ex.: +5584999999999).
3. Marcar recebimento e consentimento; clicar **Salvar preferência**.
4. Clicar **Simular envio de domingo**.
5. Verificar a prévia da mensagem e a confirmação **Enviado: NÃO**.

O endpoint de simulação só é habilitado no localhost/DEMO com PGlite da revisão; não faz requisições externas. **Não teste números reais na DEMO.**

## Notas
- A Vercel pode registrar um status de commit 'success' quando **ignora** o build; isso não indica publicação. O bloqueio está documentado em [Vercel ignoreCommand](https://vercel.com/docs/project-configuration/vercel-json).
- A prévia simulada não garante compatibilidade com a futura mensagem-modelo oficial aprovada pela Meta.
- A validação automática (testes, lint, tipos, build) não substitui a aprovação visual do usuário.
