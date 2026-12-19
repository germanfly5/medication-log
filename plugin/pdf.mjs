// Compact, offline PDF writer. All report content is provided by the filtered export plan.
function reportPdfObjects() {
  const encoder = new TextEncoder();
  const objects = [null];
  return {
    reserve() { return objects.push(null) - 1; },
    put(id, ...parts) { objects[id] = parts.map((part) => typeof part === 'string' ? encoder.encode(part) : part); },
    stream(id, content, attributes = '') {
      const bytes = typeof content === 'string' ? encoder.encode(content) : content;
      this.put(id, '<< /Length ' + bytes.length + ' ' + attributes + ' >>\nstream\n', bytes, '\nendstream');
    },
    finish(root) {
      const chunks = [encoder.encode('%PDF-1.7\n'), new Uint8Array([37, 226, 227, 207, 211, 10])];
      let size = chunks[0].length + chunks[1].length;
      const xref = ['0000000000 65535 f \n'];
      for (const [id, parts] of objects.entries()) {
        if (!id) continue;
        xref.push(String(size).padStart(10, '0') + ' 00000 n \n');
        const header = encoder.encode(id + ' 0 obj\n');
        const end = encoder.encode('\nendobj\n');
        chunks.push(header, ...parts, end);
        size += header.length + parts.reduce((sum, part) => sum + part.length, 0) + end.length;
      }
      chunks.push(encoder.encode('xref\n0 ' + objects.length + '\n' + xref.join('') +
        'trailer\n<< /Size ' + objects.length + ' /Root ' + root + ' 0 R >>\nstartxref\n' + size + '\n%%EOF\n'));
      return new Blob(chunks, { type: 'application/pdf' });
    },
  };
}

const reportWinAnsi = new Map([...new TextDecoder('windows-1252')
  .decode(Uint8Array.from({ length: 224 }, (_, index) => index + 32))]
  .map((symbol, index) => [symbol, index + 32]));
const reportHex = (value, width) => value.toString(16).padStart(width, '0');

