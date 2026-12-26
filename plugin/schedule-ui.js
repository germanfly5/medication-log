const planForm = document.getElementById('plan-form');
const planDialog = document.getElementById('plan-dialog');
const planDeleteDialog = document.getElementById('plan-delete-dialog');
const skipDialog = document.getElementById('skip-dialog');
let editingPlan;
let skippingSlot;
let deletingPlan;

function addPlanControls(template, actions, card) {
  const graph = snapshot.plan.get(template.id);
  const head = graph?.heads[0];
  if (graph?.heads.length > 1) {
    card.append(element('p', t('conflicts')));
    return;
  }
  const active = head?.value.active === true;
  if (head) {
    const state = active ? t('schedule') : head.value.removed ? t('scheduleDeleted') :
      head.value.paused ? t('schedulePaused') : t('scheduleOff');
    card.append(element('p', state + ' · ' + t('effectiveDate') + ': ' + shownDate(head.value.effective)));
  }
  if (template.heads[0].value.hidden) return;
  const toggle = button(t('useSchedule'), () => {
    if (active) stopPlan(template.id, head, false);
    else openPlan(template, head);
  });
  toggle.setAttribute('aria-pressed', String(active));
  actions.append(toggle);
  if (active) actions.append(button(t('editSchedule'), () => openPlan(template, head)),
    button(t('pauseSchedule'), () => stopPlan(template.id, head, true)));
  if (head && !head.value.removed) actions.append(button(t('deleteSchedule'), () => {
    deletingPlan = { id: template.id, head };
    byId('plan-delete-context').textContent = templateLabel(template);
    planDeleteDialog.showModal();
  }));
}

function scheduleWeekdays() {
  return [t('mon'), t('tue'), t('wed'), t('thu'), t('fri'), t('sat'), t('sun')];
}

function planLabel(value) {
  const days = scheduleWeekdays();
  return [value.name, value.removed ? t('scheduleDeleted') : value.active ? t('schedule') : t('scheduleOff'),
    shownDate(value.effective), shownDate(value.start) + (value.end ? ' – ' + shownDate(value.end) : ''),
    value.days.map((day) => days[day]).join(', '),
    planSlots(value).map(({ time, amount }) => time + ' · ' + amountLabel({ amount, unit: value.unit })).join(', '),
    value.zone].join(' · ');
}

function planSlotRow({ time = '', amount = '' } = {}) {
  const row = element('li');
  const fields = element('div', undefined, 'fields');
  const timeInput = element('input');
  timeInput.type = 'time';
  timeInput.name = 'slot-time';
  timeInput.required = true;
  timeInput.value = time;
  const amountInput = element('input');
  amountInput.name = 'slot-amount';
  amountInput.inputMode = 'decimal';
  amountInput.maxLength = 65;
  amountInput.required = true;
  amountInput.value = amount ? shownDecimal(amount) : '';
  const clockLabel = element('label', t('time'));
  const amountCaption = element('label', t('plannedAmount'));
  clockLabel.append(timeInput);
  amountCaption.append(amountInput);
  fields.append(clockLabel, amountCaption);
  const remove = element('button', t('removeScheduleSlot'));
  remove.type = 'button';
  remove.addEventListener('click', () => {
    row.remove();
    updateSlotRemoval();
  });
  row.append(fields, remove);
  return row;
}

function updateSlotRemoval() {
  const buttons = byId('plan-slots').querySelectorAll('button');
  buttons.forEach((remove) => { remove.disabled = buttons.length === 1; });
}

document.getElementById('plan-add-slot').addEventListener('click', () => {
  const row = planSlotRow();
  byId('plan-slots').append(row);
  updateSlotRemoval();
  row.querySelector('input').focus();
});

