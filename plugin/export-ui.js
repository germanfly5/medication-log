const exportSelection = new Set();
let exportUrl = '';
let exportGeneration = 0;

function exportMode() {
  // Android Chromium and the native WebView share platform indicators. Neither
  // download permission nor a JavaScript print function confirms a native save.
  const platform = navigator.userAgentData?.platform;
  if (platform === 'Android' || /\bAndroid\b/i.test(navigator.userAgent)) return 'preview';
  if (allowsFrameFeature('allow-downloads')) return 'download';
  return canPrintReport() ? 'print' : 'preview';
}

function invalidateExport() {
  exportGeneration++;
  if (exportUrl) URL.revokeObjectURL(exportUrl);
  exportUrl = '';
  const download = byId('export-download');
  download.hidden = true;
  download.removeAttribute('href');
  byId('export-print').hidden = true;
  byId('export-feedback').textContent = '';
  byId('print-report').replaceChildren();
  const preview = byId('export-report');
  preview.hidden = true;
  byId('export-report-range').textContent = '';
  byId('export-report-rows').replaceChildren();
}

function exportOptions() {
  const from = byId('export-from').value;
  const to = byId('export-to').value;
  const choices = snapshot ? exportTemplates(snapshot) : [];
  const selected = choices.filter(({ id }) => exportSelection.has(id));
  return { from, to, choices, selected };
}

function renderExportPreview() {
  const { from, to, selected } = exportOptions();
  const summary = byId('export-selection');
  const preview = byId('export-preview');
  const prepare = byId('export-prepare');
  prepare.disabled = true;
  summary.textContent = selected.length && validDay(from) && validDay(to) && from <= to
    ? reportDate(from) + t('rangeSeparator') + reportDate(to) + ' · ' +
      selected.map(({ name, unit }) => name + ' (' + unit + ')').join(', ')
    : '';
  try {
    if (pending || busy) throw new Error(t('pendingChange'));
    const { rows, conflicts } = exportEntries(snapshot, new Set(selected.map(({ id }) => id)), from, to);
    preview.textContent = (rows.length === 1 ? t('confirmedIntake') : rows.length + t('confirmedIntakesSuffix')) +
      (conflicts ? ' · ' + conflicts + t('exportConflictsSuffix') :
        (rows.length ? '' : t('exportEmptySuffix')));
    prepare.disabled = !rows.length || !!conflicts;
    return { from, to, rows, conflicts };
  } catch (error) {
    preview.textContent = error.message;
    return null;
  }
}

function renderExport() {
  const { choices } = exportOptions();
  const choiceList = byId('export-choices');
  const counts = new Map();
  for (const choice of choices) {
    const label = choice.name + ' · ' + choice.unit;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  choiceList.replaceChildren(...choices.map(({ id, name, unit, archived }) => {
    const label = element('label', undefined, 'confirmation');
    const checkbox = element('input');
    checkbox.type = 'checkbox';
    checkbox.checked = exportSelection.has(id);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) exportSelection.add(id);
      else exportSelection.delete(id);
      invalidateExport();
      renderExportPreview();
    });
    const text = name + ' · ' + unit;
    label.append(checkbox, element('span', text + (counts.get(text) > 1 ? ' · ' + id.slice(0, 8) : '') +
      (archived ? t('archivedSuffix') : '')));
    return label;
  }));
  renderExportPreview();
}

function preparePrintView(rows, from, to) {
  const article = byId('print-report');
  const table = element('table');
  const thead = table.createTHead();
  const headings = thead.insertRow();
  for (const title of [t('dateTime'), t('medication'), t('amountAndUnit')]) {
    const header = element('th', title);
    header.scope = 'col';
    headings.append(header);
  }
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    for (const lines of reportCells(row)) {
      const cell = tr.insertCell();
      for (const value of lines) cell.append(element('div', value));
    }
  }
  article.replaceChildren(element('h1', t('title')),
    element('p', reportDate(from) + t('rangeSeparator') + reportDate(to) + ' · ' + reportEntryCount(rows.length)), table);
}

function showLocalReport({ rows, from, to }) {
  byId('export-report-range').textContent = reportDate(from) + t('rangeSeparator') + reportDate(to);
  const items = document.createDocumentFragment();
  for (const row of rows) {
    const [[localTime, offset], [name], [quantity]] = reportCells(row);
    const item = element('li');
    const time = element('time', localTime + ' · ' + offset, 'export-row-time');
    time.dateTime = row.when.instant;
    item.append(time, element('strong', name), element('span', quantity));
    items.append(item);
  }
  byId('export-report-rows').replaceChildren(items);
  byId('export-report').hidden = false;
  byId('export-report-heading').focus();
}

function allowsFrameFeature(permission) {
  if (window.top === window) return true;
  try {
    const frame = window.frameElement;
    return !!frame && (!frame.hasAttribute('sandbox') || frame.sandbox.contains(permission));
  } catch {
    return false;
  }
}

function canPrintReport() {
  return typeof window.print === 'function' && allowsFrameFeature('allow-modals');
}

function localizeExport() {
  byId('export-download').download = t('pdfFilename');
  if (exportMode() === 'preview') {
    byId('export-heading').textContent = t('exportPreview');
    byId('export-prepare').textContent = t('showPreview');
    byId('export-desktop-path').hidden = false;
    byId('export-file-note').hidden = true;
  }
}

function initExport() {
  const mode = exportMode();
  const today = localClock().date;
  byId('export-from').value = today.slice(0, 8) + '01';
  byId('export-to').value = today;
  for (const id of ['export-from', 'export-to']) {
    byId(id).addEventListener('input', () => {
      invalidateExport();
      renderExportPreview();
    });
  }
  byId('export-prepare').addEventListener('click', async () => {
    const report = renderExportPreview();
    if (!report?.rows.length || report.conflicts) return;
    invalidateExport();
    if (mode === 'preview') {
      showLocalReport(report);
      return;
    }
    const generation = exportGeneration;
    const feedback = byId('export-feedback');
    try {
      preparePrintView(report.rows, report.from, report.to);
      byId('export-print').hidden = !canPrintReport();
      if (mode === 'print') {
        feedback.textContent = t('printFallback');
        return;
      }
      feedback.textContent = t('creatingPdf');
      const blob = await makeReportPdf(report.rows, report.from, report.to);
      if (generation !== exportGeneration) return;
      exportUrl = URL.createObjectURL(blob);
      const download = byId('export-download');
      download.href = exportUrl;
      download.hidden = false;
      feedback.textContent = t('pdfReady');
    } catch {
      if (generation === exportGeneration) {
        feedback.textContent = canPrintReport() ? t('pdfFailedPrint')
          : t('pdfFailed');
      }
    }
  });
  byId('export-download').addEventListener('click', (event) => {
    if (busy || pending || !exportUrl) event.preventDefault();
  });
  byId('export-print').addEventListener('click', () => {
    if (!busy && !pending && byId('print-report').childElementCount) window.print();
  });
  window.addEventListener('pagehide', invalidateExport);
}