function makeReportPdf(rows, start, end) {
  const pdf = reportPdfObjects();
  const root = pdf.reserve();
  const tree = pdf.reserve();
  const font = pdf.reserve();
  pdf.put(root, '<< /Type /Catalog /Pages ' + tree + ' 0 R >>');
  pdf.put(font, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');

  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  const segmenter = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(locale(), { granularity: 'grapheme' }) : null;
  const width = 595.28;
  const height = 841.89;
  const margin = 40;
  const size = 11;
  const leading = 16;
  const ink = '0.10 0.13 0.19';
  const muted = '0.26 0.30 0.37';
  const columns = [
    { x: margin, width: 147, title: t('dateTime') },
    { x: 203, width: 185, title: t('medication') },
    { x: 404, width: 151, title: t('amountAndUnit') },
  ];

  const pageIds = [];
  const glyphImages = new Map();
  let commands;
  let images;
  let cursor;

  function text(value, x, y, fontSize = size, color = ink) {
    const bytes = [...value].map((symbol) => reportHex(reportWinAnsi.get(symbol), 2)).join('');
    commands.push(color + ' rg BT /F1 ' + fontSize + ' Tf ' + x + ' ' + y + ' Td <' + bytes + '> Tj ET');
  }

  function startPage() {
    commands = [];
    images = new Set();
    cursor = height - 147;
    text(t('title'), margin, height - 51, 21);
    text(reportDate(start) + t('rangeSeparator') + reportDate(end) + '  ·  ' + reportEntryCount(rows.length),
      margin, height - 73, 11, muted);
    text(t('recordedOffset'), margin, height - 91, 9, muted);
    text(t('pagePrefix') + (pageIds.length + 1), margin, 32, 10, muted);
    commands.push('0.93 0.95 0.98 rg 34 ' + (height - 128) + ' ' + (width - 68) + ' 23 re f');
    for (const col of columns) text(col.title, col.x, height - 120, 10, muted);
  }

  function finishPage() {
    const page = pdf.reserve();
    const content = pdf.reserve();
    pageIds.push(page);
    const xObjects = [...images].map((id) => '/I' + id + ' ' + id + ' 0 R').join(' ');
    pdf.stream(content, commands.join('\n'));
    pdf.put(page, '<< /Type /Page /Parent ' + tree + ' 0 R /MediaBox [0 0 ' + width + ' ' + height +
      '] /Resources << /Font << /F1 ' + font + ' 0 R >> /XObject << ' + xObjects +
      ' >> >> /Contents ' + content + ' 0 R >>');
  }

  function wrap(value, maxWidth) {
    const raster = [...value].some((symbol) => !reportWinAnsi.has(symbol));
    context.font = size + 'px ' + (raster ? 'sans-serif' : 'Arial, sans-serif');
    const graphemes = segmenter
      ? Array.from(segmenter.segment(value), ({ segment }) => segment)
      : Array.from(value);
    const lines = [];
    let buffer = '';
    for (const grapheme of graphemes) {
      if (buffer && context.measureText(buffer + grapheme).width > maxWidth - 5) {
        const space = buffer.lastIndexOf(' ');
        lines.push(space > 0 ? buffer.slice(0, space) : buffer);
        buffer = space > 0 ? buffer.slice(space + 1) : '';
      }
      buffer += grapheme;
    }
    if (buffer) lines.push(buffer);
    return lines.map((value) => ({ value: value.trim(), raster }));
  }

  function drawLine({ value, raster }, x, y, maxWidth) {
    if (!value) return;
    if (!raster || [...value].every((symbol) => reportWinAnsi.has(symbol))) {
      text(value, x, y);
      return;
    }
    // Browser fonts cover device-specific Unicode. ActualText keeps the original string selectable.
    const key = maxWidth + ':' + value;
    if (!glyphImages.has(key)) {
      const scale = 3;
      canvas.width = maxWidth * scale;
      canvas.height = 20 * scale;
      context.scale(scale, scale);
      context.fillStyle = '#fff';
      context.fillRect(0, 0, maxWidth, 20);
      context.font = size + 'px sans-serif';
      context.fillStyle = '#1a2130';
      context.fillText(value, 0, 14, maxWidth);
      const data = canvas.toDataURL('image/jpeg', .94).split(',')[1];
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const image = pdf.reserve();
      pdf.stream(image, bytes, '/Type /XObject /Subtype /Image /Width ' + canvas.width +
        ' /Height ' + canvas.height + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode');
      glyphImages.set(key, image);
    }
    const image = glyphImages.get(key);
    images.add(image);
    const actual = value.split('').map((ch) => reportHex(ch.charCodeAt(0), 4)).join('');
    commands.push('q ' + maxWidth + ' 0 0 20 ' + x + ' ' + (y - 6) + ' cm /I' + image + ' Do Q');
    commands.push('/Span << /ActualText <FEFF' + actual + '> >> BDC BT /F1 ' + size +
      ' Tf 3 Tr ' + x + ' ' + y + ' Td <78> Tj 0 Tr ET EMC');
  }

  startPage();
  for (const row of rows) {
    const cells = reportCells(row).map((cell, i) => cell.flatMap((value) => wrap(value, columns[i].width)));
    const rowHeight = Math.max(...cells.map((cell) => cell.length)) * leading + 12;
    if (cursor - rowHeight < 49) {
      finishPage();
      startPage();
    }
    for (const [index, cell] of cells.entries()) {
      const column = columns[index];
      cell.forEach((entry, j) => drawLine(entry, column.x, cursor - j * leading, column.width));
    }
    cursor -= rowHeight;
    const rule = cursor + 18;
    commands.push('0.82 0.86 0.90 RG 0.6 w ' + margin + ' ' + rule + ' m ' +
      (width - margin) + ' ' + rule + ' l S');
  }
  finishPage();
  pdf.put(tree, '<< /Type /Pages /Count ' + pageIds.length + ' /Kids [' +
    pageIds.map((id) => id + ' 0 R').join(' ') + '] >>');
  return pdf.finish(root);
}

function reportDate(date) {
  return shownDate(date);
}

function reportCells({ when, name, amount, unit }) {
  return [[reportDate(when.date) + ' · ' + when.time, offsetLabel(when.offsetSeconds)],
    [name], [shownDecimal(amount) + ' ' + unit]];
}

function reportEntryCount(count) {
  return count === 1 ? t('reportSingleEntry') : count + t('entriesSuffix');
}
