import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decimal, localClock, timeChoices, occurrenceId, plannedSlots, planSlots, planForDate, planHeadChoices, readEffectWindow, effectTimes, validDay, dayShift, makeSnapshot, revisionKey, decodeRevision,
  calendarDays, comparisonRanges, shiftPeriod, dailyActivity, summarizePeriods, deletionValue, comparableRanges, exportEntries, exportTemplates,
} from '../plugin/model.mjs';

const id = (n) => n.toString(16).padStart(32, '0');
const utc = (date, time) => timeChoices(date, time, 'UTC')[0];
const rootValue = {
  templateId: id(50), name: 'Fiktiv A', unit: 'Testeinheiten', amount: '0.25',
  when: utc('2025-01-02', '01:00'),
};

function rev(n, parents = [], value = rootValue) {
  return {
    schema: 1, type: 'intake', entityId: id(42), revisionId: id(n), parents: parents.map(id),
    revisedAt: '2025-01-02T10:00:00.000Z', value,
  };
}

test('Decimal input stays exact for both separators and long values', () => {
  assert.equal(decimal('0,250'), '0.25');
  assert.equal(decimal(' 001.500 '), '1.5');
  assert.equal(decimal(',00000000000000000001'), '0.00000000000000000001');
  assert.equal(decimal('90071992547409930001,23456789012345678'), '90071992547409930001.23456789012345678');
  for (const invalid of ['', '0', '0,000', '-1', '+1', '1e3', '1.250,7', '1 000', '1,', '1..3', '1'.repeat(66)]) {
    assert.throws(() => decimal(invalid), invalid);
  }
});

test('Civil dates and DST gap and overlap round-trip strictly', () => {
  assert.equal(validDay('2024-02-29'), true);
  assert.equal(validDay('2025-02-29'), false);
  assert.equal(validDay('2025-04-31'), false);
  assert.equal(validDay('1969-12-31'), false);
  assert.equal(dayShift('2025-03-30', 1), '2025-03-31');
  assert.deepEqual(timeChoices('2025-03-30', '02:30', 'Europe/Berlin'), []);
  assert.deepEqual(timeChoices('2011-12-30', '12:00', 'Pacific/Apia'), []);
  const overlap = timeChoices('2025-10-26', '02:30', 'Europe/Berlin');
  assert.deepEqual(overlap.map(({ instant, offsetSeconds }) => [instant, offsetSeconds]), [
    ['2025-10-26T00:30:00.000Z', 7200], ['2025-10-26T01:30:00.000Z', 3600],
  ]);
  const [nepal] = timeChoices('2025-04-01', '00:15', 'Asia/Kathmandu');
  assert.equal(nepal.instant, '2025-03-31T18:30:00.000Z');
  assert.equal(nepal.offsetSeconds, 20700);
  assert.equal(localClock(new Date(nepal.instant), nepal.zone).date, '2025-04-01');
});

test('No winner is chosen for concurrent revisions and resolution preserves every branch', () => {
  const initial = rev(1);
  const a = rev(2, [1], { ...rootValue, amount: '0.3' });
  const b = rev(3, [1], { ...rootValue, when: utc('2025-01-03', '02:00') });
  const resolved = rev(4, [2, 3], a.value);
  const late = rev(5, [1], { ...rootValue, amount: '0.4' });
  const graph = (nodes) => makeSnapshot(nodes).intake.get(initial.entityId);
  assert.deepEqual(graph([b, initial, a]).heads.map(({ revisionId }) => revisionId), [id(2), id(3)]);
  assert.deepEqual(graph([resolved, b, a, initial]).heads.map(({ revisionId }) => revisionId), [id(4)]);
  assert.equal(graph([resolved, b, a, initial]).revisions.length, 4);
  assert.deepEqual(graph([late, resolved, b, a, initial]).heads.map(({ revisionId }) => revisionId),
    [id(4), id(5)]);
});

test('Sync import handles child-before-parent, missing parents, and cycles without producing a phantom entry', () => {
  const genesis = rev(1);
  const correction = rev(2, [1]);
  assert.equal(makeSnapshot([correction]).incomplete, 1);
  assert.equal(makeSnapshot([correction, genesis]).intake.get(genesis.entityId).heads[0], correction);
  assert.equal(makeSnapshot([genesis, rev(2, [3]), rev(3, [2])]).incomplete, 1);
  assert.equal(makeSnapshot([genesis, rev(2, [1], { ...rootValue, unit: 'Andere' })]).incomplete, 1);
  assert.equal(makeSnapshot([genesis, rev(2)]).incomplete, 1);
});

