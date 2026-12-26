function stockChoices(templateId, existingId) {
  return [...(snapshot?.stock.values() ?? [])].filter(
    (graph) => graph.id === existingId || (!stockArchived(graph) && graph.heads[0].value.templateId === templateId)
  );
}

function stockLabel(graph) {
  const { name, strength, unit, templateId } = graph.heads[0].value;
  const duplicate = stockChoices(templateId).filter(({ heads: [{ value }] }) =>
    value.name === name && value.strength === strength && value.unit === unit).length > 1;
  return name + ' · ' + shownDecimal(strength) + ' ' + unit + t('perPiece') +
    (duplicate ? ' · ' + graph.id.slice(0, 8) : '');
}

function allocation(panel, value) {
  const select = panel.querySelector('select');
  const qtyInput = panel.querySelector('input');
  const old = panel === byId('edit-stock') ? editing?.base.value.stock : null;
  const choices = stockChoices(value.templateId, old?.id);
  if (!select.value || panel.hidden) return null;
  const automatic = select.value === 'auto';
  const autoGraph = old?.automatic ? choices.find(({ id }) => id === old.id) : choices.length === 1 && choices[0];
  const graph = automatic ? autoGraph : choices.find(({ id }) => id === select.value);
  const preserving = graph && old?.id === graph.id;
  const anchor = preserving ? graph.revisions.find(({ revisionId }) => revisionId === old.anchor)
    : graph && stockState(snapshot, graph).anchor;
  if (!anchor || (automatic && anchor.value.unit !== value.unit)) {
    if (old && (preserving || automatic)) throw new Error(t('stockConflictError'));
    if (automatic) return null;
    throw new Error(t('stockConflictError'));
  }
  const qty = automatic ? autoPieces(value.amount, anchor.value.strength) : pieces(qtyInput.value, true);
  if (!qty) {
    if (old?.automatic) throw new Error(t('noWholeDeduction'));
    return null;
  }
  // Preserve the original causal link when correcting an already assigned intake.
  return { id: graph.id, anchor: anchor.revisionId, qty, automatic };
}

function verifyAllocation(panel, value, before) {
  if (JSON.stringify(before) !== JSON.stringify(allocation(panel, value))) {
    throw new Error(t('stockChanged'));
  }
}

function allocationPreview(panel, value) {
  const hint = panel.querySelector('p');
  const input = panel.querySelector('input');
  const choice = panel.querySelector('select').value;
  input.parentElement.hidden = !choice || choice === 'auto';
  if (panel.hidden || !value.when) {
    hint.textContent = '';
    return;
  }
  if (!choice) {
    hint.textContent = t('noDeductionHelp');
    return;
  }
  try {
    const link = allocation(panel, { ...value, amount: decimal(value.amount) });
    if (!link) {
      hint.textContent = t('autoUnavailable');
      return;
    }
    const graph = snapshot.stock.get(link.id);
    const anchorVersion = graph.revisions.find(({ revisionId }) => revisionId === link.anchor);
    const original = anchorVersion.value;
    if (stockArchived(graph) || !sameStockSpec(original, graph.heads[0].value)) {
      hint.textContent = t('assignmentPrefix') + link.qty + t('piecesFrom') + original.name + ' · ' +
        shownDecimal(original.strength) + ' ' + original.unit + t('perPiece') + '. ' + t('historicalStockLink');
      return;
    }
    const { anchor, balance, disputed } = stockState(snapshot, graph);
    if (!anchor) {
      hint.textContent = t('stockConflictError');
      return;
    }
    const historical = panel.id === 'edit-stock' && editing.base.value.stock &&
      editing.base.value.stock.anchor !== anchor.revisionId;
    const changedStock = panel.id === 'edit-stock' && editing.base.value.stock &&
      editing.base.value.stock.id !== link.id;
    const text = t('assignmentPrefix') + link.qty + t('piecesFrom') + stockLabel(graph) + '.';
    if (historical || changedStock || disputed || Date.parse(value.when.instant) < countBoundary(anchor)) {
      hint.textContent = text + t('checkAfterCount');
    } else {
      const old = panel.id === 'edit-stock' ? BigInt(editing.base.value.stock?.qty ?? 0) : 0n;
      const projected = balance + old - BigInt(link.qty);
      hint.textContent = text + t('projectedPrefix') + projected + t('piecesPeriod') +
        (projected < 0n ? t('verifyDiscrepancy') : '');
    }
  } catch (error) {
    hint.textContent = error.message;
  }
}