function openPlan(template, head) {
  const value = head?.value.removed ? null : head?.value;
  const zone = head?.value.zone ?? localClock().zone;
  const today = scheduleDay(zone);
  const editing = value?.active === true;
  editingPlan = { template, head, zone, editing, defaultEffective: today };
  const fields = planForm.elements;
  fields.start.value = editing ? value.start : value && value.start > today ? value.start : today;
  fields.start.min = MIN_DAY;
  fields.end.value = editing ? value.end : value?.end >= today ? value.end : '';
  fields.effective.value = today;
  fields.effective.min = MIN_DAY;
  fields.effective.disabled = !editing;
  fields.effective.required = editing;
  byId('plan-effective-field').hidden = !editing;
  byId('plan-edit-scope').hidden = !editing;
  byId('plan-restart-scope').hidden = !head || editing;
  byId('plan-slots').replaceChildren(...(value ? planSlots(value).map(planSlotRow) : [planSlotRow()]));
  updateSlotRemoval();
  const labels = scheduleWeekdays();
  byId('plan-days').replaceChildren(...labels.map((text, day) => {
    const label = element('label', undefined, 'confirmation');
    const check = element('input');
    check.type = 'checkbox';
    check.name = 'weekday';
    check.value = day;
    check.checked = value?.days.includes(day) ?? false;
    label.append(check, text);
    return label;
  }));
  byId('plan-error').textContent = '';
  byId('plan-context').textContent = templateLabel(template) + ' · ' + zone;
  planDialog.showModal();
}

planForm.elements.start.addEventListener('input', () => {
  if (!editingPlan?.editing) return;
  const { start, effective } = planForm.elements;
  // Keep an independently selected effective date. Otherwise an earlier start extends the plan backwards.
  if (effective.value !== editingPlan.defaultEffective) return;
  const earlier = validDay(start.value) && start.value < editingPlan.head.value.start &&
    start.value < scheduleDay(editingPlan.zone);
  editingPlan.defaultEffective = earlier ? start.value : scheduleDay(editingPlan.zone);
  effective.value = editingPlan.defaultEffective;
});

function stopPlan(id, head, paused, removed = false) {
  mutate('write-status', async () => {
    const parents = [head.revisionId];
    await currentHeads('plan', id, parents);
    const { basis, times, amount, ...value } = head.value;
    await saveRevision(newRevision('plan', id, parents, {
      ...value, slots: planSlots(head.value), effective: scheduleDay(value.zone),
      active: false, paused, ...(removed && { removed: true }),
    }));
  });
}

document.getElementById('plan-delete-confirm').addEventListener('click', () => {
  planDeleteDialog.close();
  stopPlan(deletingPlan.id, deletingPlan.head, false, true);
});

planForm.addEventListener('submit', (event) => {
  event.preventDefault();
  mutate('plan-error', async () => {
    const { template, head, zone, editing } = editingPlan;
    const fields = planForm.elements;
    const data = new FormData(planForm);
    const amounts = data.getAll('slot-amount');
    const slots = data.getAll('slot-time').map((time, index) => ({ time, amount: decimal(amounts[index]) }))
      .sort((a, b) => a.time.localeCompare(b.time));
    const days = data.getAll('weekday').map(Number);
    const start = fields.start.value;
    const end = fields.end.value;
    const effective = editing ? fields.effective.value : start;
    if (!slots.length || !slots.every(({ time }) => TIME.test(time)) ||
        new Set(slots.map(({ time }) => time)).size !== slots.length || !days.length ||
        !validDay(start) || !validDay(effective) ||
        end && (!validDay(end) || end < start || end < effective)) throw new Error(t('invalidPlan'));
    const parents = head ? [head.revisionId] : [];
    const [current] = await currentHeads('template', template.id, [template.heads[0].revisionId]);
    if (current.value.hidden) throw new Error(t('staleVersion'));
    await currentHeads('plan', template.id, parents);
    const { name, unit } = current.value;
    await saveRevision(newRevision('plan', template.id, parents,
      { name, unit, active: true, start, end, effective, slots, days, zone }));
    planDialog.close();
  });
});

function slotData({ date, time, zone, planned }) {
  return { date, time, zone, planned };
}

function slotLabel(slot) {
  return [shownDate(slot.date), slot.time, slot.name,
    slot.planned && t('plannedAmount') + ': ' + amountLabel({ amount: slot.planned, unit: slot.unit }), slot.zone]
    .filter(Boolean).join(' · ');
}

