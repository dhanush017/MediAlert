import type { Db } from "../db.js";
import { generateDoseTimes } from "../medicines/schedule.js";

interface ScheduleRow {
  id: string;
  times_local: string[];
  starts_on: string;
  ends_on: string | null;
}

interface ScheduleForPatient extends ScheduleRow {
  patient_id: string;
  timezone: string;
}

export function localDateAt(timeZone: string, instant: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const part = (type: string): string => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

async function insertScheduleEvents(
  db: Db,
  schedule: ScheduleRow,
  timeZone: string,
  date: string,
): Promise<number> {
  const doses = generateDoseTimes(
    {
      timesLocal: schedule.times_local,
      startsOn: schedule.starts_on,
      endsOn: schedule.ends_on,
    },
    timeZone,
    date,
    date,
  );

  let created = 0;
  for (const dose of doses) {
    const inserted = await db.query(
      `INSERT INTO dose_events (schedule_id, scheduled_time)
       VALUES ($1, $2)
       ON CONFLICT (schedule_id, scheduled_time) DO NOTHING`,
      [schedule.id, dose.scheduledAt],
    );
    created += inserted.rowCount ?? 0;
  }
  return created;
}

export async function ensureDoseEventsForPatient(
  db: Db,
  patientId: string,
  now: Date,
): Promise<{ date: string; timeZone: string } | { error: "not_found" | "invalid_timezone" }> {
  const user = await db.query<{ timezone: string }>(
    `SELECT timezone FROM users WHERE id = $1 AND deleted_at IS NULL`,
    [patientId],
  );
  const timeZone = user.rows[0]?.timezone;
  if (!timeZone) return { error: "not_found" };

  let date: string;
  try {
    date = localDateAt(timeZone, now);
  } catch {
    return { error: "invalid_timezone" };
  }

  const schedules = await db.query<ScheduleRow>(
    `SELECT s.id, s.times_local, s.starts_on::text AS starts_on, s.ends_on::text AS ends_on
       FROM schedules s
       JOIN medicines m ON m.id = s.medicine_id
      WHERE m.patient_id = $1 AND m.deleted_at IS NULL
        AND s.starts_on <= $2::date AND (s.ends_on IS NULL OR s.ends_on >= $2::date)`,
    [patientId, date],
  );
  for (const schedule of schedules.rows) {
    await insertScheduleEvents(db, schedule, timeZone, date);
  }

  return { date, timeZone };
}

/** Ensures today's events exist for every active patient's current schedules. */
export async function ensureDoseEventsForAll(db: Db, now: Date): Promise<number> {
  const schedules = await db.query<ScheduleForPatient>(
    `SELECT u.id AS patient_id, u.timezone, s.id, s.times_local,
            s.starts_on::text AS starts_on, s.ends_on::text AS ends_on
       FROM users u
       JOIN medicines m ON m.patient_id = u.id
       JOIN schedules s ON s.medicine_id = m.id
      WHERE u.deleted_at IS NULL AND m.deleted_at IS NULL`,
  );

  let created = 0;
  const dates = new Map<string, string>();
  for (const schedule of schedules.rows) {
    let date = dates.get(schedule.patient_id);
    if (!date) {
      try {
        date = localDateAt(schedule.timezone, now);
      } catch {
        continue;
      }
      dates.set(schedule.patient_id, date);
    }
    if (schedule.starts_on > date || (schedule.ends_on && schedule.ends_on < date)) continue;
    created += await insertScheduleEvents(db, schedule, schedule.timezone, date);
  }
  return created;
}

export interface WeeklyAdherenceSummary {
  percentage: number;
  total: number;
  taken: number;
  skipped: number;
  missed: number;
  pending: number;
  days: {
    date: string;
    total: number;
    taken: number;
    skipped: number;
    missed: number;
    pending: number;
    percentage: number;
  }[];
}

/** Aggregates a 7-day dose_events query result (ending on todayDate) into daily and overall adherence. */
export function buildWeeklyAdherence(
  todayDate: string,
  rows: { local_date: string; status: string }[],
): WeeklyAdherenceSummary {
  const dayMap = new Map<
    string,
    {
      date: string;
      total: number;
      taken: number;
      skipped: number;
      missed: number;
      pending: number;
    }
  >();

  const baseDate = new Date(`${todayDate}T00:00:00Z`);
  for (let offset = 6; offset >= 0; offset -= 1) {
    const d = new Date(baseDate.getTime() - offset * 24 * 60 * 60 * 1000);
    const key = d.toISOString().slice(0, 10);
    dayMap.set(key, { date: key, total: 0, taken: 0, skipped: 0, missed: 0, pending: 0 });
  }

  let total = 0;
  let taken = 0;
  let skipped = 0;
  let missed = 0;
  let pending = 0;

  for (const row of rows) {
    const entry = dayMap.get(row.local_date);
    total += 1;
    if (entry) entry.total += 1;

    if (row.status === "taken") {
      taken += 1;
      if (entry) entry.taken += 1;
    } else if (row.status === "skipped") {
      skipped += 1;
      if (entry) entry.skipped += 1;
    } else if (row.status === "missed") {
      missed += 1;
      if (entry) entry.missed += 1;
    } else {
      pending += 1;
      if (entry) entry.pending += 1;
    }
  }

  return {
    percentage: total > 0 ? Math.round((taken / total) * 100) : 0,
    total,
    taken,
    skipped,
    missed,
    pending,
    days: Array.from(dayMap.values()).map((day) => ({
      ...day,
      percentage: day.total > 0 ? Math.round((day.taken / day.total) * 100) : 0,
    })),
  };
}
