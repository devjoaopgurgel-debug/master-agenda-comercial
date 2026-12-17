import type { Db } from '../../lib/server/db';
import type { LeadHistory } from '../../lib/commercial-leads';

type People = {
  owner: string;
  supervisor: string;
  seller: string;
  secondSeller: string;
  admin: string;
};

// Used only by isolated integration tests and the local browser preview.
export async function seedCommercialLeadFixtures(
  db: Db,
  people: People,
  now = new Date(),
) {
  const { owner, supervisor, seller, secondSeller, admin } = people;
  const at = (minutes: number) => new Date(now.valueOf() - minutes * 60_000);
  const {
    rows: [connection],
  } = await db.query<{ id: string }>(
    "INSERT INTO master_internal.integration_connections(provider,company_id,source_approved_at,source_approved_by) VALUES('BOTCONVERSA','90401',$1,$2) RETURNING id",
    [at(28_800), owner],
  );
  const {
    rows: [blocked],
  } = await db.query<{ id: string }>(
    "INSERT INTO master_internal.integration_connections(provider,company_id) VALUES('BOTCONVERSA','90402') RETURNING id",
  );
  for (const [number, id] of [supervisor, seller, secondSeller].entries()) {
    await db.query(
      'INSERT INTO master_internal.integration_user_mappings(connection_id,external_responsible_id,profile_id,linked_by,linked_at) VALUES($1,$2,$3,$4,$5)',
      [connection.id, 'fixture-attendant-' + number, id, owner, at(28_800)],
    );
  }

  async function demand(
    key: string,
    name: string | null,
    segment: string | null,
    services: string[],
    responsibility: string,
    responsible: string | null,
    options: {
      status?: string;
      info?: string;
      observedMinutes?: number;
      externalContact?: string;
      otherSource?: boolean;
      own?: boolean;
      eventDate?: string;
    } = {},
  ) {
    const {
      rows: [lead],
    } = await db.query<{ id: string }>(
      `INSERT INTO master_leads.commercial_leads(
        connection_id,company_id,demand_key,external_contact_id,display_name,segment,services,event_date,
        captured_at,case_status,responsibility,responsible_user_id,information_status,last_observed_at,self_service
      ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
      [
        options.otherSource ? blocked.id : connection.id,
        options.otherSource ? '90402' : '90401',
        key,
        options.externalContact ?? 'fake-contact-' + key,
        name,
        segment,
        services,
        options.eventDate ?? null,
        at(4500),
        options.status ?? 'ABERTO',
        responsibility,
        responsible,
        options.info ?? 'CONFIRMADA',
        at(options.observedMinutes ?? 10),
        options.own ?? false,
      ],
    );
    await event(lead.id, 'CAPTADO', 4500, null, null, { source: 'CAPTACAO' });
    return lead.id;
  }

  async function event(
    id: string,
    type: LeadHistory['event_type'],
    minutes: number,
    previous: string | null,
    next: string | null,
    options: {
      source?: LeadHistory['source'];
      actor?: string;
      key?: string;
    } = {},
  ) {
    const source = options.source ?? 'EVENTO_ORIGEM';
    await db.query(
      `INSERT INTO master_leads.lead_events(lead_id,source,event_key,event_type,
        occurred_at,observed_at,previous_responsible_id,next_responsible_id,actor_user_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        id,
        source,
        options.key ?? type + '-' + minutes,
        type,
        source === 'OBSERVACAO' ? null : at(minutes),
        at(minutes),
        previous,
        next,
        options.actor ?? null,
      ],
    );
  }

  const pending = await demand(
    'pending',
    'Projeto Aurora (fictício)',
    'CASAMENTO',
    ['BUFFET', 'FOTOGRAFIA'],
    'SUPERVISAO',
    supervisor,
    { externalContact: 'fake-contact-shared', eventDate: '2027-05-22' },
  );
  await event(pending, 'ATRIBUICAO_CONFIRMADA', 200, null, supervisor);
  const captured = await demand(
    'capture',
    null,
    null,
    ['LOCACAO'],
    'AGUARDANDO_CONFIRMACAO',
    null,
    {
      info: 'AGUARDANDO_CONFIRMACAO',
      externalContact: 'fake-contact-shared',
      status: 'DESCONHECIDO',
    },
  );
  const closed = await demand(
    'closed',
    'Projeto Horizonte (fictício)',
    'BATIZADO',
    ['BUFFET'],
    'SUPERVISAO',
    supervisor,
    { status: 'ENCERRADO' },
  );
  await event(closed, 'ATRIBUICAO_CONFIRMADA', 350, null, supervisor);
  await event(closed, 'ENCERRADO', 150, supervisor, null);
  const distributed = await demand(
    'distributed',
    'Turma Ipê (fictícia)',
    'FORMATURA',
    ['FOTOGRAFIA'],
    'VENDEDOR',
    secondSeller,
  );
  await event(distributed, 'ATRIBUICAO_CONFIRMADA', 700, null, supervisor);
  await event(distributed, 'DISTRIBUIDO', 610, supervisor, seller);
  await event(distributed, 'REDISTRIBUIDO', 400, seller, secondSeller);
  const returned = await demand(
    'returned',
    'Projeto Lume (fictício)',
    'CORPORATIVO',
    ['LOCACAO', 'BUFFET'],
    'SUPERVISAO',
    supervisor,
  );
  await event(returned, 'ATRIBUICAO_CONFIRMADA', 600, null, supervisor);
  await event(returned, 'DISTRIBUIDO', 480, supervisor, seller);
  await event(returned, 'RETORNO_SUPERVISAO', 320, seller, supervisor);
  const unknown = await demand(
    'unknown',
    'Projeto Riacho (fictício)',
    null,
    ['FOTOGRAFIA'],
    'DESCONHECIDO',
    null,
  );
  await event(unknown, 'RESPONSAVEL_DESCONHECIDO', 100, supervisor, null);
  const other = await demand(
    'other',
    'Projeto Serra (fictício)',
    'ANIVERSARIO',
    [],
    'OUTRO_SETOR',
    null,
  );
  await event(other, 'ENCAMINHADO_OUTRO_SETOR', 240, supervisor, null);
  const own = await demand(
    'own',
    'Projeto Brisa (fictício)',
    'CASAMENTO',
    ['BUFFET'],
    'SUPERVISAO',
    supervisor,
    { own: true },
  );
  await event(own, 'ATRIBUICAO_CONFIRMADA', 300, null, supervisor);
  await event(own, 'ATENDIMENTO_PROPRIO', 250, supervisor, supervisor, {
    source: 'CLASSIFICACAO_LOCAL',
    actor: supervisor,
  });
  const stale = await demand(
    'stale',
    'Projeto Pátio (fictício)',
    'CORPORATIVO',
    ['LOCACAO'],
    'SUPERVISAO',
    supervisor,
    { observedMinutes: 1560, own: true },
  );
  await event(stale, 'ATRIBUICAO_CONFIRMADA', 1800, null, supervisor);
  await event(stale, 'ATENDIMENTO_PROPRIO', 1600, supervisor, supervisor, {
    source: 'CLASSIFICACAO_LOCAL',
    actor: supervisor,
  });
  const detected = await demand(
    'detected',
    'Projeto Sol (fictício)',
    'ANIVERSARIO',
    ['BUFFET'],
    'SUPERVISAO',
    supervisor,
  );
  await event(detected, 'ATRIBUICAO_CONFIRMADA', 220, null, supervisor, {
    source: 'OBSERVACAO',
  });
  const observedDistribution = await demand(
    'observed',
    'Projeto Verde (fictício)',
    'BATIZADO',
    ['FOTOGRAFIA'],
    'VENDEDOR',
    seller,
  );
  await event(observedDistribution, 'DISTRIBUIDO', 120, supervisor, seller, {
    source: 'OBSERVACAO',
  });
  const unapproved = await demand(
    'hidden',
    'Registro fora do escopo (fictício)',
    'BATIZADO',
    [],
    'SUPERVISAO',
    supervisor,
    { otherSource: true },
  );
  const unmapped = await demand(
    'unmapped',
    'Projeto Lago (fictício)',
    null,
    [],
    'DESCONHECIDO',
    null,
  );
  await event(unmapped, 'DISTRIBUIDO', 300, supervisor, admin);
  return {
    connection: connection.id,
    pending,
    captured,
    closed,
    distributed,
    returned,
    unknown,
    other,
    own,
    stale,
    detected,
    observedDistribution,
    unapproved,
    unmapped,
    event,
  };
}
