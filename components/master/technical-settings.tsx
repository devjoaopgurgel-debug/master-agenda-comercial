'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  Activity,
  ArrowDownUp,
  ArrowLeft,
  ArrowRight,
  ClipboardList,
  LayoutGrid,
  Link2,
  LoaderCircle,
  Plug,
  ShieldCheck,
  UserRoundCog,
} from 'lucide-react';
import { api } from './api';
import {
  auditActions,
  connectionLabels,
  plannedCompany,
  technicalTabs,
  type IntegrationStatus,
  type SyncSummary,
  type AutomatedSyncSummary,
  type TechnicalTab,
  type TechnicalView,
} from '@/lib/technical-settings';

const tabIcons = {
  'visao-geral': LayoutGrid,
  integracoes: Plug,
  vinculos: Link2,
  sincronizacao: ArrowDownUp,
  permissoes: UserRoundCog,
  seguranca: ShieldCheck,
  auditoria: ClipboardList,
  diagnostico: Activity,
};

const dateTime = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/Sao_Paulo',
});
const timestamp = (value: string) => dateTime.format(new Date(value));
const connectionLabel = (integration: IntegrationStatus | null) =>
  integration
    ? connectionLabels[integration.connection_status]
    : 'Não configurada';

function Panel({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="panel technical-panel">
      <div className="technical-panel-heading">
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {children}
    </section>
  );
}

function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="technical-facts">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function IntegrationFacts({
  integration,
}: {
  integration: IntegrationStatus | null;
}) {
  return (
    <Facts
      items={[
        ['Companhia prevista', plannedCompany],
        ['Modalidade prevista', 'Somente leitura'],
        ['Estado do cadastro', connectionLabel(integration)],
        [
          'Ativação registrada',
          integration?.enabled
            ? 'Habilitada no cadastro local'
            : 'Desabilitada',
        ],
        [
          'Fonte comercial',
          integration?.source_approved
            ? 'Aprovação registrada'
            : 'Aguardando homologação',
        ],
      ]}
    />
  );
}

function Prerequisites() {
  return (
    <Panel title="Requisitos de ativação">
      <ol className="technical-checklist">
        <li>
          Homologar a exclusividade comercial dos responsáveis vinculados e a
          origem das observações.
        </li>
        <li>
          Aprovar o procedimento de autorização corporativa, reconexão e
          revogação no fornecedor.
        </li>
        <li>
          Validar a sincronização e a política de retenção antes do
          processamento real.
        </li>
      </ol>
    </Panel>
  );
}

function Overview({ integration }: { integration: IntegrationStatus | null }) {
  return (
    <>
      <div className="technical-columns">
        <Panel
          title="BotConversa / MAJU"
          description="Integração prevista para acompanhar a origem e a distribuição dos leads comerciais."
        >
          <IntegrationFacts integration={integration} />
        </Panel>
        <Panel title="Operação da Master Agenda">
          <Facts
            items={[
              ['Conexão permanente', 'Indisponível nesta etapa'],
              ['Sincronização', 'Desativada · sem agendamento'],
              ['Central de Leads', 'Disponível para consulta local'],
              [
                'Última operação registrada',
                integration?.last_operation_at
                  ? timestamp(integration.last_operation_at)
                  : 'Sem eventos de auditoria',
              ],
            ]}
          />
          <div className="technical-note">
            <ShieldCheck size={18} aria-hidden="true" />
            <p>
              O consentimento de leitura abrange a empresa inteira. A
              exclusividade comercial dos vínculos exige homologação.
            </p>
          </div>
        </Panel>
      </div>
      <Prerequisites />
    </>
  );
}

