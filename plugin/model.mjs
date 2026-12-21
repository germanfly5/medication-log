import { locale, t } from './i18n.mjs';

export const PREFIX = 'log:v1:';
const ID = /^[0-9a-f]{32}$/;
const REVISION_KEY = /^log:v1:(template|intake|stock):([0-9a-f]{32}):([0-9a-f]{32})$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const ZONE = /^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)*$/;
const FORMATTERS = new Map();
export const MIN_DAY = '1970-01-01';
export const MAX_DAY = '9999-12-31';
const FRACTION_DIGITS = 64;

export function cleanText(input, limit) {
  const value = input.trim().normalize('NFC');
  if (!value || value.length > limit || /[\u0000-\u001f\u007f-\u009f]/u.test(value)) {
    throw new Error(t('invalidNameOrUnit'));
  }
  return value;
}

export function decimal(input) {
  const value = input.trim();
  if (value.length > FRACTION_DIGITS + 1 || !/^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(value)) {
    throw new Error(t('invalidDecimal'));
  }
  const [whole, fraction = ''] = value.replace(',', '.').split('.');
  if (BigInt(whole + fraction) === 0n) {
    throw new Error(t('nonpositiveAmount'));
  }
  const tail = fraction.replace(/0+$/, '');
  return BigInt(whole || '0').toString() + (tail ? '.' + tail : '');
}

function formatter(zone) {
  if (typeof zone !== 'string' || zone.length > 100 || !ZONE.test(zone)) {
    throw new Error(t('invalidZone'));
  }
  if (!FORMATTERS.has(zone)) {
    FORMATTERS.set(zone, new Intl.DateTimeFormat('en-GB', {
      timeZone: zone, calendar: 'iso8601', numberingSystem: 'latn', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }));
  }
  return FORMATTERS.get(zone);
}

function clockParts(instant, zone) {
  const parts = Object.fromEntries(formatter(zone).formatToParts(instant)
    .filter(({ type }) => type !== 'literal').map(({ type, value }) => [type, value]));
  return {
    date: parts.year.padStart(4, '0') + '-' + parts.month + '-' + parts.day,
    time: parts.hour + ':' + parts.minute,
    second: parts.second,
  };
}

export function localClock(instant = new Date(), zone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  const { date, time, second } = clockParts(instant, zone);
  const offsetSeconds = (Date.parse(date + 'T' + time + ':' + second + 'Z') -
    Math.floor(+instant / 1000) * 1000) / 1000;
  return { date, time, zone, offsetSeconds };
}

function midnight(date) {
  return new Date(date + 'T00:00:00Z');
}

export function dayShift(date, delta) {
  const day = midnight(date);
  day.setUTCDate(day.getUTCDate() + delta);
  return day > midnight(MAX_DAY) ? MAX_DAY : day.toISOString().slice(0, 10);
}

export function validDay(date) {
  if (typeof date !== 'string' || !DATE.test(date) || date < MIN_DAY) return false;
  const parsed = midnight(date);
  return !Number.isNaN(+parsed) && parsed.toISOString().slice(0, 10) === date;
}

export function mondayIndex(date) {
  return (midnight(date).getUTCDay() + 6) % 7;
}

function monthRange(date, shift = 0) {
  const anchor = midnight(date);
  const year = anchor.getUTCFullYear();
  const month = anchor.getUTCMonth() + shift;
  return {
    start: new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10),
    end: new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10),
  };
}

export function comparisonRanges(date, mode) {
  if (mode === 'month') return { current: monthRange(date), previous: monthRange(date, -1) };
  const start = dayShift(date, -mondayIndex(date));
  return {
    current: { start, end: dayShift(start, 6) },
    previous: { start: dayShift(start, -7), end: dayShift(start, -1) },
  };
}

