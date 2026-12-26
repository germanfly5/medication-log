const byId = (id) => document.getElementById(id);
const quickForm = byId('add-intake');
const quickTemplate = byId('quick-template');
const templateForm = byId('add-template');
const editor = byId('editor');
const editForm = byId('edit-form');
const deleteDialog = byId('delete-dialog');
const deleteForm = byId('delete-form');
const captureTime = byId('capture-time');
const datePicker = byId('day');
const requiredMethods = ['persistDataSynced', 'loadSyncedData', 'listSyncedDataKeys'];

let snapshot = null;
let busy = false;
let pending = null;
let editing = null;
let deleting = null;
let recentIntake = null;
let manualQuickTime = false;
let selectedDay = localClock().date;
let calendarAnchor = selectedDay;
let periodAnchor = selectedDay;
let periodMode = 'week';
const hostTheme = byId('injected-theme-vars');
if (hostTheme) {
  const applyColorScheme = () => {
    const root = document.documentElement;
    const mode = getComputedStyle(root).getPropertyValue('--is-dark-theme').trim();
    if (mode === '1' || mode === '0') root.style.colorScheme = mode === '1' ? 'dark' : 'light';
  };
  applyColorScheme();
  new MutationObserver(applyColorScheme).observe(hostTheme, { subtree: true, childList: true, characterData: true });
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, action) {
  const node = element('button', text);
  node.type = 'button';
  node.disabled = !writable();
  node.addEventListener('click', action);
  return node;
}

function makeClock(container, form) {
  container.replaceChildren(byId('clock-fields').content.cloneNode(true));
  const { date, time, offset } = form.elements;
  const zoneLabel = container.querySelector('.zone');
  const offsetField = container.querySelector('.offset-field');
  let zone;

  function renderOffset(preferred = '') {
    let choices;
    try {
      choices = timeChoices(date.value, time.value, zone);
    } catch {
      choices = [];
    }
    offsetField.hidden = choices.length < 2;
    offset.replaceChildren(new Option(t('selectUtcOffset'), ''),
      ...choices.map(({ offsetSeconds }) => new Option(offsetLabel(offsetSeconds), String(offsetSeconds))));
    if (choices.some(({ offsetSeconds }) => String(offsetSeconds) === String(preferred))) {
      offset.value = String(preferred);
    }
    zoneLabel.textContent = t('timeZone') + zone +
      (choices.length === 1 ? ' · ' + offsetLabel(choices[0].offsetSeconds) : '');
    return choices;
  }

  for (const input of [date, time]) {
    input.addEventListener('input', () => renderOffset());
  }
  return {
    localize() { if (zone) renderOffset(offset.value); },
    set(clock, keepOffset = true) {
      date.value = clock.date;
      time.value = clock.time;
      zone = clock.zone;
      renderOffset(keepOffset ? clock.offsetSeconds : '');
    },
    read() {
      if (!validDay(date.value) || !TIME.test(time.value)) {
        throw new Error(t('invalidDateTime'));
      }
      const selected = offset.value;
      const choices = renderOffset(selected);
      if (!choices.length) {
        throw new Error(t('skippedTime'));
      }
      const when = choices.length === 1 ? choices[0] :
        choices.find(({ offsetSeconds }) => String(offsetSeconds) === selected);
      if (!when) throw new Error(t('repeatedTime'));
      if (Date.parse(when.instant) > Date.now()) throw new Error(t('futureTime'));
      return when;
    },
  };
}

const quickClock = makeClock(byId('quick-clock'), quickForm);
const editClock = makeClock(byId('edit-clock'), editForm);

const backdateDialog = byId('backdate-dialog');
const backdateForm = byId('backdate-form');
const backdateClock = makeClock(byId('backdate-clock'), backdateForm);
const backdateStock = byId('backdate-stock');
backdateStock.append(...[...byId('quick-stock').children].map((child) => child.cloneNode(true)));
backdateForm.elements.date.readOnly = true;

const favoritesKey = 'einnahmeprotokoll:favorites';
let favorites = [];
try {
  const stored = JSON.parse(localStorage.getItem(favoritesKey));
  if (Array.isArray(stored)) favorites = [...new Set(stored.filter(validId))];
} catch {
  // Capture remains available in profiles without local storage.
}

function favoritesFirst(choices) {
  const ranks = new Map(favorites.map((id, index) => [id, index]));
  return choices.sort((a, b) => (ranks.get(a.id) ?? favorites.length) - (ranks.get(b.id) ?? favorites.length));
}

function changeFavorites(id, shift = 0) {
  const from = favorites.indexOf(id);
  if (shift) {
    const active = new Set(activeTemplates().map(({ id }) => id));
    const visible = favorites.filter((key) => active.has(key));
    const neighbor = visible[visible.indexOf(id) + shift];
    const to = favorites.indexOf(neighbor);
    if (to < 0) return;
    [favorites[from], favorites[to]] = [favorites[to], favorites[from]];
  } else if (from >= 0) favorites.splice(from, 1);
  else favorites.push(id);
  try { localStorage.setItem(favoritesKey, JSON.stringify(favorites)); }
  catch { /* Keep the current session order when local storage is unavailable. */ }
  renderChoices();
  renderTemplates();
}

function templateLabel({ heads: [{ value }] }) {
  return value.name + ' · ' + value.unit;
}

