import { ValidationError } from './model.js';
import { isHm, isYmd } from './time.js';

const FORMAT = 'money-tracker';
const VERSION = 1;
export const BACKUP_LIMIT = 20 * 1024 * 1024;

const invalid = (path) => { throw new ValidationError(`${path} is invalid.`); };
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const check = (test) => (value, path) => test(value) ? value : invalid(path);
const oneOf = (...values) => check((value) => values.includes(value));
const optional = (read) => (value, path) => value == null ? null : read(value, path);
const list = (read) => (value, path) => {
  if (!Array.isArray(value)) invalid(path);
  return value.map((item, index) => read(item, `${path}[${index}]`));
};
const object = (shape) => (value, path) => {
  if (!isObject(value)) invalid(path);
  return Object.fromEntries(Object.entries(shape).map(([key, read]) => [key, read(value[key], `${path}.${key}`)]));
};

const id = check((value) => typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value));
const date = check(isYmd);
const time = check(isHm);
const timestamp = check((value) => typeof value === 'string'
  && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)));
const string = check((value) => typeof value === 'string');
const boolean = oneOf(true, false);
const currency = oneOf('USD', 'KHR');
const direction = oneOf('in', 'out');
const positive = check((value) => Number.isFinite(value) && value > 0);
const nonnegative = check((value) => Number.isFinite(value) && value >= 0);
const integer = (min, max) => check((value) => Number.isInteger(value) && value >= min && value <= max);

const settingsFields = {
  rate: check((value) => Number.isFinite(value) && value >= 0 && value < 1e6),
  defaultCur: currency, autoLogAlerts: boolean, summaryEnabled: boolean, summaryTime: time,
};
const entry = object({
  id, date, time: optional(time), type: direction, amount: positive, cur: currency, cat: string, note: string,
  source: oneOf('manual', 'bank', 'repeat'), bank: optional(string), counterparty: optional(string),
  ref: optional(string), recurringId: optional(id), dedupeKey: optional(string), createdAt: timestamp, updatedAt: timestamp,
});
const parsedAlert = object({
  ok: boolean, reasons: list(string), bank: optional(string), amount: optional(nonnegative),
  cur: optional(currency), type: optional(direction), date, time: optional(time), counterparty: optional(string),
  ref: optional(string), dedupeKey: string, cat: string,
});
const alert = object({
  id, rawText: string, channel: oneOf('telegram', 'sms', 'paste'), status: oneOf('pending', 'logged', 'dismissed', 'duplicate'),
  reasons: list(string), parsed: optional(parsedAlert), entryId: optional(id), dedupeKey: optional(string), receivedAt: timestamp,
});
const repeat = object({
  id, name: string, type: direction, amount: nonnegative, cur: currency, cat: string, note: string,
  freq: oneOf('daily', 'weekly', 'monthly', 'yearly'), every: integer(1, 365), anchorDay: integer(1, 31),
  startDate: date, endDate: optional(date), nextDate: optional(date), active: boolean,
});
const payment = object({ id, date, amount: positive, note: string, entryId: optional(id), createdAt: timestamp });
const loan = object({
  id, person: string, dir: oneOf('lent', 'borrowed'), amount: positive, cur: currency, date, dueDate: optional(date),
  note: string, entryId: optional(id), createdAt: timestamp, payments: list(payment),
});
const readData = object({
  entries: list(entry), alerts: list(alert), recurring: list(repeat), loans: list(loan), settings: object(settingsFields),
});

export function makeBackup({ entries, alerts, recurring, loans, settings }) {
  const preferences = Object.fromEntries(Object.keys(settingsFields).map((key) => [key, settings[key]]));
  return { format: FORMAT, version: VERSION, exportedAt: new Date().toISOString(), entries, alerts, recurring, loans, settings: preferences };
}

function requireUnique(rows, field, label) {
  const seen = new Set();
  for (const row of rows) {
    const key = row[field];
    if (key === null) continue;
    if (seen.has(key)) throw new ValidationError(`Backup contains duplicate ${label}.`);
    seen.add(key);
  }
}

export function readBackup(file) {
  if (file?.format !== FORMAT) throw new ValidationError('Choose a Money Tracker JSON backup.');
  if (file.version !== VERSION) throw new ValidationError('This backup version is not supported.');
  const data = readData(file, 'Backup');
  requireUnique(data.entries, 'id', 'payment IDs');
  requireUnique(data.entries, 'dedupeKey', 'payment automation keys');
  requireUnique(data.alerts, 'id', 'alert IDs');
  requireUnique(data.recurring, 'id', 'repeat payment IDs');
  requireUnique(data.loans, 'id', 'loan IDs');
  requireUnique(data.loans.flatMap((item) => item.payments), 'id', 'loan payback IDs');
  return data;
}

export function backupCounts({ entries, alerts, recurring, loans }) {
  return {
    entries: entries.length, alerts: alerts.length, recurring: recurring.length, loans: loans.length,
    payments: loans.reduce((total, item) => total + item.payments.length, 0),
  };
}