function configureAllocation(panel, value, editingIntake = false) {
  const select = panel.querySelector('select');
  const input = panel.querySelector('input');
  const old = value?.stock;
  const choices = stockChoices(value?.templateId, old?.id);
  panel.dataset.choices = choices.map(stockLabel).join('\n');
  panel.hidden = !choices.length;
  select.replaceChildren(new Option(t('noDeduction'), ''),
    ...(!editingIntake || old?.automatic ? [new Option(t('automaticDeduction'), 'auto')] : []),
    ...choices.map((graph) => new Option(stockLabel(graph) + (stockArchived(graph) ? t('archivedSuffix') : ''), graph.id)));
  select.value = editingIntake ? (old?.automatic ? 'auto' : old?.id ?? '') : 'auto';
  input.value = old?.qty ?? '';
  panel.querySelector('p').textContent = '';
  input.parentElement.hidden = !select.value || select.value === 'auto';
}

function quickAllocationValue() {
  const templateId = quickTemplate.value;
  const unit = snapshot?.template.get(templateId)?.heads[0]?.value.unit;
  let when = localClock();
  try { when = quickClock.read(); } catch { /* The time control reports its own error. */ }
  return { templateId, unit, when, amount: quickForm.elements.amount.value };
}

function renderLastIntake() {
  const text = byId('last-intake');
  const id = quickTemplate.value;
  text.hidden = !id;
  if (!id) return;
  if (!readySnapshot()) {
    text.textContent = t('latestUnavailable');
    return;
  }
  const matching = [...snapshot.intake.values()].filter(({ heads }) => heads[0].value.templateId === id);
  const confirmed = matching.flatMap(({ heads, revisions }) => heads.length === 1 && !heads[0].value.deleted
    ? [{ value: heads[0].value, root: revisions.find(({ parents }) => !parents.length) }] : []);
  confirmed.sort((a, b) => b.value.when.instant.localeCompare(a.value.when.instant) ||
    b.root.revisedAt.localeCompare(a.root.revisedAt) || b.root.revisionId.localeCompare(a.root.revisionId));
  const last = confirmed[0]?.value;
  const uncertain = matching.some(({ heads }) => heads.length > 1 &&
    heads.some(({ value }) => !value.schedule?.status && (!last || value.when.instant >= last.when.instant)));
  text.textContent = uncertain ? t('latestConflict')
    : last ? t('latestPrefix') + amountLabel(last) + ' · ' + entryTime(last.when) : t('noIntakesYet');
}

function renderStockQuick(reset) {
  const panel = byId('quick-stock');
  const value = quickAllocationValue();
  if (reset || panel.dataset.template !== value.templateId ||
      panel.dataset.choices !== stockChoices(value.templateId).map(stockLabel).join('\n')) {
    panel.dataset.template = value.templateId;
    configureAllocation(panel, value);
  }
  allocationPreview(panel, value);
  const notices = stockChoices(value.templateId).flatMap((graph) => {
    const state = stockState(snapshot, graph);
    const { threshold } = graph.heads[0].value;
    if (!readySnapshot() || state.disputed) return [stockLabel(graph) + t('stockReconcileSuffix')];
    if (state.balance < 0n) return [stockLabel(graph) + t('calculatedSuffix') + state.balance + t('negativeStockSuffix')];
    return threshold !== null && state.balance < BigInt(threshold)
      ? [stockLabel(graph) + t('lowStockSuffix') + state.balance + t('piecesPeriod')] : [];
  });
  const notice = byId('stock-notice');
  notice.textContent = notices.join(' ');
  notice.hidden = !notices.length;
  renderLastIntake();
}