export function comparableRanges(date, mode, today) {
  const ranges = comparisonRanges(date, mode);
  const { current, previous } = ranges;
  if (today < current.start || today > current.end) return { ...ranges, capped: false };
  const elapsed = (midnight(today) - midnight(current.start)) / 86400000;
  const previousLength = (midnight(previous.end) - midnight(previous.start)) / 86400000;
  const offset = Math.min(elapsed, previousLength);
  return {
    current: { ...current, end: dayShift(current.start, offset) },
    previous: { ...previous, end: dayShift(previous.start, offset) },
    capped: elapsed > previousLength,
  };
}

export function exportTemplates(snapshot) {
  const choices = new Map();
  for (const { heads } of snapshot.intake.values()) {
    for (const { value } of heads) {
      if (!value.deleted) choices.set(value.templateId, { name: value.name, unit: value.unit });
    }
  }
  for (const [id, { heads }] of snapshot.template) {
    if (heads.length !== 1) continue;
    const { name, unit, hidden } = heads[0].value;
    if (!hidden || choices.has(id)) choices.set(id, { name, unit, archived: hidden });
  }
  return [...choices].map(([id, choice]) => ({ id, ...choice }))
    .sort((a, b) => a.name.localeCompare(b.name, locale()) || a.unit.localeCompare(b.unit, locale()) ||
      a.id.localeCompare(b.id));
}

export function exportEntries(snapshot, selected, start, end) {
  if (!snapshot || snapshot.incomplete || snapshot.unreadable) {
    throw new Error(t('reloadIncomplete'));
  }
  if (!selected.size || !validDay(start) || !validDay(end) || start > end) {
    throw new Error(t('exportInvalidSelection'));
  }
  const rows = [];
  let conflicts = 0;
  for (const { heads } of snapshot.intake.values()) {
    const matches = heads.filter(({ value }) => selected.has(value.templateId) &&
      value.when.date >= start && value.when.date <= end);
    if (!matches.length) continue;
    if (heads.length > 1) conflicts++;
    else if (!matches[0].value.deleted) {
      const { effectWindow, ...row } = matches[0].value;
      rows.push(row);
    }
  }
  rows.sort((a, b) => Date.parse(a.when.instant) - Date.parse(b.when.instant) ||
    a.name.localeCompare(b.name, locale()));
  return { rows, conflicts };
}

export function shiftPeriod(date, mode, direction) {
  const { current, previous } = comparisonRanges(date, mode);
  if (direction < 0) return previous.start < MIN_DAY ? MIN_DAY : previous.start;
  return dayShift(current.end, 1);
}

export function calendarDays(date) {
  const { start, end } = monthRange(date);
  const leading = mondayIndex(start);
  const days = Number(end.slice(-2));
  const cells = Math.ceil((leading + days) / 7) * 7;
  return Array.from({ length: cells }, (_, index) => {
    const offset = index - leading;
    return offset < 0 || offset >= days ? null : dayShift(start, offset);
  });
}

export function dailyActivity(intakes) {
  const days = new Map();
  for (const { heads } of intakes) {
    if (heads.length === 1 && heads[0].value.deleted) continue;
    const dates = new Set(heads.map(({ value }) => value.when.date));
    for (const date of dates) {
      if (!days.has(date)) days.set(date, { confirmed: 0, conflicts: 0 });
      const day = days.get(date);
      if (heads.length === 1) day.confirmed++;
      else day.conflicts++;
    }
  }
  return days;
}

function scaledAmount(amount) {
  const [whole, fraction = ''] = amount.split('.');
  return BigInt(whole + fraction.padEnd(FRACTION_DIGITS, '0'));
}

function formatScaled(value, signed = false) {
  const magnitude = (value < 0n ? -value : value).toString().padStart(FRACTION_DIGITS + 1, '0');
  const fraction = magnitude.slice(-FRACTION_DIGITS).replace(/0+$/, '');
  const sign = value < 0n ? '−' : (signed && value > 0n ? '+' : '');
  return sign + magnitude.slice(0, -FRACTION_DIGITS) + (fraction ? ',' + fraction : '');
}