function setTemplateOptions(select, choices) {
  const selected = select.value;
  select.replaceChildren(new Option(t('chooseTemplate'), ''),
    ...choices.map((graph) => new Option(templateLabel(graph), graph.id)));
  select.value = choices.some(({ id }) => id === selected) ? selected :
    (choices.length === 1 ? choices[0].id : '');
}

function openView(view) {
  for (const tab of document.querySelectorAll('[data-view]')) {
    const active = tab.dataset.view === view;
    tab.setAttribute('aria-pressed', String(active));
    byId(tab.dataset.view).hidden = !active;
  }
  if (view === 'comparison') renderPeriods();
  window.scrollTo(0, 0);
}

function useQuickNow() {
  manualQuickTime = false;
  quickClock.set(localClock());
  byId('capture-time-label').textContent = t('now');
  renderStockQuick(false);
}

function updateQuickTimeLabel() {
  const { date, time } = quickForm.elements;
  byId('capture-time-label').textContent = validDay(date.value) && TIME.test(time.value)
    ? shownDate(date.value) + ' · ' + time.value : t('manual');
}

function showDay(date) {
  if (!validDay(date)) {
    datePicker.value = selectedDay;
    return;
  }
  selectedDay = date;
  calendarAnchor = date;
  periodAnchor = date;
  datePicker.value = date;
  byId('prev-day').disabled = date === MIN_DAY;
  byId('next-day').disabled = date === MAX_DAY;
  renderDay();
  renderCalendar();
  renderPeriods();
}

const readySnapshot = () => snapshot && !snapshot.unreadable && !snapshot.incomplete;
const writable = () => Boolean(readySnapshot() && !busy && !pending);

function activeTemplates() {
  return [...(snapshot?.template.values() ?? [])]
    .filter(({ heads }) => heads.length === 1 && !heads[0].value.hidden)
    .sort((a, b) => a.heads[0].value.name.localeCompare(b.heads[0].value.name, locale()) ||
      a.heads[0].value.unit.localeCompare(b.heads[0].value.unit, locale()) || a.id.localeCompare(b.id));
}

function renderChoices() {
  const choices = favoritesFirst(activeTemplates());
  setTemplateOptions(quickTemplate, choices);
  const pinned = choices.filter(({ id }) => favorites.includes(id));
  byId('quick-favorites').hidden = !pinned.length;
  const buttons = pinned.map((graph) => {
    const pick = button(templateLabel(graph), () => {
      quickTemplate.value = graph.id;
      quickTemplate.dispatchEvent(new Event('change'));
    });
    pick.setAttribute('aria-pressed', String(graph.id === quickTemplate.value));
    return pick;
  });
  byId('favorite-choices').replaceChildren(...buttons);
  renderUnit();
  byId('quick-hint').hidden = !snapshot || choices.length > 0;
}

function activeBackdate() {
  const templateId = backdateForm.elements.template.value;
  const unit = snapshot?.template.get(templateId)?.heads[0]?.value.unit;
  let when;
  try { when = backdateClock.read(); } catch { /* The save action validates the clock. */ }
  return { templateId, unit, when, amount: backdateForm.elements.amount.value };
}

function renderBackdate() {
  const value = activeBackdate();
  if (backdateStock.dataset.template !== value.templateId) {
    backdateStock.dataset.template = value.templateId;
    configureAllocation(backdateStock, value);
  }
  byId('backdate-unit').textContent = value.unit ? '(' + value.unit + ')' : '';
  allocationPreview(backdateStock, value);
}

let intakeSlot = null;

function openBackdate() {
  if (selectedDay < localClock().date) openIntakeReview(selectedDay);
}

function openIntakeReview(day, slot = null) {
  if (!writable()) return;
  intakeSlot = slot;
  backdateForm.reset();
  const choices = favoritesFirst(activeTemplates());
  setTemplateOptions(backdateForm.elements.template, slot ? choices.filter(({ id }) => id === slot.templateId) : choices);
  backdateClock.set(slot ?? { date: day, time: '', zone: localClock().zone }, false);
  backdateForm.elements.date.readOnly = !slot;
  if (slot) backdateForm.elements.amount.value = shownDecimal(slot.planned);
  byId('backdate-heading').textContent = slot ? t('captureHeading') : t('backdate');
  byId('scheduled-review').hidden = !slot;
  byId('scheduled-review').textContent = slot ? slotLabel(slot) : '';
  backdateStock.dataset.template = '';
  configureAllocation(backdateStock, {});
  byId('backdate-error').textContent = '';
  renderBackdate();
  backdateDialog.showModal();
}

function renderUnit() {
  const unit = snapshot?.template.get(quickTemplate.value)?.heads[0]?.value.unit;
  byId('quick-unit').textContent = unit ? '(' + unit + ')' : '';
}

function updateControls() {
  byId('plugin-language').disabled = busy;
  byId('reload').disabled = busy;
  byId('retry').disabled = busy || !snapshot;
  byId('template-fields').disabled = !writable();
  byId('quick-fields').disabled = !writable() || !activeTemplates().length;
  byId('backdate-fields').disabled = !writable();
  byId('backdate-save').disabled = !writable();
  byId('backdate-cancel').disabled = busy;
  byId('backdate-open').disabled = !writable() || !activeTemplates().length;
  byId('edit-fields').disabled = !writable();
  byId('confirm-edit').disabled = !writable();
  byId('confirm-delete').disabled = !writable() || !deleteForm.elements.upgraded.checked;
}