function checkSlot(slot, allowSkipped = false) {
  const heads = snapshot.intake.get(slot.id)?.heads ?? [];
  const current = plannedSlots(snapshot, slot.date).find(({ id }) => id === slot.id);
  if (heads.length > 1 || heads[0] && !heads[0].value.deleted ||
      (!allowSkipped && heads[0]?.value.schedule?.status === 'skipped') ||
      (slot.revisionId && current?.revisionId !== slot.revisionId) ||
      (!slot.revisionId && !heads.length)) throw new Error(t('staleVersion'));
  return heads;
}

function changeSlot(slot, status) {
  mutate('write-status', async () => {
    await currentHeads();
    const heads = checkSlot(slot, status === 'open');
    if (status === 'open' && heads[0]?.value.schedule?.status !== 'skipped') throw new Error(t('staleVersion'));
    const { templateId, name, unit } = slot;
    const when = timeChoices(slot.date, slot.time, 'UTC')[0];
    const value = { templateId, name, unit, when, deleted: true, schedule: { ...slotData(slot), status } };
    await saveRevision(newRevision('intake', slot.id, heads.map(({ revisionId }) => revisionId), value));
  });
}

document.getElementById('skip-confirm').addEventListener('click', () => {
  skipDialog.close();
  changeSlot(skippingSlot, 'skipped');
});

function slotRow(slot) {
  const heads = snapshot.intake.get(slot.id)?.heads ?? [];
  const row = element('li');
  row.append(element('strong', slotLabel(slot)));
  if (!slot.revisionId) row.append(element('p', t('previousScheduleSlot')));
  const value = heads[0]?.value;
  const actions = element('div', undefined, 'actions');
  if (heads.length > 1) {
    row.append(element('p', t('conflicts')));
    actions.append(button(t('resolveInDetail'), () => {
      openView('journal');
      setHistoryCompact(false);
      byId('conflicts-heading').focus();
    }));
  } else if (value && !value.deleted) {
    row.append(element('p', t('logged') + ' · ' + amountLabel(value) + ' · ' + entryTime(value.when)));
    actions.append(button(t('journal'), () => { showDay(value.when.date); openView('journal'); }));
  } else if (value?.schedule?.status === 'skipped') {
    row.append(element('p', t('skipped')));
    actions.append(button(t('leaveOpen'), () => changeSlot(slot, 'open')));
  } else {
    row.append(element('p', t('notRecorded')));
    if (slot.revisionId && slot.date <= scheduleDay(slot.zone)) {
      if (activeTemplates().some(({ id }) => id === slot.templateId)) {
        actions.append(button(t('captureHeading'), () => openIntakeReview(slot.date, slot)));
      }
      actions.append(button(t('skip'), () => {
        skippingSlot = slot;
        byId('skip-context').textContent = slotLabel(slot);
        skipDialog.showModal();
      }));
    }
  }
  if (actions.childElementCount) row.append(actions);
  return row;
}

function renderScheduleHistory() {
  const available = snapshot && (snapshot.plan.size > 0 ||
    [...snapshot.intake.values()].some(({ heads }) => heads[0].value.schedule));
  byId('schedule-history-toggle').hidden = !available;
  const list = byId('schedule-history');
  list.hidden = !available || !byId('schedule-history-show').checked;
  if (!list.hidden) {
    const slots = plannedSlots(snapshot, selectedDay);
    list.replaceChildren(...(slots.length ? slots.map(slotRow) : [element('li', t('noPlanned'))]));
  }
}

document.getElementById('schedule-history-show').addEventListener('change', renderScheduleHistory);

function renderSchedule() {
  const active = [...(snapshot?.plan.values() ?? [])].some((graph) => {
    const choices = planHeadChoices(graph);
    if (choices.length !== 1) return false;
    const { value } = choices[0];
    return value.active &&
      activeTemplates().some(({ id }) => id === graph.id);
  });
  const tab = document.querySelector('[data-view="schedule"]');
  tab.hidden = !active;
  if (!active && !byId('schedule').hidden) openView('capture');
  if (active) {
    const slots = plannedSlots(snapshot);
    byId('schedule-today').replaceChildren(...(slots.length ? slots.map(slotRow) : [element('li', t('noPlanned'))]));
  }
}
