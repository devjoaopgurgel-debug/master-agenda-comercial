import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import ExcelJS from 'exceljs';
import { database, closeDatabase } from '../lib/server/db';
import { buildReport } from '../lib/server/reports';
import { makeReportWorkbook } from '../lib/server/report-workbook';
import {
  previewPage,
  REPORT_PAGE_SIZE,
  REPORTS,
  type ReportId,
} from '../lib/report-catalog';
import type { Profile } from '../lib/domain';

Object.assign(process.env, { NODE_ENV: 'test', PGLITE_PATH: ':memory:' });
delete process.env.DATABASE_URL;
delete process.env.DATABASE_PROVIDER;
delete process.env.NETLIFY;

const now = new Date('2032-06-18T01:00:00Z');
let admin: Profile;
let seller: Profile;
let other: Profile;
const query = (type: ReportId, filters: Record<string, string> = {}) =>
  new URLSearchParams({
    type,
    from: '2032-06-07',
    to: '2032-06-13',
    ...filters,
  });

before(async () => {
  const db = await database();
  for (const name of (await readdir('db/migrations'))
    .filter((name) => name.endsWith('.sql'))
    .sort()) {
    await db.exec(await readFile('db/migrations/' + name, 'utf8'));
  }
  const people = [];
  for (const [name, role] of [
    ['Admin', 'ADMIN'],
    ['Vendedor A', 'VENDEDOR'],
    ['Vendedor B', 'VENDEDOR'],
  ]) {
    people.push(
      (
        await db.query<Profile>(
          "INSERT INTO profiles(name,email,password_hash,role,commercial_area) VALUES ($1,$2,'indisponível',$3,'CASAMENTO') RETURNING *",
          [name, name.replaceAll(' ', '').toLowerCase() + '@report.test', role],
        )
      ).rows[0],
    );
  }
  [admin, seller, other] = people;

  async function event(
    owner: Profile,
    client: string,
    options: {
      category?: string;
      status?: string;
      start?: string;
      stage?: string;
      value?: number;
      loss?: string;
      closure?: string;
    } = {},
  ) {
    const {
      category = 'Casamento',
      status = 'PENDENTE',
      start = '2032-06-08T12:00:00Z',
      stage = null,
      value = null,
      loss = '',
      closure = null,
    } = options;
    const reason = ['CANCELADA', 'NAO_REALIZADA'].includes(status)
      ? 'Motivo de teste'
      : '';
    await db.query(
      `INSERT INTO appointments(client,category,type,starts_at,ends_at,owner_id,status,reason,
         is_opportunity,opportunity_stage,opportunity_value,opportunity_loss_reason,
         opportunity_closed_at,created_at,updated_at)
       VALUES ($1,$2,'Reunião',$3::timestamptz,$3::timestamptz + interval '1 hour',$4,$5,$6,
         $7::text IS NOT NULL,$7,$8,$9,$10,$3::timestamptz,$3::timestamptz)`,
      [
        client,
        category,
        start,
        owner.id,
        status,
        reason,
        stage,
        value,
        loss,
        closure,
      ],
    );
  }
  await event(seller, '=2+2', {
    status: 'REALIZADA',
    stage: 'GANHO',
    value: 120.55,
    closure: '2032-06-14T02:59:59Z',
  });
  await event(seller, '+agenda', { status: 'CANCELADA' });
  await event(seller, '@perda', {
    status: 'NAO_REALIZADA',
    stage: 'PERDA',
    loss: '=Concorrente()',
    closure: '2032-06-10T15:00:00Z',
  });
  await event(seller, '-negociação', { stage: 'NEGOCIACAO', value: 180 });
  await event(seller, 'Fora da data no fuso de Brasília', {
    start: '2032-06-14T03:00:00Z',
    stage: 'GANHO',
    value: 1000,
    closure: '2032-06-14T03:00:00Z',
  });
  await event(other, 'Registro privado B', {
    stage: 'GANHO',
    value: 99,
    closure: '2032-06-10T17:00:00Z',
  });

  await db.query(
    `INSERT INTO sales_targets(seller_id,year,month,amount,created_by) VALUES($1,2032,6,450,$3),($2,2032,6,200,$3)`,
    [seller.id, other.id, admin.id],
  );
  await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.user_id',$1,true)", [admin.id]);
    await tx.query(
      `INSERT INTO sales_target_segments(seller_id,year,month,segment,revenue_target,created_by)
      VALUES($1,2032,6,'CORPORATIVO_SOCIAL',400,$2)`,
      [seller.id, admin.id],
    );
    await tx.query(
      `INSERT INTO sales_target_weeks(seller_id,week_start,segment,revenue_target,created_by)
      VALUES($1,'2032-06-07','CORPORATIVO_SOCIAL',300,$2)`,
      [seller.id, admin.id],
    );
  });
});
after(closeDatabase);

