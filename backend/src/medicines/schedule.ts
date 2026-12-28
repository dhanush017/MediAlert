export interface ScheduleSpec {
  timesLocal: string[];
  startsOn: string;
  endsOn?: string | null;
}

export interface DoseTime {
  localDate: string;
  localTime: string;
  scheduledAt: Date;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function offsetMinutes(timeZone: string, instant: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(instant);

  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  const wallAsUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return (wallAsUtc - instant.getTime()) / 60_000;
}

/** Converts a wall-clock time in an IANA timezone to the UTC instant it refers to. */
export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  // Two passes handle offsets that differ between the guess and the result (around DST changes).
  const firstGuess = wall - offsetMinutes(timeZone, new Date(wall)) * 60_000;
  const secondGuess = wall - offsetMinutes(timeZone, new Date(firstGuess)) * 60_000;
  return new Date(secondGuess);
}

function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const next = new Date(Date.UTC(y, m - 1, d + days));
  return next.toISOString().slice(0, 10);
}

export function shiftLocalDate(date: string, days: number): string {
  if (!DATE_PATTERN.test(date)) throw new Error("dates must be YYYY-MM-DD");
  return addDays(date, days);
}

/**
 * Lists the doses a schedule produces between fromDate and toDate (both inclusive, YYYY-MM-DD in
 * the patient's local calendar). Each dose time is converted using the patient's timezone.
 */
export function generateDoseTimes(
  schedule: ScheduleSpec,
  timeZone: string,
  fromDate: string,
  toDate: string,
): DoseTime[] {
  if (!DATE_PATTERN.test(fromDate) || !DATE_PATTERN.test(toDate)) {
    throw new Error("dates must be YYYY-MM-DD");
  }

  const lastDate = schedule.endsOn && schedule.endsOn < toDate ? schedule.endsOn : toDate;
  const firstDate = schedule.startsOn > fromDate ? schedule.startsOn : fromDate;
  const doses: DoseTime[] = [];

  for (let day = firstDate; day <= lastDate; day = addDays(day, 1)) {
    const [y, m, d] = day.split("-").map(Number) as [number, number, number];
    for (const time of [...schedule.timesLocal].sort()) {
      const [hh, mm] = time.split(":").map(Number) as [number, number];
      doses.push({
        localDate: day,
        localTime: time,
        scheduledAt: zonedTimeToUtc(y, m, d, hh, mm, timeZone),
      });
    }
  }
  return doses;
}