function amountLabel({ amount, unit }) {
  return shownDecimal(amount) + ' ' + unit;
}

function entryTime({ date, time, zone, offsetSeconds }, includeDay = true) {
  return (includeDay ? shownDate(date) + ' · ' : '') + time + ' · ' + zone + ' (' + offsetLabel(offsetSeconds) + ')';
}

function valueLabel({ type, value }) {
  if (type === 'plan') return planLabel(value);
  if (value.schedule?.status) return value.name + ' · ' + shownDate(value.schedule.date) + ' · ' + value.schedule.time + ' · ' + (value.schedule.status === 'skipped' ? t('skipped') : t('notRecorded'));
  if (type === 'template') {
    return value.name + ' · ' + value.unit + (value.hidden ? t('archivedSuffix') : '');
  }
  const stock = value.stock ? t('stockAssignment') + value.stock.qty + t('piecesSuffix') : '';
  return value.name + ' · ' + (value.deleted ? t('deleted') : amountLabel(value)) + ' · ' + entryTime(value.when) + stock;
}

function history(graph) {
  const detail = element('details');
  detail.append(element('summary', t('historyPrefix') + graph.revisions.length + ')'));
  const id = element('p', t('stableId'));
  id.append(element('code', graph.id));
  detail.append(id);
  const list = element('ol', undefined, 'history');
  const current = new Set(graph.heads.map(({ revisionId }) => revisionId));
  for (const rev of graph.revisions) {
    const state = current.has(rev.revisionId) ? (current.size > 1 ? t('conflictVersion') : t('currentPeriod')) : t('olderVersion');
    const item = element('li');
    item.append(element('strong', state + ' · ' + valueLabel(rev)),
      element('p', t('versionCreated') + shownRevisionTime(rev.revisedAt)), element('code', rev.revisionId));
    if (rev.parents.length) {
      const parents = element('p', rev.parents.length > 1 ? t('resolvedVersions') : t('baseVersion'));
      rev.parents.forEach((parent, i) => {
        if (i) parents.append(' · ');
        parents.append(element('code', parent));
      });
      item.append(parents);
    }
    list.append(item);
  }
  detail.append(list);
  return detail;
}

const historyViewKey = 'einnahmeprotokoll:history-view';
let compactHistory = false;
try { compactHistory = localStorage.getItem(historyViewKey) === 'compact'; }
catch { /* Detailed remains the default when storage is unavailable. */ }

function setHistoryCompact(compact) {
  if (compact === compactHistory) return;
  compactHistory = compact;
  try { localStorage.setItem(historyViewKey, compact ? 'compact' : 'detailed'); }
  catch { /* Keep the choice for this session when storage is unavailable. */ }
  renderDay();
  renderDeleted();
  renderConflicts();
}

byId('history-detailed').addEventListener('click', () => setHistoryCompact(false));
byId('history-compact').addEventListener('click', () => setHistoryCompact(true));
byId('compact-resolve').addEventListener('click', () => {
  setHistoryCompact(false);
  byId('conflicts-heading').focus();
});

function renderCompactEntries(entries) {
  byId('compact-legend').hidden = !entries.length;
  byId('compact-entries').replaceChildren(...entries.map(({ heads: [{ value }] }) => {
    const row = element('li');
    const time = element('time', value.when.time);
    time.dateTime = value.when.instant;
    row.append(time, element('strong', value.name), element('span', amountLabel(value)),
      element('span', value.effectWindow ? effectRange(value) : '–', 'compact-window'));
    return row;
  }));
}

function renderDay() {
  renderScheduleHistory();
  const list = byId('day-entries');
  const status = byId('day-status');
  list.hidden = compactHistory;
  byId('compact-history').hidden = !compactHistory;
  byId('history-detailed').setAttribute('aria-pressed', String(!compactHistory));
  byId('history-compact').setAttribute('aria-pressed', String(compactHistory));
  byId('day-detail-heading').textContent = t('entriesAt') + shownDate(selectedDay);
  byId('backdate-open').hidden = selectedDay >= localClock().date;
  if (!snapshot) {
    list.replaceChildren();
    renderCompactEntries([]);
    status.textContent = t('dailyUnavailable');
    return;
  }
  const entries = [...snapshot.intake.values()].filter(({ heads }) =>
    heads.length === 1 && !heads[0].value.deleted && heads[0].value.when.date === selectedDay
  ).sort((a, b) => a.heads[0].value.when.instant.localeCompare(b.heads[0].value.when.instant) ||
    a.id.localeCompare(b.id));
  const conflicts = dailyActivity(snapshot.intake.values()).get(selectedDay)?.conflicts ?? 0;
  status.textContent = (entries.length === 1 ? t('entryPeriod') : entries.length + t('entriesPeriod')) +
    (conflicts ? t('dayHasConflicts') : '') +
    (readySnapshot() ? '' : t('incompleteSuffix'));
  if (compactHistory) {
    list.replaceChildren();
    renderCompactEntries(entries);
    return;
  }
  list.replaceChildren(...entries.map((graph) => {
    const { value, revisionId } = graph.heads[0];
    const card = element('li');
    const head = element('div', undefined, 'card-head');
    head.append(element('strong', value.name), element('span', amountLabel(value)));
    const time = element('time', entryTime(value.when, false));
    time.dateTime = value.when.instant;
    const timeLine = element('p');
    timeLine.append(time);
    const actions = element('div', undefined, 'actions');
    actions.append(button(t('edit'), () => openEditor(graph, revisionId)),
      button(t('delete'), () => confirmDeletion(graph.heads[0])));
    card.append(head, timeLine);
    if (value.effectWindow) card.append(effectSummary(value));
    if (value.note) card.append(intakeNote(value.note));
    actions.append(button(value.note ? t('editNote') : t('addNote'), () => openNote(graph.heads[0])));
    actions.append(button(t('editEffect'), () => openEffect(graph.heads[0])));
    card.append(actions, history(graph));
    return card;
  }));
}