void test('todos os relatórios geram Excel legível, com identidade, filtros e cabeçalho congelado', async () => {
  for (const definition of REPORTS) {
    const filters: Record<string, string> =
      definition.id === 'individual' ? { owner: seller.id } : {};
    const report = await buildReport(admin, query(definition.id, filters), now);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load((await makeReportWorkbook(report)).buffer);
    assert.equal(
      book.worksheets.length,
      report.tables.length + 1,
      definition.id,
    );
    assert.equal(book.worksheets[0].name, report.tables[0].title);
    assert.equal(book.worksheets.at(-1)?.name, 'Resumo');
    const summary = book.getWorksheet('Resumo')!;
    assert.equal(summary.getCell('A1').value, 'MASTER PRODUÇÕES E EVENTOS');
    assert.equal(summary.getCell('A2').value, definition.label);
    assert.match(summary.getCell('A3').text, /07\/06\/2032 a 13\/06\/2032/);
    const issuedAt = summary.getCell('B4').value;
    assert.ok(issuedAt instanceof Date);
    assert.equal(issuedAt.toISOString(), '2032-06-17T22:00:00.000Z');
    for (const sheet of book.worksheets) {
      assert.equal(sheet.views[0].state, 'frozen');
      assert.equal(
        sheet.views[0].state === 'frozen' && sheet.views[0].ySplit,
        7,
      );
      assert.ok(sheet.autoFilter);
      assert.equal(sheet.getCell('A7').font.bold, true);
      assert.ok((sheet.getColumn(1).width ?? 0) >= 15);
      sheet.eachRow((row) =>
        row.eachCell((cell) =>
          assert.notEqual(cell.type, ExcelJS.ValueType.Formula),
        ),
      );
    }
  }
});

void test('relatórios usam o escopo autorizado e conciliam situações, perdas, valores e conversão', async () => {
  await assert.rejects(
    buildReport(seller, query('agenda', { owner: other.id })),
    { status: 403 },
  );
  await assert.rejects(buildReport(seller, query('equipe')), { status: 403 });
  await assert.rejects(buildReport(admin, query('individual')), {
    status: 400,
  });
  await assert.rejects(
    buildReport(seller, query('funil', { status: 'PENDENTE' })),
    { status: 400 },
  );
  const agenda = await buildReport(seller, query('agenda'), now);
  assert.equal(agenda.metrics[0].value, 4);
  assert.deepEqual(
    agenda.tables[0].rows
      .map((row) => row[6])
      .sort((a, b) => (a as string).localeCompare(b as string, 'pt-BR')),
    ['Cancelada', 'Não realizada', 'Pendente', 'Realizada'],
  );
  for (const definition of REPORTS.filter((report) => report.id !== 'equipe')) {
    const personal = await buildReport(seller, query(definition.id), now);
    assert.doesNotMatch(
      JSON.stringify(personal),
      /Registro privado B|Vendedor B/,
    );
  }
  assert.match(
    JSON.stringify(await buildReport(admin, query('equipe'), now)),
    /Vendedor B/,
  );
  const stale = await buildReport(seller, query('sem-acompanhamento'), now);
  assert.deepEqual(
    stale.tables[0].rows.map((row) => row[0]),
    ['-negociação'],
  );
  const losses = await buildReport(
    seller,
    query('ganhos-perdas', { stage: 'PERDA' }),
    now,
  );
  assert.deepEqual(
    losses.metrics.map((item) => item.value),
    [0, 1, 0, 0],
  );
  const conversion = await buildReport(seller, query('conversao'), now);
  assert.deepEqual(
    conversion.metrics.map((item) => item.value),
    [1, 1, 120.55, 50],
  );
  const book = new ExcelJS.Workbook();
  await book.xlsx.load((await makeReportWorkbook(conversion)).buffer);
  const summary = book.getWorksheet('Resumo')!;
  assert.equal(summary.getCell('B10').type, ExcelJS.ValueType.Number);
  assert.match(summary.getCell('B10').numFmt, /R\$/);
  assert.equal(summary.getCell('B11').value, 0.5);
  const detail = book.getWorksheet('Oportunidades')!;
  assert.equal(detail.getCell('I8').value, '=Concorrente()');
  assert.equal(detail.getCell('A9').value, '=2+2');
  assert.equal(detail.getCell('A9').type, ExcelJS.ValueType.String);
  const closedAt = detail.getCell('H9').value;
  assert.ok(closedAt instanceof Date);
  assert.equal(closedAt.toISOString(), '2032-06-13T23:59:59.000Z');
});