export function summarizePeriods(snapshot, ranges) {
  const series = new Map();
  for (const { heads } of snapshot.intake.values()) {
    if (heads.length === 1 && heads[0].value.deleted) continue;
    const { name, templateId, unit } = heads[0].value;
    const key = templateId + ':' + unit;
    for (const [period, { start, end }] of Object.entries(ranges)) {
      if (!heads.some(({ value }) => value.when.date >= start && value.when.date <= end)) continue;
      if (!series.has(key)) series.set(key, {
        templateId, unit, name,
        current: { amount: 0n, conflicts: 0 }, previous: { amount: 0n, conflicts: 0 },
      });
      const row = series.get(key);
      // Deterministic fallback if the template is unavailable or has an unresolved rename.
      if (name < row.name) row.name = name;
      const tally = row[period];
      if (heads.length === 1) tally.amount += scaledAmount(heads[0].value.amount);
      else tally.conflicts++;
    }
  }
  return [...series.values()].map(({ templateId, unit, name, current, previous }) => {
    const template = snapshot.template.get(templateId);
    const currentTemplate = template?.heads.length === 1 ? template.heads[0].value : null;
    return {
      templateId, unit, name: currentTemplate?.unit === unit ? currentTemplate.name : name,
      current: formatScaled(current.amount), previous: formatScaled(previous.amount),
      currentConflicts: current.conflicts, previousConflicts: previous.conflicts,
      delta: current.conflicts || previous.conflicts ? null : formatScaled(current.amount - previous.amount, true),
    };
  }).sort((a, b) => a.name.localeCompare(b.name, locale()) || a.unit.localeCompare(b.unit, locale()) ||
    a.templateId.localeCompare(b.templateId));
}

export function timeChoices(date, time, zone) {
  if (!validDay(date) || typeof time !== 'string' || !TIME.test(time)) return [];
  const wall = Date.parse(date + 'T' + time + ':00Z');
  // Gather offsets on both sides of a possible clock change, then round-trip each candidate.
  const offsets = new Set();
  for (let hour = -36; hour <= 36; hour += 6) {
    offsets.add(localClock(new Date(wall + hour * 3_600_000), zone).offsetSeconds);
  }
  return [...offsets].map((offsetSeconds) => {
    const instant = new Date(wall - offsetSeconds * 1000);
    const parts = clockParts(instant, zone);
    if (parts.date !== date || parts.time !== time || parts.second !== '00') return null;
    return { date, time, zone, offsetSeconds, instant: instant.toISOString() };
  }).filter(Boolean).sort((a, b) => a.instant.localeCompare(b.instant));
}

export function offsetLabel(value) {
  const seconds = Math.abs(value);
  const hour = String(Math.floor(seconds / 3600)).padStart(2, '0');
  const minute = String(Math.floor(seconds / 60) % 60).padStart(2, '0');
  const second = String(seconds % 60).padStart(2, '0');
  return 'UTC' + (value < 0 ? '−' : '+') + hour + ':' + minute + (seconds % 60 ? ':' + second : '');
}

function iso(value) {
  return typeof value === 'string' && new Date(value).toISOString() === value;
}

function validWhen(when) {
  if (!when || !validDay(when.date) || typeof when.time !== 'string' || !TIME.test(when.time) ||
      !iso(when.instant) ||
      typeof when.zone !== 'string' || when.zone.length > 100 || !ZONE.test(when.zone) ||
      !Number.isInteger(when.offsetSeconds) || Math.abs(when.offsetSeconds) >= 86400) return false;
  // Imported records keep the originally captured offset, including after a tzdata update.
  const wall = Date.parse(when.date + 'T' + when.time + ':00Z');
  return Date.parse(when.instant) + when.offsetSeconds * 1000 === wall;
}

export function randomId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}

export function revisionKey({ type, entityId, revisionId }) {
  return PREFIX + type + ':' + entityId + ':' + revisionId;
}

const MAX_EFFECT_MINUTES = 525600;
const validMinutes = (value, min) => Number.isSafeInteger(value) && value >= min && value <= MAX_EFFECT_MINUTES;

function validEffectWindow(value) {
  return value && validMinutes(value.delay, 0) && validMinutes(value.duration, 1);
}

