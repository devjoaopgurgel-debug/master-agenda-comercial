import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agendaInitialView, agendaDateInRange, agendaRowsInRange } from '../lib/agenda-period';

const today = '2026-12-09';

test('agenda anchors a single day in a previous month', () => {
  assert.deepEqual(agendaInitialView({from:'2026-11-18',to:'2026-11-18'},today),
    {date:'2026-11-18',view:'day',layout:'calendar'});
});

test('agenda selects the month for an entire month, not the current week', () => {
  for (const [from,to] of [['2026-12-01','2026-12-31'],['2026-11-01','2026-11-30']]) {
    assert.deepEqual(agendaInitialView({from,to},today),{date:from,view:'month',layout:'calendar'});
  }
});

test('agenda selects the relevant week for a short range', () => {
  assert.deepEqual(agendaInitialView({from:'2026-11-23',to:'2026-11-27'},today),
    {date:'2026-11-23',view:'week',layout:'calendar'});
});

test('agenda uses the complete list for cross-month and open-ended filters', () => {
  for (const range of [{from:'2026-11-20',to:'2026-12-10'},{from:'2026-11-20',to:''},{from:'',to:'2026-11-20'}]) {
    assert.equal(agendaInitialView(range,today).layout,'list');
  }
});

test('clearing agenda dates restores the current week', () => {
  assert.deepEqual(agendaInitialView({from:'',to:''},today),{date:today,view:'week',layout:'calendar'});
});

test('agenda range includes all selected days in Brasilia and excludes adjacent days', () => {
  const rows = [
    {id:4,starts_at:'2026-12-01T03:00:00Z'},
    {id:1,starts_at:'2026-11-01T02:59:59Z'},
    {id:3,starts_at:'2026-12-01T02:59:59Z'},
    {id:2,starts_at:'2026-11-01T03:00:00Z'},
  ];
  const range = {from:'2026-11-01',to:'2026-11-30'};
  assert.deepEqual(agendaRowsInRange(rows,range).map(r=>r.id),[2,3]);
  assert.equal(agendaDateInRange('2026-12-01',range),false);
  assert.equal(agendaDateInRange('2026-11-30',range),true);
});