function Integrations({
  integration,
}: {
  integration: IntegrationStatus | null;
}) {
  return (
    <>
      <div className="technical-columns">
        <Panel
          title="BotConversa / MAJU"
          description="Integração prevista para acompanhar eventos de captação e distribuição da operação comercial."
        >
          <IntegrationFacts integration={integration} />
          <Facts
            items={[
              ['Autenticação corporativa', 'Aguardando homologação'],
              [
                'Autorização da companhia',
                'Ainda não verificada pela Master Agenda',
              ],
              [
                'Expiração e reautenticação',
                'Disponíveis após uma autorização validada',
              ],
              ['Ferramentas autorizadas', 'Nenhuma'],
              [
                'Isolamento comercial',
                'Exclusividade por responsável · aguardando homologação',
              ],
              [
                'Último acontecimento técnico',
                integration?.last_operation_at
                  ? timestamp(integration.last_operation_at)
                  : 'Sem registro',
              ],
            ]}
          />
        </Panel>
        <Panel
          title="Operações pendentes"
          description="A execução corporativa depende de autorização técnica e dos controles de segurança da integração."
        >
          <Facts
            items={[
              ['Autorização', 'Conectar, reautenticar, testar e desconectar'],
              ['Sincronização', 'Pausar, retomar e sincronizar agora'],
              [
                'Privacidade',
                'Somente leitura abrange a companhia. O isolamento comercial depende dos vínculos confirmados.',
              ],
            ]}
          />
          <p className="technical-panel-note">
            Uma futura desconexão local terá efeito apenas na Master Agenda. A
            revogação no fornecedor seguirá um procedimento separado.
          </p>
          <Link
            className="secondary technical-inline-link"
            href="?aba=auditoria"
          >
            Consultar histórico
          </Link>
        </Panel>
      </div>
      <Prerequisites />
    </>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="technical-empty">
      <p>{children}</p>
    </div>
  );
}

function Pagination({
  page,
  hasNext,
  onPage,
}: {
  page: number;
  hasNext: boolean;
  onPage: (page: number) => void;
}) {
  if (page === 1 && !hasNext) return null;
  return (
    <nav className="technical-pagination" aria-label="Paginação">
      <button
        type="button"
        className="secondary"
        disabled={page === 1}
        onClick={() => onPage(page - 1)}
      >
        <ArrowLeft size={15} aria-hidden="true" /> Anterior
      </button>
      <span>Página {page}</span>
      <button
        type="button"
        className="secondary"
        disabled={!hasNext}
        onClick={() => onPage(page + 1)}
      >
        Próxima <ArrowRight size={15} aria-hidden="true" />
      </button>
    </nav>
  );
}

const mappingLabels = {
  SUPERVISAO: 'Supervisão de leads',
  VENDEDOR: 'Vendedor',
  FORA_OPERACAO: 'Fora da operação de leads',
} as const;

function Mappings({
  mappings,
  onPage,
}: {
  mappings: Extract<TechnicalView, { tab: 'vinculos' }>['mappings'];
  onPage: (page: number) => void;
}) {
  return (
    <Panel
      title="Usuários vinculados"
      description="A classificação reflete o perfil interno atual. A exclusividade exige confirmação administrativa expressa."
    >
      {mappings.rows.length ? (
        <ul className="technical-records">
          {mappings.rows.map((row) => (
            <li key={row.id}>
              <header>
                <strong>{row.display_name}</strong>
                <span>
                  {row.ended_at
                    ? 'Vínculo encerrado'
                    : row.suspended_at
                      ? 'Vínculo suspenso'
                      : 'Vínculo ativo'}
                </span>
              </header>
              <Facts
                items={[
                  ['Classificação interna', mappingLabels[row.classification]],
                  ['Identificador interno', row.profile_id],
                  ['Identificador externo', row.external_id],
                  ['Companhia', row.company_id],
                  [
                    'Exclusividade comercial',
                    row.exclusive_confirmed_at
                      ? 'Confirmada em ' + timestamp(row.exclusive_confirmed_at)
                      : 'Aguardando confirmação',
                  ],
                  ['Última atualização', timestamp(row.updated_at)],
                ]}
              />
            </li>
          ))}
        </ul>
      ) : (
        <Empty>
          Nenhum vínculo nesta página. Os vínculos reais serão cadastrados após
          homologação do fornecedor.
        </Empty>
      )}
      <Pagination {...mappings} onPage={onPage} />
      <p className="technical-panel-note">
        O cadastro, a confirmação e a suspensão estão preparados para ensaios
        isolados. O diretório real e as alterações pela interface dependem de
        homologação.
      </p>
    </Panel>
  );
}

