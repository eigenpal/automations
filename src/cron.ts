/**
 * Cron schedules: five fields, in UTC. The platform reads them with a copy of this file
 * (`packages/types/src/automation/cron.ts`, a test there keeps the two equal), so what `eigenpal check`
 * accepts is what runs.
 */

/** Fields in order. `names` stand for the numbers from `min` on. */
const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: 'jan feb mar apr may jun jul aug sep oct nov dec' },
  // 7 is Sunday too.
  { name: 'day of week', min: 0, max: 7, names: 'sun mon tue wed thu fri sat' },
] as const;
type Field = (typeof FIELDS)[number];

/** The most days each month can have, January first. */
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** What the fields of one schedule name. Sunday is 0 in `weekdays`. */
export interface CronFields {
  minutes: ReadonlySet<number>;
  hours: ReadonlySet<number>;
  days: ReadonlySet<number>;
  months: ReadonlySet<number>;
  weekdays: ReadonlySet<number>;
  /** As in cron: with both day fields set, a day that matches either one counts. */
  eitherDay: boolean;
}

function numberOf(text: string, field: Field): number | null {
  if (/^\d{1,2}$/.test(text)) {
    const value = Number(text);
    return value >= field.min && value <= field.max ? value : null;
  }
  const at = 'names' in field ? field.names.split(' ').indexOf(text.toLowerCase()) : -1;
  return at < 0 ? null : at + field.min;
}

function valuesOf(text: string, field: Field, schedule: string): Set<number> {
  const fail = (): never => {
    throw new Error(
      `"${text}" is not a valid ${field.name} in the schedule "${schedule}": use ${field.min} to ${field.max}, *, a list (1,2), a range (1-5) or a step (*/2).`
    );
  };
  const values = new Set<number>();
  for (const part of text.split(',')) {
    const [range = '', stepText, ...rest] = part.split('/');
    if (rest.length) fail();
    const step = stepText === undefined ? 1 : /^\d{1,2}$/.test(stepText) ? Number(stepText) : 0;
    if (step < 1 || step > field.max) fail();
    const [fromText = '', toText, ...more] = range.split('-');
    if (more.length) fail();
    // The star of a day of week stops at 6: 7 names Sunday a second time.
    const last = field.name === 'day of week' ? 6 : field.max;
    const from = range === '*' ? field.min : numberOf(fromText, field);
    const to =
      range === '*' || (toText === undefined && stepText !== undefined)
        ? last
        : toText === undefined
          ? from
          : numberOf(toText, field);
    if (from === null || to === null || from > to) return fail();
    for (let value = from; value <= to; value += step)
      values.add(field.name === 'day of week' ? value % 7 : value);
  }
  return values;
}

/** Reads one schedule, or throws an error with one sentence for the author. */
export function parseCron(schedule: string): CronFields {
  const parts = schedule.trim().split(/\s+/);
  if (parts.length !== FIELDS.length || !parts[0])
    throw new Error(
      `"${schedule}" is not a schedule: write five fields (minute, hour, day of month, month, day of week), for example "0 6 * * *" for every day at 06:00 UTC.`
    );
  const [minutes, hours, days, months, weekdays] = FIELDS.map((field, index) =>
    valuesOf(parts[index]!, field, schedule)
  ) as [Set<number>, Set<number>, Set<number>, Set<number>, Set<number>];
  const eitherDay = !parts[2]!.startsWith('*') && !parts[4]!.startsWith('*');
  const firstDay = Math.min(...days);
  if (!eitherDay && [...months].every((month) => firstDay > MONTH_DAYS[month - 1]!))
    throw new Error(`The schedule "${schedule}" names a date that never comes.`);
  return { minutes, hours, days, months, weekdays, eitherDay };
}