test('Namespace, record key, original clock offset and identity are validated', () => {
  const base = rev(1);
  const key = revisionKey(base);
  assert.deepEqual(decodeRevision(key, JSON.stringify(base)), base);
  assert.equal(decodeRevision('test-entry:v1:' + id(1), JSON.stringify(base)), null);
  assert.equal(decodeRevision(revisionKey(rev(2)), JSON.stringify(base)), null);
  assert.equal(decodeRevision(key, JSON.stringify({ ...base, revisionId: [id(1)] })), null);
  assert.equal(decodeRevision(key, JSON.stringify({
    ...base, value: { ...rootValue, when: { ...rootValue.when, offsetSeconds: 3600 } },
  })), null);
});

test('weeks begin on Monday, and the comparison stays on the immediately preceding interval', () => {
  assert.deepEqual(comparisonRanges('2025-01-01', 'week'), {
    current: { start: '2024-12-30', end: '2025-01-05' },
    previous: { start: '2024-12-23', end: '2024-12-29' },
  });
  assert.deepEqual(comparisonRanges('2024-03-31', 'month'), {
    current: { start: '2024-03-01', end: '2024-03-31' },
    previous: { start: '2024-02-01', end: '2024-02-29' },
  });
  assert.equal(shiftPeriod('2025-03-31', 'month', -1), '2025-02-01');
  assert.equal(shiftPeriod('2025-01-01', 'month', -1), '2024-12-01');
  assert.equal(shiftPeriod('2025-01-01', 'week', 1), '2025-01-06');
  assert.equal(shiftPeriod('1970-01-05', 'week', -1), '1970-01-01');
  assert.equal(shiftPeriod('9999-12-31', 'month', 1), '9999-12-31');
  assert.equal(calendarDays('2024-02-29')[3], '2024-02-01');
  assert.equal(calendarDays('2024-02-29').filter(Boolean).length, 29);
  assert.equal(calendarDays('9999-12-31').filter(Boolean).at(-1), '9999-12-31');
});

function intake(n, date, amount, { templateId = id(50), name = 'Fiktiv A', unit = 'Einheit A',
  when = utc(date, '12:00') } = {}, parentIds = [], entityId = id(n + 100)) {
  return { ...rev(n, parentIds, { templateId, name, unit, amount, when }), entityId };
}

test('period totals and signed deltas are exact and separate template ID and unit', () => {
  const snapshot = makeSnapshot([
    intake(1, '2025-01-06', '90071992547409931.1'),
    intake(2, '2025-01-06', '0.2', { name: 'Früherer Name' }),
    intake(3, '2025-01-05', '90071992547409931.2'),
    intake(4, '2025-01-05', '1.25', { unit: 'Einheit B' }),
    intake(5, '2025-01-06', '2.005', { templateId: id(51) }),
    intake(6, '2025-01-05', '2.005', { templateId: id(51) }),
    intake(7, '2025-01-05', '999', { templateId: id(52) }),
    intake(8, '2025-01-06', '0.' + '0'.repeat(63) + '1', { templateId: id(53) }),
    { ...rev(10), type: 'template', entityId: id(50), value: {
      name: 'Neuer Name', unit: 'Einheit A', hidden: true,
    } },
  ]);
  const rows = summarizePeriods(snapshot, comparisonRanges('2025-01-07', 'week'));
  const row = (n, unit = 'Einheit A') => rows.find((r) => r.templateId === id(n) && r.unit === unit);
  assert.deepEqual([row(50).current, row(50).previous, row(50).delta, row(50).name],
    ['90071992547409931,3', '90071992547409931,2', '+0,1', 'Neuer Name']);
  assert.deepEqual([row(50, 'Einheit B').current, row(50, 'Einheit B').delta], ['0', '−1,25']);
  assert.equal(row(51).delta, '0');
  assert.equal(row(52).delta, '−999');
  assert.equal(row(53).delta, '+0,' + '0'.repeat(63) + '1');
});

test('stored local days determine totals around UTC midnight and both DST occurrences', () => {
  const [early, late] = timeChoices('2025-10-26', '02:30', 'Europe/Berlin');
  const [nepal] = timeChoices('2025-11-01', '00:15', 'Asia/Kathmandu');
  assert.match(nepal.instant, /^2025-10-31/);
  const snapshot = makeSnapshot([
    intake(1, early.date, '0.1', { when: early }),
    intake(2, late.date, '0.2', { when: late }),
    intake(3, nepal.date, '0.6', { when: nepal }),
  ]);
  const [row] = summarizePeriods(snapshot, comparisonRanges('2025-11-01', 'month'));
  assert.deepEqual([row.current, row.previous, row.delta], ['0,6', '0,3', '+0,3']);
  assert.deepEqual(dailyActivity(snapshot.intake.values()).get(early.date), { confirmed: 2, conflicts: 0 });
});