function Sync({
  integration,
  simulation,
  automation,
}: {
  integration: IntegrationStatus | null;
  simulation: SyncSummary | null;
  automation: AutomatedSyncSummary | null;
}) {
  return (
    <>
      <Panel
        title="Sincronização"
        description="Fundação de sincronização disponível em laboratório isolado. A execução real depende de homologação."
      >
        <Facts
          items={[
            ['Estado', 'Desativada'],
            [
              'Aprovação da fonte',
              integration?.source_approved ? 'Registrada' : 'Pendente',
            ],
            [
              automation?.real_state === 'AUTORIZADA'
                ? 'Última rodada'
                : 'Última simulação',
              simulation
                ? timestamp(simulation.started_at) +
                  ' · ' +
                  {
                    EXECUTANDO: 'Em andamento',
                    CONCLUIDA: 'Concluída',
                    PARCIAL: 'Parcial',
                    FALHA: 'Falha',
                    EXPIRADA: 'Expirada',
                  }[simulation.status]
                : 'Sem registro',
            ],
            [
              'Observações na última rodada',
              simulation?.observations ?? 'Sem registro',
            ],
            ['Próxima execução', 'Sem agendamento'],
            ['Frequência proposta', '60 segundos · sujeita a homologação'],
            [
              'Páginas, falhas e descartes',
              simulation
                ? [
                    simulation.pages,
                    simulation.failures,
                    simulation.discarded,
                  ].join(' / ')
                : 'Sem registro',
            ],
          ]}
        />
      </Panel>
      <AutomationSummary automation={automation} />
    </>
  );
}

function AutomationSummary({
  automation,
}: {
  automation: AutomatedSyncSummary | null;
}) {
  const measured = !!automation?.last_started;
  return (
    <Panel
      title="Execução automatizada"
      description="Indicadores técnicos da sincronização e dos controles do serviço."
    >
      <Facts
        items={[
          [
            'Identidade de serviço',
            automation?.real_state === 'AUTORIZADA'
              ? 'Aprovada para execução real'
              : automation?.real_state === 'COTA_BLOQUEADA'
                ? 'Bloqueada por limite de consumo'
                : automation?.service_enabled
                  ? 'Aprovada para simulação'
                  : 'Preparada · desativada',
          ],
          [
            'Intervalo previsto',
            `${automation?.interval_seconds ?? 120} segundos`,
          ],
          [
            'Última rodada',
            automation?.last_started
              ? `${timestamp(automation.last_started)} · ${automation.last_status ?? 'Sem estado'}`
              : 'Sem execução',
          ],
          [
            'Sinal da execução',
            automation?.heartbeat === 'RECENTE'
              ? 'Recente'
              : automation?.heartbeat === 'ATRASADA'
                ? 'Atrasado'
                : 'Sem registro',
          ],
          [
            'Última observação registrada',
            automation?.last_success
              ? timestamp(automation.last_success)
              : 'Sem registro',
          ],
          [
            'Duração da rodada',
            automation?.duration_ms != null
              ? `${(automation.duration_ms / 1000).toFixed(1)} s`
              : 'Sem medição',
          ],
          [
            'Maior latência de consulta',
            automation?.max_latency_ms != null
              ? `${automation.max_latency_ms} ms`
              : 'Sem medição',
          ],
          [
            'Observações / falhas / descartes',
            measured
              ? `${automation.observations} / ${automation.failures} / ${automation.discarded}`
              : 'Sem medição',
          ],
          [
            'Cobertura confirmada',
            measured
              ? `${automation.fresh_total} de ${automation.known_total}`
              : 'Sem medição',
          ],
          [
            'Confirmações sem validade',
            measured ? String(automation.expired_total) : 'Sem medição',
          ],
          ['Agendamento externo', 'Bloqueado'],
        ]}
      />
    </Panel>
  );
}

