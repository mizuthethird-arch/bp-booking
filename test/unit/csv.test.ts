import { describe, expect, it } from 'vitest';
import { toCsv } from '../../src/domain/csv.js';

describe('toCsv', () => {
  it('writes one line for each row with CRLF line ends', () => {
    expect(
      toCsv([
        ['Nombre', 'Personas'],
        ['Begoña', '2'],
        ['', '0'],
      ]),
    ).toBe('Nombre,Personas\r\nBegoña,2\r\n,0\r\n');
    expect(toCsv([])).toBe('');
  });

  it.each(['=1+1', '+1', '-1', '@SUM', '\tx', '＝1', '＋1', '－1', '＠SUM'])(
    'puts a quote mark before the formula %j',
    (text) => {
      expect(toCsv([[text]])).toBe(`'${text}\r\n`);
    },
  );

  it.each([
    ['Ana, Luis', '"Ana, Luis"'],
    ['Ana; Luis', '"Ana; Luis"'],
    ['Ana "Nita"', '"Ana ""Nita"""'],
    ['Ana\rLuis', '"Ana\rLuis"'],
    ['Ana\nLuis', '"Ana\nLuis"'],
    ['\r=1', '"\'\r=1"'],
    ['\n=1', '"\'\n=1"'],
    ['=A("b";1)', '"\'=A(""b"";1)"'],
  ])('quotes %j', (text, cell) => {
    expect(toCsv([[text, 'x']])).toBe(`${cell},x\r\n`);
  });

  it('leaves a sign in the middle as it is', () => {
    expect(toCsv([['Ana-Luz', 'a=b', 'ana@example.test']])).toBe('Ana-Luz,a=b,ana@example.test\r\n');
  });
});