export function readEffectWindow(delay, duration) {
  if (!delay.trim() && !duration.trim()) return undefined;
  const window = { delay: Number(delay), duration: Number(duration) };
  if (!/^\d+$/.test(delay.trim()) || !/^\d+$/.test(duration.trim()) || !validEffectWindow(window)) {
    throw new Error(t('invalidEffect'));
  }
  return window;
}

export function effectTimes(when, { delay, duration }) {
  const instant = Date.parse(when.instant);
  return [delay, delay + duration].map((minutes) => {
    const point = instant + minutes * 60000;
    try {
      return localClock(new Date(point), when.zone);
    } catch {
      // An imported zone may be unavailable in this device's time-zone data.
      return { ...localClock(new Date(point + when.offsetSeconds * 1000), 'UTC'), offsetSeconds: when.offsetSeconds };
    }
  });
}

function revisionSchema(type, value) {
  if (type === 'stock') return ['edit', 'reconfigure', 'archive'].includes(value?.kind) ? 3 : 2;
  if (value?.effectWindow !== undefined) return 4;
  if (type === 'intake' && value?.note !== undefined) return 3;
  return value?.stock ? 2 : 1;
}

export function newRevision(type, entityId, parents, value) {
  return {
    schema: revisionSchema(type, value), type, entityId, revisionId: randomId(), parents: [...parents].sort(),
    revisedAt: new Date().toISOString(), value,
  };
}

export function deletionValue({ templateId, name, unit, when }) {
  // Leave out amount so older readers flag the revision as unreadable and block writes.
  return { templateId, name, unit, when, deleted: true };
}

function validId(value) {
  return typeof value === 'string' && ID.test(value);
}

export function decodeRevision(key, data) {
  try {
    if (typeof key !== 'string' || !REVISION_KEY.test(key) || typeof data !== 'string') return null;
    const rev = JSON.parse(data);
    if (!rev || rev.schema !== revisionSchema(rev.type, rev.value) || !validId(rev.entityId) || !validId(rev.revisionId) ||
        !['template', 'intake', 'stock'].includes(rev.type) || revisionKey(rev) !== key ||
        !Array.isArray(rev.parents) || new Set(rev.parents).size !== rev.parents.length ||
        !rev.parents.every((id) => validId(id) && id !== rev.revisionId) || !iso(rev.revisedAt)) {
      return null;
    }
    const value = rev.value;
    if (rev.type === 'stock') return validStockRevision(rev) ? rev : null;
    if (typeof value?.name !== 'string' || cleanText(value.name, 80) !== value.name ||
        typeof value.unit !== 'string' || cleanText(value.unit, 32) !== value.unit) {
      return null;
    }
    if (value.effectWindow !== undefined && !validEffectWindow(value.effectWindow)) return null;
    if (rev.type === 'template') {
      return typeof value.hidden === 'boolean' ? rev : null;
    }
    if (!validId(value.templateId) || !validWhen(value.when) ||
        (value.stock !== undefined && !validAllocation(value.stock))) return null;
    if (value.note !== undefined && (!rev.parents.length || typeof value.note !== 'string' ||
        noteText(value.note) !== value.note || !value.note)) return null;
    if (value.deleted === true) {
      return rev.parents.length && !value.stock && value.note === undefined &&
        value.effectWindow === undefined && !Object.hasOwn(value, 'amount') ? rev : null;
    }
    return value.deleted === undefined && typeof value.amount === 'string' &&
      decimal(value.amount) === value.amount ? rev : null;
  } catch {
    return null;
  }
}

function noteText(value) {
  const note = value.trim();
  if (note.length > 500) throw new Error(t('noteTooLong'));
  return note;
}

function sameStockSpec(a, b) {
  return ['templateId', 'unit', 'strength'].every((key) => a[key] === b[key]);
}

function stockCount(value) {
  return value.kind === 'count' || value.kind === 'reconfigure';
}

function stockArchived(graph) {
  return graph.revisions.some(({ value }) => value.kind === 'archive');
}