function effectRange({ when, effectWindow }) {
  const [start, end] = effectTimes(when, effectWindow);
  const showDates = start.date !== when.date || end.date !== when.date;
  const showOffsets = start.offsetSeconds !== when.offsetSeconds || end.offsetSeconds !== when.offsetSeconds;
  const label = ({ date, time, offsetSeconds }) =>
    (showDates ? (validDay(date) ? shownDate(date) : date) + ' · ' : '') + time +
    (showOffsets ? ' (' + offsetLabel(offsetSeconds) + ')' : '');
  return label(start) + ' – ' + label(end);
}

function effectSummary(value) {
  const wrapper = element('p');
  wrapper.append(element('strong', t('effectWindow')), ' · ' + effectRange(value) + ' · ' + t('ownEstimate'));
  return wrapper;
}

const effectDialog = byId('effect-dialog');
const effectForm = byId('effect-form');
let editingEffect;

function openEffect(revision) {
  if (!writable()) return;
  editingEffect = revision;
  effectForm.elements.delay.value = revision.value.effectWindow?.delay ?? '';
  effectForm.elements.duration.value = revision.value.effectWindow?.duration ?? '';
  byId('effect-error').textContent = '';
  effectDialog.showModal();
}

effectForm.addEventListener('submit', (event) => {
  event.preventDefault();
  mutate('effect-error', async () => {
    const { type, entityId, revisionId } = editingEffect;
    const { delay, duration } = effectForm.elements;
    const window = readEffectWindow(delay.value, duration.value);
    const [base] = await currentHeads(type, entityId, [revisionId]);
    const existing = base.value.effectWindow;
    if (window?.delay !== existing?.delay || window?.duration !== existing?.duration) {
      const value = { ...base.value };
      if (window) value.effectWindow = window;
      else delete value.effectWindow;
      await saveRevision(newRevision(type, entityId, [revisionId], value));
    }
    effectDialog.close();
  });
});

function intakeNote(note) {
  const wrapper = element('div');
  wrapper.append(element('strong', t('note')), element('p', note, 'note-text'));
  return wrapper;
}

const noteDialog = byId('note-dialog');
const noteForm = byId('note-form');
let noting;

function openNote(revision) {
  if (!writable()) return;
  noting = revision;
  noteForm.elements.note.value = revision.value.note ?? '';
  byId('note-error').textContent = '';
  noteDialog.showModal();
}

for (const cancel of document.querySelectorAll('[data-close-dialog]')) {
  cancel.addEventListener('click', () => cancel.closest('dialog').close());
}

noteForm.addEventListener('submit', (event) => {
  event.preventDefault();
  mutate('note-error', async () => {
    const { entityId, revisionId } = noting;
    const [base] = await currentHeads('intake', entityId, [revisionId]);
    const note = noteText(noteForm.elements.note.value);
    if (note !== (base.value.note ?? '')) {
      const value = { ...base.value };
      if (note) value.note = note;
      else delete value.note;
      await saveRevision(newRevision('intake', entityId, [revisionId], value));
    }
    noteDialog.close();
  });
});

function renderDeleted() {
  const deleted = [...(snapshot?.intake.values() ?? [])]
    .filter(({ heads }) => heads.length === 1 && heads[0].value.deleted && !heads[0].value.schedule?.status)
    .sort((a, b) => b.heads[0].revisedAt.localeCompare(a.heads[0].revisedAt));
  byId('deleted-panel').hidden = compactHistory || !deleted.length;
  byId('deleted-entries').replaceChildren(...deleted.map((graph) => {
    const card = element('li');
    card.append(element('p', valueLabel(graph.heads[0])), history(graph));
    return card;
  }));
}

function renderCalendar() {
  const { current } = comparisonRanges(calendarAnchor, 'month');
  byId('calendar-month').textContent = shownDate(current.start, true);
  byId('calendar-prev').disabled = current.start <= MIN_DAY;
  byId('calendar-next').disabled = current.end >= MAX_DAY;
  byId('calendar-key').textContent = readySnapshot()
    ? t('calendarKey')
    : t('calendarUnavailable');
  const activity = readySnapshot() ? dailyActivity(snapshot.intake.values()) : new Map();
  const today = localClock().date;
  const dates = calendarDays(calendarAnchor);
  const body = byId('calendar-days');
  const focusedDate = body.contains(document.activeElement) ? document.activeElement.dataset.day : '';
  const weeks = [];
  for (let offset = 0; offset < dates.length; offset += 7) {
    const row = element('tr');
    for (const date of dates.slice(offset, offset + 7)) {
      const cell = element('td');
      row.append(cell);
      if (!date) continue;
      const { confirmed = 0, conflicts = 0 } = activity.get(date) ?? {};
      const day = element('button', String(Number(date.slice(-2))));
      day.type = 'button';
      day.dataset.day = date;
      day.setAttribute('aria-label', shownDate(date) +
        (readySnapshot() ? (confirmed === 1 ? t('singleEntrySuffix') : ', ' + confirmed + t('entriesSuffix')) : '') +
        (conflicts ? t('conflictsSuffix') : ''));
      day.setAttribute('aria-pressed', String(date === selectedDay));
      if (date === today) day.setAttribute('aria-current', 'date');
      const marker = element('small', (confirmed || '') + (conflicts ? ' !' : ''));
      marker.setAttribute('aria-hidden', 'true');
      day.append(marker);
      day.addEventListener('click', () => {
        showDay(date);
        byId('day-detail-heading').focus();
      });
      cell.append(day);
    }
    weeks.push(row);
  }
  body.replaceChildren(...weeks);
  if (focusedDate) body.querySelector('[data-day="' + focusedDate + '"]')?.focus({ preventScroll: true });
}

