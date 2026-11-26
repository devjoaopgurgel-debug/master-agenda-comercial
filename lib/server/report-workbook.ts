import ExcelJS from 'exceljs';
import type {
  ReportCell,
  ReportFormat,
  ReportResult,
  ReportTable,
} from '../report-catalog';

const numericFormat: Record<ReportFormat, string> = {
  money: '"R$" #,##0.00;[Red]-"R$" #,##0.00',
  percent: '0.0%',
  datetime: 'dd/mm/yyyy hh:mm',
  date: 'dd/mm/yyyy',
};
const localParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function excelDate(value: string, dateOnly: boolean) {
  if (dateOnly) return Date.parse(value + 'T00:00:00Z') / 86400000 + 25569;
  const parts = Object.fromEntries(
    localParts
      .formatToParts(new Date(value))
      .map((part) => [part.type, Number(part.value)]),
  );
  return (
    Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    ) /
      86400000 +
    25569
  );
}

function setCell(cell: ExcelJS.Cell, value: ReportCell, format?: ReportFormat) {
  if (format) cell.numFmt = numericFormat[format];
  if (value === null) {
    cell.value = null;
  } else if (typeof value === 'number') {
    cell.value = format === 'percent' ? value / 100 : value;
  } else if (format === 'datetime' || format === 'date') {
    cell.value = excelDate(value, format === 'date');
  } else {
    // Only primitive strings are written. Leading =, +, - and @ stay literal text.
    cell.value = value
      .replace(/\p{Cc}/gu, (character) =>
        '\r\n\t'.includes(character) ? character : '',
      )
      .slice(0, 32767);
  }
}

function addTable(
  workbook: ExcelJS.Workbook,
  report: ReportResult,
  table: ReportTable,
  summary = false,
) {
  const sheet = workbook.addWorksheet(table.title, {
    views: [{ state: 'frozen', ySplit: 7, showGridLines: false }],
  });
  sheet.columns = table.columns.map((column) => ({ width: column.width }));
  const brand = sheet.getCell('A1');
  brand.value = 'MASTER PRODUÇÕES E EVENTOS';
  brand.font = { size: 16, bold: true, color: { argb: 'FF202523' } };
  sheet.getCell('A2').value = report.title;
  sheet.getCell('A2').font = { size: 13, bold: true };
  sheet.getCell('A3').value =
    `Período: ${report.from.split('-').reverse().join('/')} a ${report.to.split('-').reverse().join('/')}`;
  sheet.getCell('A4').value = 'Emissão · horário de Brasília';
  setCell(sheet.getCell('B4'), report.issuedAt, 'datetime');
  sheet.getCell('A5').value = `${report.scope} · ${report.filters}`;
  if (summary) {
    sheet.mergeCells(6, 1, 6, table.columns.length);
    sheet.getCell('A6').value = report.description;
    sheet.getCell('A6').alignment = { vertical: 'middle', wrapText: true };
    sheet.getRow(6).height = 33;
  }
  const header = sheet.getRow(7);
  header.values = table.columns.map((column) => column.label);
  header.height = 24;
  header.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF262E2A' },
    };
    cell.alignment = { vertical: 'middle' };
  });
  table.rows.forEach((row, index) => {
    row.forEach((value, column) => {
      const cell = sheet.getCell(index + 8, column + 1);
      setCell(
        cell,
        value,
        summary && column === 1
          ? report.metrics[index].format
          : table.columns[column].format,
      );
      if (index % 2 === 1)
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFF1F4F2' },
        };
    });
  });
  sheet.autoFilter = {
    from: { row: 7, column: 1 },
    to: { row: 7 + table.rows.length, column: table.columns.length },
  };
}

export async function makeReportWorkbook(report: ReportResult) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Master Produções e Eventos';
  workbook.created = new Date(report.issuedAt);
  workbook.subject = report.title;
  for (const table of report.tables) addTable(workbook, report, table);
  addTable(
    workbook,
    report,
    {
      title: 'Resumo',
      columns: [
        { label: 'Indicador', width: 38 },
        { label: 'Resultado', width: 30 },
      ],
      rows: report.metrics.map((metric) => [metric.label, metric.value]),
    },
    true,
  );
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}