function revisionGraph(revisions) {
  const roots = revisions.filter(({ parents }) => !parents.length);
  if (roots.length !== 1) return null;
  const [root] = roots;
  const indexed = new Map(revisions.map((rev) => [rev.revisionId, rev]));
  const heads = new Set(indexed.keys());
  const children = new Map();
  const remaining = new Map();
  for (const rev of revisions) {
    if ((rev.type !== 'stock' && rev.value.unit !== root.value.unit) ||
        (rev.type === 'intake' && (rev.value.templateId !== root.value.templateId ||
          rev.value.name !== root.value.name))) return null;
    remaining.set(rev.revisionId, rev.parents.length);
    for (const parent of rev.parents) {
      const previous = indexed.get(parent);
      if (!previous) return null;
      if (rev.type === 'stock' && !['reconfigure', 'archive'].includes(rev.value.kind) &&
          (!sameStockSpec(rev.value, previous.value) ||
            (!['edit', 'count', 'archive'].includes(rev.value.kind) &&
              rev.value.name !== previous.value.name))) return null;
      heads.delete(parent);
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(rev.revisionId);
    }
  }

  const ready = [root.revisionId];
  let visited = 0;
  while (ready.length) {
    const id = ready.pop();
    visited++;
    for (const child of children.get(id) ?? []) {
      const left = remaining.get(child) - 1;
      remaining.set(child, left);
      if (left === 0) ready.push(child);
    }
  }
  if (visited !== revisions.length) return null;

  const byTime = (a, b) => b.revisedAt.localeCompare(a.revisedAt) ||
    a.revisionId.localeCompare(b.revisionId);
  return {
    id: root.entityId, heads: [...heads].map((id) => indexed.get(id)).sort(byTime),
    revisions: [...revisions].sort(byTime),
  };
}

export function makeSnapshot(revisions) {
  const records = { template: new Map(), intake: new Map(), stock: new Map() };
  for (const revision of revisions) {
    const entities = records[revision.type];
    if (!entities.has(revision.entityId)) entities.set(revision.entityId, []);
    entities.get(revision.entityId).push(revision);
  }
  const snapshot = { template: new Map(), intake: new Map(), stock: new Map(), incomplete: 0 };
  for (const type of Object.keys(records)) {
    for (const [id, versions] of records[type]) {
      const graph = revisionGraph(versions);
      if (graph) snapshot[type].set(id, graph);
      else snapshot.incomplete++;
    }
  }
  const anchors = new Map();
  for (const graph of snapshot.stock.values()) {
    for (const rev of graph.revisions) {
      if (stockCount(rev.value)) anchors.set(rev.revisionId, rev);
    }
  }
  for (const graph of snapshot.intake.values()) {
    if (graph.revisions.some(({ value }) => {
      if (!value.stock) return false;
      const anchor = anchors.get(value.stock.anchor);
      return !anchor || anchor.entityId !== value.stock.id || anchor.value.templateId !== value.templateId;
    })) snapshot.incomplete++;
  }
  return snapshot;
}

export async function loadSnapshot(api) {
  const keys = await api.listSyncedDataKeys(PREFIX);
  if (!Array.isArray(keys) || keys.some((key) => typeof key !== 'string')) {
    throw new Error(t('invalidKeys'));
  }
  const uniqueKeys = [...new Set(keys.filter((key) => key.startsWith(PREFIX)))];
  const readable = [];
  for (let start = 0; start < uniqueKeys.length; start += 32) {
    const revisions = await Promise.all(uniqueKeys.slice(start, start + 32).map(async (key) =>
      decodeRevision(key, await api.loadSyncedData(key))
    ));
    readable.push(...revisions.filter(Boolean));
  }
  return { ...makeSnapshot(readable), unreadable: uniqueKeys.length - readable.length };
}
// Stock and allocated intakes use immutable, independently synced revisions.
function pieces(input, positive = false) {
  const raw = input.trim();
  if (!/^\d{1,15}$/.test(raw) || (positive && BigInt(raw) === 0n)) {
    throw new Error(positive ? t('positivePieces') : t('nonnegativePieces'));
  }
  return BigInt(raw).toString();
}