function rangeLabel({ start, end }) {
  return shownDate(start) + t('rangeSeparator') + shownDate(end);
}

function periodTotal(label, amount, conflicts = 0, difference = false) {
  const group = element('div');
  if (amount === '0' && !difference) {
    amount = conflicts ? t('noResolvedAmount') : t('nothingLogged');
  }
  const value = element('dd', /^[+−]?\d+(,\d+)?$/.test(amount) ? shownDecimal(amount) : amount);
  if (conflicts) value.append(element('small', t('resolvedOnly')));
  group.append(element('dt', label), value);
  return group;
}

function renderPeriods() {
  const full = comparisonRanges(periodAnchor, periodMode);
  const ranges = comparableRanges(periodAnchor, periodMode, localClock().date);
  const currentLabel = periodMode === 'week' ? t('week') : t('month');
  const previousLabel = periodMode === 'week' ? t('previousWeek') : t('previousMonth');
  byId('period-week').setAttribute('aria-pressed', String(periodMode === 'week'));
  byId('period-month').setAttribute('aria-pressed', String(periodMode === 'month'));
  byId('period-range').textContent = currentLabel + ' · ' + rangeLabel(ranges.current);
  byId('period-baseline').textContent = previousLabel + ' · ' + rangeLabel(ranges.previous);
  byId('period-prev').disabled = full.current.start <= MIN_DAY;
  byId('period-next').disabled = full.current.end >= MAX_DAY;
  byId('period-basis').textContent = ranges.capped
    ? t('cappedMonth')
    : (ranges.current.end < full.current.end ? t('matchedPeriod') : '');
  const list = byId('period-rows');
  const status = byId('period-status');
  if (!readySnapshot()) {
    list.replaceChildren();
    status.textContent = t('totalsUnavailable');
    return;
  }
  const rows = summarizePeriods(snapshot, ranges);
  const labels = new Map();
  for (const { name, unit } of rows) {
    const key = JSON.stringify([name, unit]);
    labels.set(key, (labels.get(key) ?? 0) + 1);
  }
  const conflicts = rows.some(({ delta }) => delta === null);
  status.textContent = conflicts
    ? t('conflictsInTotals')
    : (rows.length ? '' : t('emptyPeriods'));
  list.replaceChildren(...rows.map((row) => {
    const card = element('li');
    const title = element('strong', row.name + ' · ' + row.unit);
    if (labels.get(JSON.stringify([row.name, row.unit])) > 1) {
      title.append(' · ', element('code', row.templateId.slice(0, 8)));
    }
    const totals = element('dl', undefined, 'period-totals');
    totals.append(periodTotal(currentLabel, row.current, row.currentConflicts),
      periodTotal(previousLabel, row.previous, row.previousConflicts),
      periodTotal(t('difference'), row.delta ?? t('unresolved'), 0, true));
    card.append(title, totals);
    return card;
  }));
}

function renderTemplates() {
  const list = byId('templates');
  const templates = [...(snapshot?.template.values() ?? [])].filter(({ heads }) => heads.length === 1)
    .sort((a, b) => Number(a.heads[0].value.hidden) - Number(b.heads[0].value.hidden) ||
      a.heads[0].value.name.localeCompare(b.heads[0].value.name, locale()) || a.id.localeCompare(b.id));
  const active = favoritesFirst(templates.filter(({ heads }) => !heads[0].value.hidden));
  const pinned = active.filter(({ id }) => favorites.includes(id));
  list.replaceChildren(...[...active, ...templates.filter(({ heads }) => heads[0].value.hidden)].map((graph) => {
    const head = graph.heads[0];
    const card = element('li');
    card.append(element('p', valueLabel(head)));
    const actions = element('div', undefined, 'actions');
    actions.append(button(t('rename'), () => openEditor(graph, head.revisionId)),
      button(head.value.hidden ? t('reactivate') : t('archive'), () =>
        mutate('template-error', async () => {
          const [current] = await currentHeads('template', graph.id, [head.revisionId]);
          await saveRevision(newRevision('template', graph.id, [current.revisionId], {
            ...current.value, hidden: !current.value.hidden,
          }));
        })));
    if (head.value.effectWindow) {
      const { delay, duration } = head.value.effectWindow;
      card.append(element('p', t('effectDelay') + ': ' + delay + ' · ' + t('effectDuration') + ': ' + duration));
    }
    actions.append(button(t('editEffect'), () => openEffect(head)));
    if (!head.value.hidden) {
      const index = pinned.findIndex(({ id }) => id === graph.id);
      actions.append(button(index < 0 ? t('pinFavorite') : t('unpinFavorite'), () => changeFavorites(graph.id)));
      if (index > 0) actions.append(button(t('moveUp'), () => changeFavorites(graph.id, -1)));
      if (index >= 0 && index < pinned.length - 1) actions.append(button(t('moveDown'), () => changeFavorites(graph.id, 1)));
    }
    addPlanControls(graph, actions, card);
    card.append(actions, history(graph));
    return card;
  }));
}