test('a conflict moving across a boundary suppresses both comparisons until it is resolved', () => {
  const root = intake(1, '2025-01-05', '9');
  const child = (n, day, amount, parents) => intake(n, day, amount, {}, parents, root.entityId);
  const a = child(2, '2025-01-05', '1', [1]);
  const b = child(3, '2025-01-06', '8', [1]);
  const sameDay = child(4, '2025-01-06', '5', [1]);
  const confirmed = intake(8, '2025-01-06', '0.25');
  const other = intake(9, '2025-01-06', '0.1', { templateId: id(99) });
  const unresolved = makeSnapshot([root, a, b, sameDay, confirmed, other]);
  const ranges = comparisonRanges('2025-01-06', 'week');
  const rows = summarizePeriods(unresolved, ranges);
  const conflicted = rows.find((r) => r.templateId === id(50));
  assert.deepEqual([conflicted.current, conflicted.previous, conflicted.currentConflicts,
    conflicted.previousConflicts, conflicted.delta], ['0,25', '0', 1, 1, null]);
  assert.equal(rows.find((r) => r.templateId === id(99)).delta, '+0,1');
  assert.deepEqual(dailyActivity(unresolved.intake.values()).get('2025-01-06'), {
    confirmed: 2, conflicts: 1,
  });
  const resolved = makeSnapshot([root, a, b, sameDay, confirmed, child(5, '2025-01-05', '1', [2, 3, 4])]);
  const [row] = summarizePeriods(resolved, ranges);
  assert.deepEqual([row.current, row.previous, row.delta], ['0,25', '1', '−0,75']);
});

test('deletion revisions remove a booked intake from activity and both period sides on replay', () => {
  const base = intake(30, '2025-01-05', '1.25');
  const deleted = { ...base, revisionId: id(31), parents: [base.revisionId], value: deletionValue(base.value) };
  const key = revisionKey(deleted);
  assert.deepEqual(decodeRevision(key, JSON.stringify(deleted)), deleted);
  assert.equal(decodeRevision(key, JSON.stringify({ ...deleted, parents: [] })), null);
  assert.equal(decodeRevision(key, JSON.stringify({ ...deleted, value: { ...deleted.value, amount: '1' } })), null);
  assert.equal(typeof deleted.value.amount, 'undefined');
  for (const replay of [[base, deleted], [deleted, base]]) {
    const snapshot = makeSnapshot(replay);
    assert.equal(snapshot.intake.get(base.entityId).revisions.length, 2);
    assert.equal(dailyActivity(snapshot.intake.values()).size, 0);
    assert.deepEqual(summarizePeriods(snapshot, comparisonRanges('2025-01-06', 'week')), []);
  }
});

test('concurrent offline correction and deletion remain open until a merge names both parents', () => {
  const base = intake(32, '2025-01-05', '9');
  const deleted = { ...base, revisionId: id(33), parents: [base.revisionId], value: deletionValue(base.value) };
  const edited = intake(34, '2025-01-06', '2', {}, [32], base.entityId);
  const ranges = comparisonRanges('2025-01-06', 'week');
  const merged = makeSnapshot([edited, deleted, base]);
  const [row] = summarizePeriods(merged, ranges);
  assert.deepEqual([row.delta, row.currentConflicts, row.previousConflicts], [null, 1, 1]);
  assert.deepEqual(dailyActivity(merged.intake.values()).get('2025-01-05'), { confirmed: 0, conflicts: 1 });
  for (const selected of [deleted, edited]) {
    const resolved = { ...selected, revisionId: id(35), parents: [deleted.revisionId, edited.revisionId] };
    const result = makeSnapshot([resolved, edited, base, deleted]);
    assert.equal(result.intake.get(base.entityId).revisions.length, 4);
    assert.deepEqual(summarizePeriods(result, ranges).map(({ delta }) => delta), selected === deleted ? [] : ['+2']);
  }
});

test('running weeks compare Sunday to Sunday and reset to one day on local Monday', () => {
  assert.deepEqual(comparableRanges('2025-01-05', 'week', '2025-01-05'), {
    current: { start: '2024-12-30', end: '2025-01-05' },
    previous: { start: '2024-12-23', end: '2024-12-29' }, capped: false,
  });
  const instant = new Date('2025-01-05T23:30:00Z');
  const berlin = localClock(instant, 'Europe/Berlin').date;
  const losAngeles = localClock(instant, 'America/Los_Angeles').date;
  assert.equal(losAngeles, '2025-01-05');
  assert.deepEqual(comparableRanges(berlin, 'week', berlin), {
    current: { start: '2025-01-06', end: '2025-01-06' },
    previous: { start: '2024-12-30', end: '2024-12-30' }, capped: false,
  });
  assert.equal(comparableRanges('2025-01-05', 'week', berlin).current.end, '2025-01-05');
});