function editAllocationPreview() {
  if (editing?.base.type !== 'intake') return;
  let when = editing.base.value.when;
  try { when = editClock.read(); } catch { /* The time control reports its own error. */ }
  allocationPreview(byId('edit-stock'), { ...editing.base.value, when, amount: editForm.elements.amount.value });
}

function stockEventLabel({ value, revisedAt }) {
  const { kind, qty, threshold } = value;
  const time = localClock(new Date(revisedAt));
  return shownDate(time.date) + ' · ' + time.time + ' · ' + (kind === 'archive' ? t('stockArchived') :
    kind === 'edit' ? t('editStock') + ' · ' + value.name :
    stockCount(value) ? t('countedPrefix') + qty + t('piecesSuffix')
    : kind === 'refill' ? t('refilledPrefix') + qty + t('piecesSuffix')
    : threshold === null ? t('lowStockOff') : t('warnBelowPrefix') + threshold + t('piecesSuffix'));
}

function stockCard(graph) {
  const card = element('li');
  const archived = stockArchived(graph);
  const { value } = archived ? graph.revisions.find(({ value }) => value.kind === 'archive') : graph.heads[0];
  const { balance, disputed } = stockState(snapshot, graph);
  const name = snapshot.template.get(value.templateId)?.heads[0].value.name ?? t('template');
  card.append(element('strong', name + ' · ' + stockLabel(graph)),
    element('p', archived ? t('stockArchived') : !readySnapshot() || disputed ? t('reconcileStock')
      : t('stockBalancePrefix') + balance + t('piecesSuffix') + (balance < 0n ? t('checkStockSuffix') : '')));
  const form = element('form');
  const select = element('select');
  select.append(new Option(t('recount'), 'count'), new Option(t('refill'), 'refill'),
    new Option(t('configureWarning'), 'settings'));
  const field = element('label', t('stockAction'));
  field.append(select);
  const differingSpecs = graph.heads.some((head) => !sameStockSpec(head.value, value));
  const differingDefinitions = differingSpecs || graph.heads.some((head) => head.value.name !== value.name);
  const definitions = element('select');
  const definition = element('label', t('chooseStockDefinition'));
  definition.hidden = !differingDefinitions;
  definition.append(definitions);
  definitions.replaceChildren(new Option(t('chooseStockDefinition'), ''), ...graph.heads.map((head) =>
    new Option([head.value.name, head.value.strength, head.value.unit,
      snapshot.template.get(head.value.templateId)?.heads[0]?.value.name ?? t('template')].join(' · '), head.revisionId)));
  definitions.required = differingDefinitions;
  definitions.disabled = !differingDefinitions;
  const number = element('input');
  number.inputMode = 'numeric';
  number.maxLength = 15;
  const quantity = element('label', t('pieces'));
  quantity.append(number);
  const setting = () => {
    const editingThreshold = select.value === 'settings';
    quantity.firstChild.textContent = editingThreshold ? t('threshold') : t('pieces');
    number.value = editingThreshold ? value.threshold ?? '' : '';
    number.required = !editingThreshold;
  };
  setting();
  select.addEventListener('change', setting);
  const save = element('button', t('saveStockAction'));
  save.disabled = !writable();
  form.append(field, ...(differingDefinitions ? [definition] : []), quantity, save);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    mutate('stock-error', async () => {
      const kind = select.value;
      if (kind !== 'count' && graph.heads.length > 1) throw new Error(t('concurrentStockError'));
      const parents = graph.heads.map(({ revisionId }) => revisionId);
      await currentHeads('stock', graph.id, parents);
      const selected = differingDefinitions ? graph.heads.find(({ revisionId }) => revisionId === definitions.value).value : value;
      const { name, unit, strength, templateId } = selected;
      const sameThreshold = graph.heads.every((head) => head.value.threshold === value.threshold);
      const threshold = kind === 'settings'
        ? (number.value.trim() ? pieces(number.value) : null) : sameThreshold ? value.threshold : null;
      const change = { kind: differingSpecs ? 'reconfigure' : kind, name, unit, strength, templateId, threshold };
      if (kind !== 'settings') change.qty = pieces(number.value, kind === 'refill');
      if (kind === 'count') change.seen = observedIntakeHeads(snapshot, graph.id);
      await saveRevision(newRevision('stock', graph.id, parents, change));
    });
  });
  const detail = element('details');
  const events = element('ol', undefined, 'history');
  for (const rev of graph.revisions) {
    const setting = rev.value.threshold === null ? t('warningOff') : t('warnBelowPrefix') + rev.value.threshold;
    events.append(element('li', stockEventLabel(rev) + (rev.value.kind === 'settings' ? '' : ' · ' + setting)));
  }
  detail.append(element('summary', t('stockHistory')), events);
  if (!archived && value.threshold !== null && graph.heads.length === 1) {
    card.append(element('p', t('warningBelowPrefix') + value.threshold + t('piecesPeriod')));
  }
  if (!archived && graph.heads.length > 1) {
    card.append(element('p', t('concurrentStockHelp')));
  }
  if (!archived) {
    const actions = element('div', undefined, 'actions');
    if (graph.heads.length === 1) actions.append(button(t('editStock'), () => openStockEdit(graph)));
    actions.append(button(t('deleteStock'), () => openStockDelete(graph)));
    card.append(actions, form);
  }
  card.append(detail);
  return card;
}