function renderConflicts() {
  const list = byId('conflicts');
  const conflicts = [...(snapshot?.intake.values() ?? []), ...(snapshot?.template.values() ?? []), ...(snapshot?.plan?.values() ?? [])]
    .filter(({ heads }) => heads.length > 1);
  byId('conflicts-section').hidden = compactHistory || !conflicts.length;
  byId('compact-conflicts').hidden = !compactHistory || !conflicts.length;
  byId('compact-conflict-count').textContent = t('conflicts') + ' (' + conflicts.length + ')';
  byId('conflict-jump').hidden = !conflicts.length;
  byId('conflict-jump').textContent = t('showConflictsPrefix') + conflicts.length + ')';
  if (compactHistory) {
    list.replaceChildren();
    return;
  }
  list.replaceChildren(...conflicts.map((graph) => {
    const card = element('li');
    const type = graph.heads[0].type;
    card.append(element('strong', type === 'intake' ? t('intake') : type === 'plan' ? t('schedule') : t('template')));
    const variants = element('ul', undefined, 'variants');
    for (const head of graph.heads) {
      const variant = element('li');
      variant.append(element('p', valueLabel(head)), element('p', t('versionCreated') + shownRevisionTime(head.revisedAt)),
        button(head.value.deleted && !head.value.schedule?.status ? t('acceptDeletion') : t('acceptVersion'), () => mutate('write-status', async () => {
          const ids = graph.heads.map(({ revisionId }) => revisionId);
          const current = await currentHeads(type, graph.id, ids);
          const chosen = current.find(({ revisionId }) => revisionId === head.revisionId);
          if (type === 'plan' && !chosen.value.removed &&
              !planHeadChoices(snapshot.plan.get(graph.id)).some(({ revisionId }) => revisionId === chosen.revisionId)) {
            throw new Error(t('deletedScheduleConflict'));
          }
          const value = type === 'plan' ? { ...chosen.value, basis: chosen.revisionId } : chosen.value;
          await saveRevision(newRevision(type, graph.id, ids, value), () => {
            if (type === 'intake') showDay(chosen.value.when.date);
          });
        })));
      if (type === 'plan' && !head.value.removed &&
          !planHeadChoices(graph).some(({ revisionId }) => revisionId === head.revisionId)) {
        variant.lastElementChild.disabled = true;
        variant.append(element('p', t('deletedScheduleConflict')));
      }
      if (head.value.note) variant.insertBefore(intakeNote(head.value.note), variant.lastChild);
      if (head.value.effectWindow) {
        const { delay, duration } = head.value.effectWindow;
        variant.insertBefore(type === 'intake' ? effectSummary(head.value) :
          element('p', t('effectDelay') + ': ' + delay + ' · ' + t('effectDuration') + ': ' + duration), variant.lastChild);
      }
      variants.append(variant);
    }
    card.append(variants, history(graph));
    return card;
  }));
}

function render() {
  renderChoices();
  renderDay();
  renderDeleted();
  renderCalendar();
  renderPeriods();
  renderTemplates();
  renderStock();
  renderSchedule();
  renderConflicts();
  renderRecent();
  renderExport();
  updateControls();
}

function renderRecent() {
  const panel = byId('recent-intake');
  const graph = recentIntake && snapshot?.intake.get(recentIntake.entityId);
  panel.hidden = !graph || (graph.heads.length === 1 && graph.heads[0].value.deleted);
  if (panel.hidden) return;
  const unchanged = graph.heads.length === 1 && graph.heads[0].revisionId === recentIntake.revisionId;
  byId('recent-value').textContent = valueLabel(recentIntake);
  byId('recent-state').textContent = unchanged
    ? t('localOnly')
    : t('recentChanged');
  byId('undo-recent').disabled = !unchanged || !writable();
}

function writeNotice(message) {
  byId('write-box').hidden = false;
  byId('write-status').textContent = message;
}

async function refresh() {
  invalidateExport();
  const status = byId('load-status');
  const api = window.PluginAPI;
  const missing = requiredMethods.filter((name) => typeof api?.[name] !== 'function');
  if (missing.length) {
    snapshot = null;
    status.textContent = t('missingHostPrefix') + missing.join(', ') +
      t('hostRequirement');
    return;
  }
  status.textContent = t('loading');
  try {
    snapshot = await loadSnapshot(api);
    const { unreadable, incomplete } = snapshot;
    status.textContent = unreadable || incomplete
      ? t('incompleteData')
      : '';
    if (pending) {
      const { revision, onVisible } = pending;
      const graph = snapshot[revision.type].get(revision.entityId);
      const visible = graph?.revisions.some(
        ({ revisionId }) => revisionId === revision.revisionId
      );
      if (visible) {
        pending = null;
        byId('retry').hidden = true;
        let message = t('localChange');
        if (graph.heads.length > 1) message = t('savedConflict');
        else if (graph.heads[0].value.deleted && !graph.heads[0].value.schedule?.status) message = t('deletedLocal');
        else if (revision.type === 'intake' && !revision.parents.length) {
          message = t('savedLocal');
          if (graph.heads[0].revisionId === revision.revisionId) recentIntake = revision;
        }
        writeNotice(message);
        onVisible?.();
      }
    }
  } catch {
    snapshot = null;
    status.textContent = t('loadFailed');
  }
}