test('running month caps both sides at February length and keeps completed months whole', () => {
  for (const [year, feb] of [[2024, 29], [2025, 28]]) {
    assert.deepEqual(comparableRanges(year + '-03-19', 'month', year + '-03-30'), {
      current: { start: year + '-03-01', end: year + '-03-' + feb },
      previous: { start: year + '-02-01', end: year + '-02-' + feb }, capped: true,
    });
    assert.equal(comparableRanges(year + '-03-19', 'month', year + '-04-01').current.end, year + '-03-31');
  }
  assert.equal(comparableRanges('2025-01-12', 'month', '2025-01-03').previous.end, '2024-12-03');
  assert.equal(comparableRanges('2025-02-27', 'month', '2025-02-28').previous.end, '2025-01-28');
});

test('export uses inclusive dates, explicit IDs, archived history, and excludes deletions', () => {
  const a = intake(40, '2025-01-05', '1');
  const b = intake(41, '2025-01-08', '2', { templateId: id(51) });
  const c = intake(42, '2025-01-06', '3', { templateId: id(52) });
  const d = intake(43, '2025-01-07', '4');
  const deleted = { ...d, revisionId: id(44), parents: [d.revisionId], value: deletionValue(d.value) };
  const outside = intake(45, '2025-01-09', '5');
  const archive = { ...rev(46), type: 'template', entityId: id(51), value: {
    name: 'Archiv', unit: 'Einheit A', hidden: true,
  } };
  const snapshot = makeSnapshot([outside, a, b, c, d, deleted, archive]);
  assert.equal(exportTemplates(snapshot).find((option) => option.id === id(51)).archived, true);
  const run = (...ids) => exportEntries(snapshot, new Set(ids.map(id)), '2025-01-05', '2025-01-08');
  assert.deepEqual(run(50), { rows: [a.value], conflicts: 0 });
  assert.deepEqual(run(50, 51), { rows: [a.value, b.value], conflicts: 0 });
  const changed = { ...d, revisionId: id(47), parents: [d.revisionId] };
  const conflicted = makeSnapshot([a, b, c, d, deleted, changed]);
  assert.equal(exportEntries(conflicted, new Set([id(50)]), '2025-01-05', '2025-01-08').conflicts, 1);
  assert.equal(exportEntries(conflicted, new Set([id(51)]), '2025-01-05', '2025-01-08').conflicts, 0);
  assert.throws(() => exportEntries({ ...snapshot, unreadable: 1 }, new Set([id(50)]), '2025-01-05','2025-01-08'));
});


test('Effect estimates use elapsed minutes over midnight and both DST transitions', () => {
  const window = readEffectWindow(' 20 ', '40');
  assert.deepEqual(window, { delay: 20, duration: 40 });
  assert.equal(readEffectWindow('', ''), undefined);
  for (const [delay, duration] of [['', '10'], ['-1', '5'], ['0', '0'], ['5', '1.5'], ['1e1', '5'], ['0', '525601']]) {
    assert.throws(() => readEffectWindow(delay, duration));
  }
  const berlin = (date, time) => timeChoices(date, time, 'Europe/Berlin')[0];
  const summary = (when, effect) => effectTimes(when, effect).map(({ date, time, offsetSeconds }) => [date, time, offsetSeconds]);
  assert.deepEqual(summary(berlin('2025-01-02', '23:50'), window), [
    ['2025-01-03', '00:10', 3600], ['2025-01-03', '00:50', 3600],
  ]);
  assert.deepEqual(summary(berlin('2025-03-30', '01:50'), { delay: 5, duration: 20 }), [
    ['2025-03-30', '01:55', 3600], ['2025-03-30', '03:15', 7200],
  ]);
  assert.deepEqual(summary(berlin('2025-10-26', '02:50'), { delay: 0, duration: 20 }), [
    ['2025-10-26', '02:50', 7200], ['2025-10-26', '02:10', 3600],
  ]);
});

