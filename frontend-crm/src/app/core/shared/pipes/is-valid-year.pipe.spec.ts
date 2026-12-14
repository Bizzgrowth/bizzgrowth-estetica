import { IsValidYearPipe } from './is-valid-year.pipe';

describe('IsValidYearPipe', () => {
  const pipe = new IsValidYearPipe();

  it('accepts numeric and string values containing at least four digits', () => {
    expect(pipe.transform(2026)).toBeTrue();
    expect(pipe.transform('2026')).toBeTrue();
  });

  it('rejects empty, zero, and short values', () => {
    expect(pipe.transform(null)).toBeFalsy();
    expect(pipe.transform(0)).toBeFalsy();
    expect(pipe.transform('123')).toBeFalse();
  });
});