function Permissions({
  permissions,
}: {
  permissions: Extract<TechnicalView, { tab: 'permissoes' }>['permissions'];
}) {
  return (
    <>
      <Panel
        title="Administradores e proprietário técnico"
        description="Permissões comerciais derivadas do perfil ADMIN. O acesso técnico é exclusivo do proprietário."
      >
        {permissions.length ? (
          <ul className="technical-records">
            {permissions.map((row, index) => (
              <li key={index}>
                <header>
                  <strong>{row.display_name}</strong>
                  {row.granted_at && <span>{timestamp(row.granted_at)}</span>}
                </header>
                <p>
                  {row.access_kind === 'TECHNICAL_OWNER'
                    ? 'Identidade técnica'
                    : 'Administrador comercial'}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>Nenhuma concessão vigente registrada.</Empty>
        )}
      </Panel>
      <Panel title="Capacidades por identidade">
        <Facts
          items={[
            [
              'Identidade técnica',
              'Todas as atribuições comerciais do ADMIN e acesso exclusivo às integrações, vínculos, sincronização, segurança e auditoria técnica.',
            ],
            [
              'ADMIN',
              'Administração comercial, Central de Leads e atendimento próprio quando houver vínculo confirmado.',
            ],
            [
              'VENDEDOR',
              'Acesso aos próprios registros comerciais e leads elegíveis.',
            ],
          ]}
        />
      </Panel>
    </>
  );
}

function Security() {
  return (
    <Panel
      title="Proteção do acesso técnico"
      description="Controles da aplicação validados em ambiente isolado."
    >
      <Facts
        items={[
          [
            'Identidade protegida',
            'A conta técnica fica protegida contra edição, desativação e recuperação pelos fluxos comuns da equipe.',
          ],
          [
            'Separação de permissões',
            'O acesso técnico é individual. O perfil ADMIN e os vínculos com atendentes externos não concedem esse acesso.',
          ],
          [
            'Sessões',
            'As consultas exigem uma sessão vigente. Mudanças autorizadas de acesso invalidam sessões anteriores.',
          ],
          [
            'Recuperação privilegiada',
            'O procedimento operacional exige verificação corporativa da identidade, dupla revisão e registro da intervenção.',
          ],
          [
            'Decisões pendentes',
            'Designar os responsáveis por aprovação e recuperação e formalizar a retenção de auditoria.',
          ],
        ]}
      />
    </Panel>
  );
}

function Audit({
  audit,
  onPage,
}: {
  audit: Extract<TechnicalView, { tab: 'auditoria' }>['audit'];
  onPage: (page: number) => void;
}) {
  return (
    <>
      {audit.rows.length ? (
        <ul className="technical-records">
          {audit.rows.map((row) => (
            <li key={row.id}>
              <header>
                <strong>{auditActions[row.action]}</strong>
                <time dateTime={row.recorded_at}>
                  {timestamp(row.recorded_at)}
                </time>
              </header>
              <Facts
                items={[
                  ['Responsável', row.actor_name],
                  ['Resultado', 'Registrado na auditoria local'],
                ]}
              />
            </li>
          ))}
        </ul>
      ) : (
        <Empty>Nenhum evento de auditoria para esta consulta.</Empty>
      )}
      <Pagination {...audit} onPage={onPage} />
    </>
  );
}

function Diagnostic({
  integration,
  mcp,
  simulation,
  automation,
}: Extract<TechnicalView, { tab: 'diagnostico' }>) {
  return (
    <>
      <Panel
        title="Verificação local"
        description="A consulta verifica o serviço autenticado e o acesso ao cadastro da integração no banco local da aplicação."
      >
        <Facts
          items={[
            ['Serviço de consulta', 'Disponível'],
            ['Leitura do cadastro', 'Verificada'],
            ['Cadastro local BotConversa / MAJU', connectionLabel(integration)],
            [
              'Transporte corporativo',
              mcp.external === 'BLOQUEADA'
                ? 'Bloqueado'
                : 'Autorizado pelo proprietário',
            ],
            [
              'Catálogo histórico',
              `${mcp.historicalCount} ferramentas registradas`,
            ],
            ['Candidatas à homologação', mcp.candidateTools.join(', ')],
            [
              'Ferramentas autorizadas para execução real',
              String(mcp.realToolsAuthorized),
            ],
            ['Credenciais', 'Cofre não consultado nesta tela'],
            ['Pausa, desligamento e recuperação', 'Controles preparados'],
            [
              mcp.lifecycle === 'CORPORATIVA'
                ? 'Última sincronização registrada'
                : 'Última sincronização simulada',
              simulation?.status ?? 'Sem execução registrada',
            ],
            [
              'Homologação externa',
              'Depende de verificação corporativa do escopo comercial e da autorização.',
            ],
          ]}
        />
      </Panel>
      <AutomationSummary automation={automation} />
    </>
  );
}

function SettingsContent({ tab }: { tab: TechnicalTab }) {
  const [page, setPage] = useState(1);
  const [action, setAction] = useState('');
  const [retry, setRetry] = useState(0);
  const requestKey = [tab, page, action, retry].join('/');
  const [result, setResult] = useState<{
    key: string;
    data?: TechnicalView;
    denied?: boolean;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (tab === 'auditoria' || tab === 'vinculos')
      params.set('page', String(page));
    if (action) params.set('action', action);
    api<TechnicalView>('/api/technical/' + tab + '?' + params, {
      signal: controller.signal,
      cache: 'no-store',
    })
      .then((data) => {
        if (!controller.signal.aborted) setResult({ key: requestKey, data });
      })
      .catch((error: { status?: number }) => {
        if (!controller.signal.aborted)
          setResult({
            key: requestKey,
            denied: error.status === 401 || error.status === 403,
          });
      });
    return () => controller.abort();
  }, [tab, page, action, retry, requestKey]);

  const pending = result?.key !== requestKey;
  const data = pending ? undefined : result.data;
  let content: ReactNode;
  if (pending) {
    content = (
      <output className="loading-state">
        <LoaderCircle size={22} className="spin" aria-hidden="true" />{' '}
        Carregando consulta…
      </output>
    );
  } else if (!data) {
    content = (
      <div className="alert error" role="alert">
        {result.denied
          ? 'Acesso não autorizado.'
          : 'Não foi possível carregar esta consulta.'}
        {!result.denied && (
          <button type="button" onClick={() => setRetry(retry + 1)}>
            Tentar novamente
          </button>
        )}
      </div>
    );
  } else {
    switch (data.tab) {
      case 'visao-geral':
        content = <Overview integration={data.integration} />;
        break;
      case 'integracoes':
        content = <Integrations integration={data.integration} />;
        break;
      case 'vinculos':
        content = <Mappings mappings={data.mappings} onPage={setPage} />;
        break;
      case 'sincronizacao':
        content = (
          <Sync
            integration={data.integration}
            simulation={data.simulation}
            automation={data.automation}
          />
        );
        break;
      case 'permissoes':
        content = <Permissions permissions={data.permissions} />;
        break;
      case 'seguranca':
        content = <Security />;
        break;
      case 'auditoria':
        content = <Audit audit={data.audit} onPage={setPage} />;
        break;
      case 'diagnostico':
        content = <Diagnostic {...data} />;
        break;
    }
  }

  if (tab !== 'auditoria') return content;
  return (
    <Panel
      title="Histórico técnico"
      description="Eventos administrativos registrados para a companhia prevista. Horários de Brasília."
    >
      <label className="technical-filter">
        <span>Tipo de evento</span>
        <select
          value={action}
          onChange={(event) => {
            setAction(event.target.value);
            setPage(1);
          }}
        >
          <option value="">Todos os eventos</option>
          {Object.entries(auditActions).map(([value, label]) => (
            <option value={value} key={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {content}
    </Panel>
  );
}

export function TechnicalSettings({ tab }: { tab: TechnicalTab }) {
  return (
    <div className="technical-settings">
      <nav
        className="technical-tabs"
        aria-label="Seções das configurações do sistema"
      >
        {(Object.keys(technicalTabs) as TechnicalTab[]).map((key) => {
          const Icon = tabIcons[key];
          return (
            <Link
              key={key}
              href={'?aba=' + key}
              prefetch={false}
              aria-current={tab === key ? 'page' : undefined}
            >
              <Icon size={17} aria-hidden="true" />
              <span>{technicalTabs[key].label}</span>
            </Link>
          );
        })}
      </nav>
      <section
        className="technical-content"
        aria-label={technicalTabs[tab].label}
      >
        <SettingsContent key={tab} tab={tab} />
      </section>
    </div>
  );
}