function renderStock() {
  const form = byId('add-stock');
  const select = form.elements.template;
  const selected = select.value;
  const choices = activeTemplates();
  select.replaceChildren(new Option(t('chooseTemplate'), ''), ...choices.map(({ id, heads }) =>
    new Option(heads[0].value.name + ' · ' + heads[0].value.unit, id)));
  select.value = choices.length === 1 ? choices[0].id : selected;
  form.querySelector('fieldset').disabled = !writable() || !choices.length;
  const stocks = [...(snapshot?.stock.values() ?? [])];
  const archived = stocks.filter(stockArchived);
  byId('stock-list').replaceChildren(...stocks.filter((graph) => !stockArchived(graph)).map(stockCard));
  byId('archived-stock').hidden = !archived.length;
  byId('archived-stock-list').replaceChildren(...archived.map(stockCard));
  renderStockQuick(false);
}

function initStock() {
  const form = byId('add-stock');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    mutate('stock-error', async () => {
      if (!form.elements.upgraded.checked) throw new Error(t('upgradeAllError'));
      const templateId = form.elements.template.value;
      const template = snapshot.template.get(templateId);
      const [head] = await currentHeads('template', templateId, [template.heads[0].revisionId]);
      if (head.value.hidden) throw new Error(t('templateArchived'));
      const name = cleanText(form.elements.name.value, 80);
      const unit = cleanText(form.elements.unit.value, 32);
      const strength = decimal(form.elements.strength.value);
      if (stockChoices(templateId).some(({ heads: [{ value }] }) =>
        value.name === name && value.strength === strength && value.unit === unit)) {
        throw new Error(t('stockExists'));
      }
      const qty = pieces(form.elements.qty.value);
      const threshold = form.elements.threshold.value.trim() ? pieces(form.elements.threshold.value) : null;
      await saveRevision(newRevision('stock', randomId(), [], {
        name, unit, strength, qty, threshold, kind: 'count', templateId, seen: [],
      }), () => form.reset());
    });
  });
  quickForm.addEventListener('input', () => renderStockQuick(false));
  editForm.addEventListener('input', editAllocationPreview);
  initStockManagement();
}