async function currentHeads(type, id, expected) {
  await refresh();
  if (!readySnapshot()) throw new Error(t('loadIncomplete'));
  if (!type) return;
  const heads = snapshot[type].get(id)?.heads ?? [];
  const actual = heads.map(({ revisionId }) => revisionId).sort();
  if (actual.join(',') !== [...expected].sort().join(',')) {
    throw new Error(t('staleVersion'));
  }
  return heads;
}

async function saveRevision(revision, onVisible) {
  pending = { revision, onVisible };
  writeNotice(t('writing'));
  byId('retry').hidden = true;
  try {
    await window.PluginAPI.persistDataSynced(JSON.stringify(revision), revisionKey(revision));
    writeNotice(t('writeAccepted'));
  } catch {
    writeNotice(t('writeUnconfirmed'));
  }
  await refresh();
  byId('retry').hidden = !pending;
}

async function run(work, target = 'write-status') {
  if (busy) return;
  busy = true;
  updateControls();
  try {
    await work();
  } catch (error) {
    if (target === 'write-status') writeNotice(error.message);
    else byId(target).textContent = error.message;
  } finally {
    busy = false;
    render();
  }
}

function mutate(target, work) {
  if (!writable()) return;
  if (target !== 'write-status') byId(target).textContent = '';
  void run(work, target);
}

function openEditor(graph, revisionId) {
  if (!writable()) return;
  const base = graph.heads.find((head) => head.revisionId === revisionId);
  const isIntake = base.type === 'intake';
  editing = { base, id: graph.id };
  byId('editor-heading').textContent = isIntake ? t('editIntake') : t('renameTemplate');
  byId('edit-intake').hidden = !isIntake;
  byId('edit-template').hidden = isIntake;
  // Hidden inputs must stay outside native constraint validation.
  for (const input of byId('edit-intake').querySelectorAll('input, select')) input.disabled = !isIntake;
  editForm.elements.name.disabled = isIntake;
  byId('edit-error').textContent = '';
  if (isIntake) {
    editForm.elements.amount.value = shownDecimal(base.value.amount);
    byId('edit-unit').textContent = '(' + base.value.unit + ')';
    editClock.set(base.value.when);
    configureAllocation(byId('edit-stock'), base.value, true);
    editAllocationPreview();
  } else {
    editForm.elements.name.value = base.value.name;
  }
  editor.showModal();
  (isIntake ? editForm.elements.amount : editForm.elements.name).focus();
}

function confirmDeletion(head, undo = false) {
  if (!writable()) return;
  deleting = head;
  byId('delete-heading').textContent = undo ? t('undoQuestion') : t('deleteIntakeQuestion');
  deleteForm.reset();
  byId('delete-error').textContent = '';
  byId('delete-entry').textContent = valueLabel(head);
  updateControls();
  deleteDialog.showModal();
}

for (const tab of document.querySelectorAll('[data-view]')) {
  tab.addEventListener('click', () => openView(tab.dataset.view));
}
byId('quick-manage').addEventListener('click', () => {
  openView('manage');
  byId('templates-panel').open = true;
});
byId('conflict-jump').addEventListener('click', () => openView('journal'));
byId('undo-recent').addEventListener('click', () => {
  if (recentIntake && !byId('undo-recent').disabled) confirmDeletion(recentIntake, true);
});
quickTemplate.addEventListener('change', () => {
  [...byId('favorite-choices').children].forEach((pick, index) =>
    pick.setAttribute('aria-pressed', String(quickTemplate.options[index + 1].value === quickTemplate.value)));
  renderUnit();
  renderStockQuick(true);
  if (quickTemplate.value) quickForm.elements.amount.focus();
});
captureTime.addEventListener('toggle', () => {
  if (captureTime.open && !manualQuickTime) useQuickNow();
});
byId('quick-now').addEventListener('click', useQuickNow);
for (const name of ['date', 'time', 'offset']) {
  quickForm.elements[name].addEventListener('input', () => {
    manualQuickTime = true;
    updateQuickTimeLabel();
  });
}
datePicker.addEventListener('change', () => showDay(datePicker.value));
byId('prev-day').addEventListener('click', () => showDay(dayShift(selectedDay, -1)));
byId('next-day').addEventListener('click', () => showDay(dayShift(selectedDay, 1)));
byId('today').addEventListener('click', () => showDay(localClock().date));
for (const [suffix, direction] of [['prev', -1], ['next', 1]]) {
  byId('calendar-' + suffix).addEventListener('click', () => {
    calendarAnchor = shiftPeriod(calendarAnchor, 'month', direction);
    renderCalendar();
  });
  byId('period-' + suffix).addEventListener('click', () => {
    periodAnchor = shiftPeriod(periodAnchor, periodMode, direction);
    renderPeriods();
  });
}
for (const mode of ['week', 'month']) {
  byId('period-' + mode).addEventListener('click', () => {
    periodMode = mode;
    renderPeriods();
  });
}
byId('period-current').addEventListener('click', () => {
  periodAnchor = localClock().date;
  renderPeriods();
});
byId('reload').addEventListener('click', () => void run(refresh));
byId('cancel-edit').addEventListener('click', () => editor.close());
byId('cancel-delete').addEventListener('click', () => deleteDialog.close());
deleteForm.elements.upgraded.addEventListener('change', updateControls);
deleteForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!deleteForm.elements.upgraded.checked) return;
  mutate('delete-error', async () => {
    const { entityId, revisionId, value } = deleting;
    await currentHeads('intake', entityId, [revisionId]);
    deleteDialog.close();
    await saveRevision(newRevision('intake', entityId, [revisionId], deletionValue(value)));
  });
});
byId('retry').addEventListener('click', () => {
  if (busy || !pending || !snapshot) return;
  void run(async () => {
    await refresh();
    if (pending && readySnapshot()) await saveRevision(pending.revision, pending.onVisible);
  });
});

