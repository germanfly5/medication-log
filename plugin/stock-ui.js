function stockChoices(templateId) {
  return [...(snapshot?.stock.values() ?? [])].filter(
    ({ heads }) => heads[0].value.templateId === templateId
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
  const choices = stockChoices(value.templateId);
  if (!select.value || panel.hidden) return null;
  const automatic = select.value === 'auto';
  const old = panel === byId('edit-stock') ? editing?.base.value.stock : null;
  const autoGraph = old?.automatic ? choices.find(({ id }) => id === old.id) : choices.length === 1 && choices[0];
  const graph = automatic
    ? autoGraph && autoGraph.heads[0].value.unit === value.unit && autoGraph
    : choices.find(({ id }) => id === select.value);
  if (!graph || graph.heads.length !== 1) {
    if (automatic) return null;
    throw new Error(t('stockConflictError'));
  }
  const { anchor } = stockState(snapshot, graph);
  const qty = automatic ? autoPieces(value.amount, graph.heads[0].value.strength) : pieces(qtyInput.value, true);
  if (!qty) {
    if (old?.automatic) throw new Error(t('noWholeDeduction'));
    return null;
  }
  // Preserve the original causal link when correcting an already assigned intake.
  return { id: graph.id, anchor: old?.id === graph.id ? old.anchor : anchor.revisionId, qty, automatic };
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
  if (panel.hidden) return;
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
    const { anchor, balance, disputed } = stockState(snapshot, graph);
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
  const choices = stockChoices(value?.templateId);
  panel.dataset.choices = choices.map(stockLabel).join('\n');
  const old = value?.stock;
  panel.hidden = !choices.length;
  select.replaceChildren(new Option(t('noDeduction'), ''),
    ...(!editingIntake || old?.automatic ? [new Option(t('automaticDeduction'), 'auto')] : []),
    ...choices.map((graph) => new Option(stockLabel(graph), graph.id)));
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
    heads.some(({ value }) => !last || value.when.instant >= last.when.instant));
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
  return shownDate(time.date) + ' · ' + time.time + ' · ' + (kind === 'count' ? t('countedPrefix') + qty + t('piecesSuffix')
    : kind === 'refill' ? t('refilledPrefix') + qty + t('piecesSuffix')
    : threshold === null ? t('lowStockOff') : t('warnBelowPrefix') + threshold + t('piecesSuffix'));
}

function stockCard(graph) {
  const card = element('li');
  const { value } = graph.heads[0];
  const { balance, disputed } = stockState(snapshot, graph);
  const name = snapshot.template.get(value.templateId)?.heads[0].value.name ?? t('template');
  card.append(element('strong', name + ' · ' + stockLabel(graph)),
    element('p', !readySnapshot() || disputed ? t('reconcileStock')
      : t('stockBalancePrefix') + balance + t('piecesSuffix') + (balance < 0n ? t('checkStockSuffix') : '')));
  const form = element('form');
  const select = element('select');
  select.append(new Option(t('recount'), 'count'), new Option(t('refill'), 'refill'),
    new Option(t('configureWarning'), 'settings'));
  const field = element('label', t('stockAction'));
  field.append(select);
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
  form.append(field, quantity, save);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    mutate('stock-error', async () => {
      const kind = select.value;
      if (kind !== 'count' && graph.heads.length > 1) throw new Error(t('concurrentStockError'));
      const parents = graph.heads.map(({ revisionId }) => revisionId);
      await currentHeads('stock', graph.id, parents);
      const { name, unit, strength, templateId } = value;
      const sameThreshold = graph.heads.every((head) => head.value.threshold === value.threshold);
      const threshold = kind === 'settings'
        ? (number.value.trim() ? pieces(number.value) : null) : sameThreshold ? value.threshold : null;
      const change = { kind, name, unit, strength, templateId, threshold };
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
  if (value.threshold !== null && graph.heads.length === 1) {
    card.append(element('p', t('warningBelowPrefix') + value.threshold + t('piecesPeriod')));
  }
  if (graph.heads.length > 1) {
    card.append(element('p', t('concurrentStockHelp')));
  }
  card.append(form, detail);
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
  byId('stock-list').replaceChildren(...[...(snapshot?.stock.values() ?? [])].map(stockCard));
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
}