let stockEditForm;
let stockDeleteForm;
let managingStock;

function stockWasUsed(id) {
  return [...snapshot.intake.values()].some((graph) => usedStock(graph, id));
}

function editedStockSpec() {
  const fields = stockEditForm.elements;
  return { templateId: fields.template.value, strength: decimal(fields.strength.value),
    unit: cleanText(fields.unit.value, 32) };
}

function toggleRecount() {
  let changed = false;
  try { changed = !sameStockSpec(editedStockSpec(), managingStock.heads[0].value); }
  catch { /* The field error is shown when saving. */ }
  byId('stock-edit-count').hidden = !changed;
  stockEditForm.elements.qty.required = changed;
}

function openStockEdit(graph) {
  managingStock = graph;
  const { value } = graph.heads[0];
  const { template, name, strength, unit, threshold, qty } = stockEditForm.elements;
  const linked = stockWasUsed(graph.id);
  const templates = activeTemplates();
  const current = snapshot.template.get(value.templateId);
  if (current && !templates.some(({ id }) => id === current.id)) templates.push(current);
  template.replaceChildren(...templates.map(({ id, heads }) => new Option(heads[0].value.name, id)));
  template.value = value.templateId;
  name.value = value.name;
  strength.value = shownDecimal(value.strength);
  unit.value = value.unit;
  threshold.value = value.threshold ?? '';
  qty.value = '';
  for (const field of [template, strength, unit]) field.disabled = linked;
  byId('stock-edit-help').textContent = linked ? t('usedStockLock') : t('stockRecountForEdit');
  byId('stock-edit-error').textContent = '';
  toggleRecount();
  byId('stock-edit-dialog').showModal();
}

function openStockDelete(graph) {
  managingStock = graph;
  byId('stock-to-delete').textContent = stockLabel(graph);
  byId('stock-delete-error').textContent = '';
  byId('stock-delete-dialog').showModal();
}

function initStockManagement() {
  stockEditForm = byId('stock-edit-form');
  stockDeleteForm = byId('stock-delete-form');
  stockEditForm.addEventListener('input', toggleRecount);
  stockEditForm.addEventListener('submit', (event) => {
    event.preventDefault();
    mutate('stock-edit-error', async () => {
      const { id, heads: [old] } = managingStock;
      const [base] = await currentHeads('stock', id, [old.revisionId]);
      if (stockArchived(snapshot.stock.get(id))) throw new Error(t('stockChanged'));
      const { name, threshold, qty } = stockEditForm.elements;
      const spec = editedStockSpec();
      const reconfigured = !sameStockSpec(spec, base.value);
      if (reconfigured && stockWasUsed(id)) throw new Error(t('usedStockLock'));
      if (spec.templateId !== base.value.templateId && !activeTemplates().some(({ id }) => id === spec.templateId)) {
        throw new Error(t('chooseVisibleTemplate'));
      }
      const updated = { ...spec, name: cleanText(name.value, 80),
        threshold: threshold.value.trim() ? pieces(threshold.value) : null,
        kind: reconfigured ? 'reconfigure' : 'edit' };
      if (reconfigured) {
        updated.qty = pieces(qty.value);
        updated.seen = [];
      }
      await saveRevision(newRevision('stock', id, [base.revisionId], updated));
      byId('stock-edit-dialog').close();
    });
  });

  stockDeleteForm.addEventListener('submit', (event) => {
    event.preventDefault();
    mutate('stock-delete-error', async () => {
      const { id, heads } = managingStock;
      const parents = heads.map(({ revisionId }) => revisionId);
      await currentHeads('stock', id, parents);
      const { name, unit, strength, templateId, threshold } = heads[0].value;
      await saveRevision(newRevision('stock', id, parents, { kind: 'archive', name, unit, strength, templateId, threshold }));
      byId('stock-delete-dialog').close();
    });
  });
}