templateForm.addEventListener('submit', (event) => {
  event.preventDefault();
  mutate('template-error', async () => {
    const name = cleanText(templateForm.elements.name.value, 80);
    const unit = cleanText(templateForm.elements.unit.value, 32);
    await currentHeads();
    await saveRevision(newRevision('template', randomId(), [], { name, unit, hidden: false }),
      () => templateForm.reset());
  });
});

async function saveIntake(form, clock, panel, onVisible, slot) {
  const amount = decimal(form.elements.amount.value);
  const when = clock.read();
  const chosen = snapshot.template.get(form.elements.template.value);
  if (!chosen || chosen.heads.length !== 1) throw new Error(t('chooseVisibleTemplate'));
  const input = { templateId: chosen.id, unit: chosen.heads[0].value.unit, when, amount };
  const stock = allocation(panel, input);
  const [head] = await currentHeads('template', chosen.id, [chosen.heads[0].revisionId]);
  verifyAllocation(panel, input, stock);
  if (head.value.hidden) throw new Error(t('templateArchived'));
  const heads = slot ? checkSlot(slot) : [];
  const { name, unit, effectWindow } = head.value;
  await saveRevision(newRevision('intake', slot?.id ?? randomId(), heads.map(({ revisionId }) => revisionId), {
    templateId: chosen.id, name, unit, amount, when, ...(stock && { stock }),
    ...(effectWindow && { effectWindow: { ...effectWindow } }),
    ...(slot && { schedule: slotData(slot) }),
  }), () => {
    onVisible(input);
    showDay(when.date);
  });
}

quickForm.addEventListener('submit', (event) => {
  event.preventDefault();
  mutate('quick-error', async () => {
    if (!manualQuickTime) useQuickNow();
    const panel = byId('quick-stock');
    await saveIntake(quickForm, quickClock, panel, (input) => {
      quickForm.elements.amount.value = '';
      configureAllocation(panel, input);
      useQuickNow();
      captureTime.open = false;
    });
  });
});

byId('backdate-open').addEventListener('click', openBackdate);
backdateForm.addEventListener('input', renderBackdate);
backdateForm.elements.template.addEventListener('change', renderBackdate);
backdateDialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
backdateForm.addEventListener('submit', (event) => {
  event.preventDefault();
  mutate('backdate-error', async () => {
    await saveIntake(backdateForm, backdateClock, backdateStock, () => backdateDialog.close(), intakeSlot);
    // Keep the existing retry control accessible if the host has not confirmed the write.
    if (pending) backdateDialog.close();
  });
});

editForm.addEventListener('submit', (event) => {
  event.preventDefault();
  mutate('edit-error', async () => {
    const { base, id } = editing;
    const value = base.type === 'intake'
      ? { ...base.value, amount: decimal(editForm.elements.amount.value), when: editClock.read() }
      : { ...base.value, name: cleanText(editForm.elements.name.value, 80) };
    if (base.type === 'intake') delete value.stock;
    const panel = byId('edit-stock');
    const stock = base.type === 'intake' ? allocation(panel, value) : null;
    await currentHeads(base.type, id, [base.revisionId]);
    if (base.type === 'intake') verifyAllocation(panel, value, stock);
    if (stock) value.stock = stock;
    const revision = newRevision(base.type, id, [base.revisionId], value);
    editor.close();
    await saveRevision(revision, () => {
      if (revision.type === 'intake') showDay(value.when.date);
    });
  });
});

function renderLanguage() {
  document.documentElement.lang = locale();
  localizeMarkup();
  quickClock.localize();
  editClock.localize();
  backdateClock.localize();
  if (manualQuickTime) updateQuickTimeLabel();
  else byId('capture-time-label').textContent = t('now');
  localizeExport();
}

const languageSelect = byId('plugin-language');
languageSelect.value = language;
languageSelect.addEventListener('change', () => {
  selectLanguage(languageSelect.value);
  renderLanguage();
  for (const id of ['quick-error', 'template-error', 'stock-error', 'edit-error', 'delete-error', 'write-status']) {
    byId(id).textContent = '';
  }
  byId('write-box').hidden = !pending;
  void run(refresh);
});

renderLanguage();
initExport();
initStock();
useQuickNow();
showDay(selectedDay);
void run(refresh);