test('Effect revisions preserve legacy records, validate the payload and keep it out of export rows', () => {
  const old = rev(61);
  const value = { ...old.value, effectWindow: { delay: 0, duration: 60 } };
  const newer = { ...rev(62, [61], value), schema: 4 };
  const template = { ...rev(63), schema: 4, type: 'template', entityId: old.value.templateId,
    value: { name: 'Fiktiv A', unit: old.value.unit, hidden: false, effectWindow: value.effectWindow } };
  for (const record of [old, newer, template]) {
    assert.deepEqual(decodeRevision(revisionKey(record), JSON.stringify(record)), record);
  }
  for (const record of [
    { ...newer, schema: 1 },
    { ...newer, value: { ...value, effectWindow: { delay: 0, duration: -1 } } },
    { ...newer, value: { ...deletionValue(value), effectWindow: value.effectWindow } },
  ]) {
    assert.equal(decodeRevision(revisionKey(record), JSON.stringify(record)), null);
  }
  const snapshot = makeSnapshot([newer, old, template]);
  const report = exportEntries(snapshot, new Set([old.value.templateId]), '2025-01-02', '2025-01-02');
  assert.deepEqual(report.rows, [old.value]);
});


test('Scheduled days and explicit skips without actual entries do not affect reports', () => {
  const templateId = id(50);
  const root = { ...rev(70), type: 'plan', schema: 5, entityId: templateId, value: {
    name: rootValue.name, unit: rootValue.unit, active: true, start: '2025-01-01', end: '2025-01-08',
    effective: '2025-01-01', days: [0, 2], times: ['07:00', '20:00'], amount: '2', zone: 'Europe/Berlin',
  } };
  const edit = { ...root, revisionId: id(71), parents: [root.revisionId],
    value: { ...root.value, effective: '2025-01-08', times: ['16:00'] } };
  const date = '2025-01-06';
  const skipped = { ...rev(72), schema: 5, entityId: occurrenceId(templateId, date, '07:00'), value: {
    ...deletionValue(rootValue), when: utc(date, '07:00'),
    schedule: { date, time: '07:00', planned: '2', zone: 'Europe/Berlin', status: 'skipped' },
  } };
  assert.deepEqual(decodeRevision(revisionKey(skipped), JSON.stringify(skipped)), skipped);
  const snapshot = makeSnapshot([root, edit, skipped]);
  assert.deepEqual(plannedSlots(snapshot, date).map(({time}) => time), ['07:00', '20:00']);
  assert.deepEqual(plannedSlots(snapshot, '2025-01-07'), []);
  assert.deepEqual(plannedSlots(snapshot, '2025-01-08').map(({time}) => time), ['16:00']);
  assert.deepEqual(plannedSlots(snapshot, '2025-01-13'), []);
  assert.equal(dailyActivity(snapshot.intake.values()).size, 0);
  assert.deepEqual(summarizePeriods(snapshot, comparisonRanges(date, 'week')), []);
  assert.deepEqual(exportEntries(snapshot, new Set([templateId]), date, date), { rows: [], conflicts: 0 });
});


test('Legacy shared amounts migrate on read, and a deletion fences stale plan heads', () => {
  const base = { ...rev(81), type: 'plan', schema: 5, entityId: id(50), value: {
    name: rootValue.name, unit: rootValue.unit, active: true, start: '2025-01-01', end: '',
    effective: '2025-01-01', days: [0, 1, 2, 3, 4, 5, 6],
    times: ['05:30', '11:00'], amount: '2', zone: 'Europe/Berlin',
  } };
  assert.deepEqual(decodeRevision(revisionKey(base), JSON.stringify(base)), base);
  assert.deepEqual(planSlots(base.value), [{time: '05:30', amount: '2'}, {time:'11:00', amount:'2'}]);

  const { times, amount, ...fields } = base.value;
  const future = { ...base, schema: 6, revisionId: id(82), parents: [base.revisionId],
    value: { ...fields, effective: '2025-02-02', slots: [{time:'10:00', amount:'3'}] } };
  const removed = { ...future, revisionId: id(83), parents: [future.revisionId],
    value: { ...future.value, active: false, effective: '2025-01-10', removed: true } };
  const stale = { ...future, revisionId: id(84), parents: [future.revisionId],
    value: { ...future.value, effective: '2025-02-03' } };
  const snapshot = makeSnapshot([removed, base, stale, future]);
  assert.equal(snapshot.incomplete, 0);
  const graph = snapshot.plan.get(id(50));
  assert.equal(graph.heads.length, 2);
  assert.deepEqual(planHeadChoices(graph).map(({revisionId}) => revisionId), [removed.revisionId]);
  assert.equal(planForDate(graph, '2025-02-05').value.removed, true);
  assert.deepEqual(plannedSlots(snapshot, '2025-01-09').map(({planned}) => planned), ['2', '2']);
  assert.deepEqual(plannedSlots(snapshot, '2025-02-05'), []);
});