function validAllocation(value) {
  return validId(value?.id) && validId(value.anchor) &&
    pieces(value.qty, true) === value.qty && typeof value.automatic === 'boolean';
}

function validStockRevision({ value, parents }) {
  const { name, strength, templateId, unit, kind, qty, seen, threshold } = value;
  if (!validId(templateId) || cleanText(name, 80) !== name || cleanText(unit, 32) !== unit ||
      decimal(strength) !== strength || (threshold !== null && pieces(threshold) !== threshold)) return false;
  if (stockCount(value)) {
    return (kind === 'count' || parents.length > 0) && pieces(qty) === qty && Array.isArray(seen) && seen.every(validId) &&
      new Set(seen).size === seen.length;
  }
  if (kind === 'archive') return parents.length > 0 && seen === undefined && qty === undefined;
  return parents.length === 1 && seen === undefined &&
    (kind === 'refill' ? pieces(qty, true) === qty : ['settings', 'edit'].includes(kind) && qty === undefined);
}

function autoPieces(amount, strength) {
  const scaled = scaledAmount(amount);
  const dose = scaledAmount(strength);
  if (scaled % dose !== 0n) return null;
  const qty = (scaled / dose).toString();
  return qty.length <= 15 ? qty : null;
}

function countBoundary(anchor) {
  return Math.floor(Date.parse(anchor.revisedAt) / 60000) * 60000;
}

function usedStock(graph, id) {
  return graph.revisions.some(({ value }) => value.stock?.id === id);
}

function observedIntakeHeads(snapshot, id) {
  return [...snapshot.intake.values()].filter((graph) => usedStock(graph, id))
    .flatMap(({ heads }) => heads.map(({ revisionId }) => revisionId)).sort();
}

function stockState(snapshot, graph) {
  if (stockArchived(graph) || graph.heads.length !== 1) return { disputed: true };
  const indexed = new Map(graph.revisions.map((rev) => [rev.revisionId, rev]));
  let anchor = graph.heads[0];
  let balance = 0n;
  while (!stockCount(anchor.value)) {
    if (anchor.value.kind === 'refill') balance += BigInt(anchor.value.qty);
    anchor = indexed.get(anchor.parents[0]);
  }
  balance += BigInt(anchor.value.qty);
  const seen = new Set(anchor.value.seen);
  let disputed = false;
  for (const intake of snapshot.intake.values()) {
    if (!usedStock(intake, graph.id)) continue;
    if (intake.heads.every(({ revisionId }) => seen.has(revisionId))) continue;
    // A note-only revision never changes the effect of a counted intake.
    const effect = ({ value }) => value.stock?.id === graph.id
      ? JSON.stringify([value.when.instant, value.stock.anchor, value.stock.qty, value.stock.automatic,
        value.stock.automatic ? value.amount : null]) : null;
    const countedEffects = new Set(intake.revisions.filter(({ revisionId }) => seen.has(revisionId)).map(effect));
    const headEffects = new Set(intake.heads.map(effect));
    if (headEffects.size === 1 && countedEffects.size === 1 &&
        countedEffects.has(effect(intake.heads[0]))) continue;
    if (headEffects.size !== 1 || countedEffects.size > 0) {
      disputed = true;
      continue;
    }
    const { value } = intake.heads[0];
    const link = value.stock;
    if (link?.id === graph.id && link.anchor === anchor.revisionId &&
        value.when.instant && Date.parse(value.when.instant) >= countBoundary(anchor)) {
      if (link.automatic && (value.unit !== anchor.value.unit ||
          autoPieces(value.amount, anchor.value.strength) !== link.qty)) {
        disputed = true;
      } else {
        balance -= BigInt(link.qty);
      }
      continue;
    }
    // A removed or moved post-count link contributes zero. An unseen link made
    // against a different count or backdated across this count is ambiguous.
    if (link?.id === graph.id || intake.revisions.some(({ value: prior }) =>
      prior.stock?.id === graph.id && (prior.stock.anchor !== anchor.revisionId ||
        Date.parse(prior.when.instant) < countBoundary(anchor)))) disputed = true;
  }
  return { anchor, balance, disputed };
}
