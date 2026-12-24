import { describe, expect, it } from 'vitest';
import { fits } from '../../src/domain/capacity.js';
import { businessDate, businessDay, madridClock, madridInstant, shiftDate, weekOf } from '../../src/domain/clock.js';
import { maskContact, normalizePhone, parseContact } from '../../src/domain/contact.js';
import { isOpenAt, slotsOf, type OpeningRules } from '../../src/domain/opening.js';

const rules: OpeningRules = {
  week: [
    { weekday: 4, shifts: [{ opens_at: '20:00', closes_at: '00:00' }] },
    {
      weekday: 5,
      shifts: [
        { opens_at: '13:00', closes_at: '16:00' },
        { opens_at: '20:00', closes_at: '02:00' },
      ],
    },
    { weekday: 7, shifts: [] },
  ],
  closures: [
    { date: '2027-01-01', shifts: [] },
    { date: '2027-01-07', shifts: [{ opens_at: '12:00', closes_at: '14:00' }] },
  ],
};
const times = (date: string) => slotsOf(rules, date).map((at) => madridClock(at).time);

describe('the Madrid clock', () => {
  it.each([
    ['2027-01-08', '20:00', '2027-01-08T19:00:00.000Z'],
    ['2027-07-09', '20:00', '2027-07-09T18:00:00.000Z'],
    ['2027-03-28', '03:00', '2027-03-28T01:00:00.000Z'],
    ['2027-10-31', '12:00', '2027-10-31T11:00:00.000Z'],
  ])('%s %s is %s', (date, time, instant) => {
    expect(madridInstant(date, time).toISOString()).toBe(instant);
    expect(madridClock(new Date(instant))).toEqual({ date, time });
  });

  it('keeps a night in the day it started until 05:00', () => {
    expect(businessDate(madridInstant('2027-01-09', '01:30'))).toBe('2027-01-08');
    expect(businessDate(madridInstant('2027-01-09', '05:00'))).toBe('2027-01-09');
    const { from, to } = businessDay('2027-01-08');
    expect([from, to]).toEqual([madridInstant('2027-01-08', '05:00'), madridInstant('2027-01-09', '05:00')]);
  });

  it('counts days over the end of a month', () => {
    expect([shiftDate('2027-01-31', 1), shiftDate('2027-01-01', -1)]).toEqual(['2027-02-01', '2026-12-31']);
  });

  it.each([
    ['2027-01-04', '2027-01-04', '2027-01-10'],
    ['2027-01-08', '2027-01-04', '2027-01-10'],
    ['2027-01-10', '2027-01-04', '2027-01-10'],
    ['2027-01-01', '2026-12-28', '2027-01-03'],
    ['2027-03-28', '2027-03-22', '2027-03-28'],
    ['2027-10-31', '2027-10-25', '2027-10-31'],
    ['2028-02-29', '2028-02-28', '2028-03-05'],
  ])('the week of %s goes from %s to %s', (date, monday, sunday) => {
    const week = weekOf(date);
    expect(week).toEqual([0, 1, 2, 3, 4, 5, 6].map((days) => shiftDate(monday, days)));
    expect(week.at(-1)).toBe(sunday);
  });
});

describe('the opening hours', () => {
  it('offers every half hour of every shift until an hour before closing, also past midnight', () => {
    expect(times('2027-01-08')).toEqual([
      ...['13:00', '13:30', '14:00', '14:30', '15:00'],
      ...['20:00', '20:30', '21:00', '21:30', '22:00', '22:30', '23:00', '23:30', '00:00', '00:30', '01:00'],
    ]);
    expect(times('2027-01-14').at(-1)).toBe('23:00');
  });

  it('follows the closures and offers nothing on a closed day', () => {
    expect(times('2027-01-07')).toEqual(['12:00', '12:30', '13:00']);
    expect(times('2027-01-01')).toEqual([]);
    expect(times('2027-01-10')).toEqual([]);
    expect(times('2027-01-11')).toEqual([]);
  });

  it.each([
    ['2027-01-08', '12:59', false],
    ['2027-01-08', '13:00', true],
    ['2027-01-08', '16:00', false],
    ['2027-01-09', '01:59', true],
    ['2027-01-09', '02:00', false],
  ])('on %s at %s it is open: %s', (date, time, isOpen) => {
    expect(isOpenAt(rules, madridInstant(date, time))).toBe(isOpen);
  });
});

describe('the capacity', () => {
  const at = (time: string) => madridInstant('2027-01-08', time);
  const group = (time: string, party_size: number) => ({ starts_at: at(time), party_size });

  it('fills the room to the last seat and no more', () => {
    expect(fits([group('21:00', 6)], group('21:30', 4), 10)).toBe(true);
    expect(fits([group('21:00', 6)], group('21:30', 5), 10)).toBe(false);
  });

  it('frees a table after two hours', () => {
    expect(fits([group('19:00', 10)], group('21:00', 10), 10)).toBe(true);
    expect(fits([group('19:30', 10)], group('21:00', 10), 10)).toBe(false);
  });

  it('looks at the groups that come later, and not at two that never meet', () => {
    expect(fits([group('21:30', 8)], group('20:30', 4), 10)).toBe(false);
    expect(fits([group('19:00', 6), group('21:30', 6)], group('20:30', 4), 10)).toBe(true);
  });
});

describe('the contacts', () => {
  it.each([
    ['600 123 456', '+34600123456'],
    ['+351 912 345 678', '+351912345678'],
    ['34600123456', '+34600123456'],
    ['12345', null],
    ['+', null],
    ['1234567890123456', null],
  ])('reads the phone %s as %s', (text, phone) => {
    expect(normalizePhone(text)).toBe(phone);
  });

  it('reads an email or a phone', () => {
    expect(parseContact(' Ana@Example.test ')).toEqual({ channel: 'email', value: 'ana@example.test' });
    expect(parseContact('600123456')).toEqual({ channel: 'sms', value: '+34600123456' });
    expect(parseContact('ana@')).toBeNull();
  });

  it('hides most of a contact', () => {
    expect(maskContact('+34600123456')).toBe('••• 456');
    expect(maskContact('ana@example.test')).toBe('a•••@example.test');
  });
});