void test('metas preservam separação por período, agrupamento e fallback legado', async () => {
  const weekly = await buildReport(seller, query('metas-semanais'), now);
  assert.deepEqual(weekly.tables[0].rows[0].slice(1, 7), [
    'Corporativo / Social',
    '2032-06-07',
    '2032-06-13',
    300,
    120.55,
    (120.55 * 100) / 300,
  ]);
  assert.deepEqual(weekly.tables[0].rows[0].slice(7, 10), [null, null, null]);
  const month = await buildReport(seller, query('metas-mensais'), now);
  assert.equal(month.tables[0].rows.length, 1);
  assert.deepEqual(month.tables[0].rows[0].slice(1, 6), [
    'Corporativo / Social',
    '2032-06-01',
    '2032-06-30',
    400,
    1120.55,
  ]);
  const legacy = await buildReport(other, query('metas-mensais'), now);
  assert.deepEqual(legacy.tables[0].rows[0].slice(1, 6), [
    'Meta mensal legada',
    '2032-06-01',
    '2032-06-30',
    200,
    99,
  ]);
});

void test('prévia pagina cada aba sem ocultar o total e sem truncar a planilha', async () => {
  const report = await buildReport(seller, query('agenda'), now);
  const original = report.tables[0];
  const rows = Array.from({ length: REPORT_PAGE_SIZE + 3 }, (_, i) => [
    String(i),
    ...original.rows[0].slice(1),
  ]);
  const full = { ...report, tables: [{ ...original, rows }] };
  const first = previewPage(full, 0, 1).tables[0],
    last = previewPage(full, 0, 2).tables[0];
  assert.equal(first.count, rows.length);
  assert.equal(first.rows.length, REPORT_PAGE_SIZE);
  assert.equal(last.page, 2);
  assert.deepEqual([...first.rows, ...last.rows], rows);
  assert.deepEqual(previewPage(full, 0, 90).tables[0], last);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load((await makeReportWorkbook(full)).buffer);
  assert.equal(book.worksheets[0].rowCount, 7 + rows.length);
  assert.ok(
    original.columns.some(
      (column) => column.label === 'Oportunidade vinculada',
    ),
  );
  assert.ok(original.columns.some((column) => column.label === 'Observações'));
});

void test('vendas e contratos começam pelos registros ganhos e respeitam filtros e limites', async () => {
  for (const kind of ['vendas', 'contratos', 'vendas-categoria'] as const) {
    const report = await buildReport(seller, query(kind), now);
    assert.deepEqual(
      report.tables[0].rows.map((row) => [row[0], row[4]]),
      [['=2+2', 120.55]],
    );
    assert.ok(!report.metrics.some(metric=>metric.label==='Conversão'));
    assert.ok(report.tables.some((table) => table.title === 'Por responsável'));
    assert.equal(
      (await buildReport(seller, query(kind, { area: 'Batizado' }), now))
        .tables[0].rows.length,
      0,
    );
    await assert.rejects(
      buildReport(seller, query(kind, { from: '2025-01-01' }), now),
      { status: 400 },
    );
  }
});

void test('filtros do módulo chegam à prévia e ao Excel com o mesmo recorte', async () => {
  const filters = query('agenda', {
    activity: 'Reunião',
    q: 'perda',
    status: 'NAO_REALIZADA',
  });
  filters.append('areas', 'Casamento');
  filters.append('areas', 'Corporativo');
  const report = await buildReport(seller, filters, now);
  assert.equal(report.tables[0].rows.length, 1);
  assert.equal(report.tables[0].rows[0][0], '@perda');
  assert.match(report.filters, /Casamento.*Corporativo.*Reunião/);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load((await makeReportWorkbook(report)).buffer);
  assert.equal(
    book.worksheets[0].getCell('A8').value,
    previewPage(report, 0, 1).tables[0].rows[0][0],
  );
});
