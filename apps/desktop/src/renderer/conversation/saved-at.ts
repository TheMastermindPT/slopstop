/** The formatters the labels of one time zone need. */
function formattersFor(timeZone: string) {
  const formatter = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-GB", { timeZone, ...options });
  return {
    calendarDay: formatter({ year: "numeric", month: "numeric", day: "numeric" }),
    time: formatter({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
    date: formatter({ day: "numeric", month: "short" }),
    dateAndYear: formatter({ day: "numeric", month: "short", year: "numeric" }),
  };
}

const formattersByZone = new Map<string, ReturnType<typeof formattersFor>>();

/** A time zone's formatters, made once: making one costs far more than using it. */
function zoneFormatters(timeZone: string) {
  const known = formattersByZone.get(timeZone);
  if (known !== undefined) return known;
  const made = formattersFor(timeZone);
  formattersByZone.set(timeZone, made);
  return made;
}

/** The calendar day of an instant in a time zone, as a key: "2026-10-9". */
export function localDayKey(instant: Date, timeZone: string): string {
  const parts = zoneFormatters(timeZone).calendarDay.formatToParts(instant);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

const yearOf = (dayKey: string) => dayKey.split("-")[0];

/**
 * A message's saved time in 24-hour en-GB form, in the given time zone: "14:02" today,
 * "9 Oct, 14:02" earlier this year, "9 Oct 2025, 14:02" in another year. `today` is the
 * {@link localDayKey} of now in the same time zone, so today and the year are never UTC's.
 */
export function savedAtLabelOn(savedAt: string, today: string, timeZone: string): string {
  const saved = new Date(savedAt);
  const formatters = zoneFormatters(timeZone);
  const time = formatters.time.format(saved);
  const savedDay = localDayKey(saved, timeZone);
  if (savedDay === today) return time;
  const date = yearOf(savedDay) === yearOf(today) ? formatters.date : formatters.dateAndYear;
  return `${date.format(saved)}, ${time}`;
}

/** The {@link savedAtLabelOn} a message has at the instant `now`. */
export function savedAtLabel(savedAt: string, now: Date, timeZone: string): string {
  return savedAtLabelOn(savedAt, localDayKey(now, timeZone), timeZone);
}
