export interface Seating {
  starts_at: Date;
  party_size: number;
}

/** How long a table stays taken. */
export const STAY_MS = 120 * 60_000;

const peopleAt = (seatings: Seating[], at: number): number =>
  seatings
    .filter(({ starts_at }) => starts_at.getTime() <= at && at < starts_at.getTime() + STAY_MS)
    .reduce((sum, { party_size }) => sum + party_size, 0);

/** Whether the group fits during its whole stay. The room is fullest when somebody arrives, so only arrivals are checked. */
export function fits(seatings: Seating[], group: Seating, capacity: number): boolean {
  const start = group.starts_at.getTime();
  const arrivals = seatings
    .map(({ starts_at }) => starts_at.getTime())
    .filter((at) => at > start && at < start + STAY_MS);
  return [start, ...arrivals].every((at) => peopleAt(seatings, at) + group.party_size <= capacity);
}
