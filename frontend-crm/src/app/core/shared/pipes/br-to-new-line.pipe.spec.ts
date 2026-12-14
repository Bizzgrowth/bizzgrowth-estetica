import { BrToNewLinePipe } from './br-to-new-line.pipe';

describe('BrToNewLinePipe', () => {
  const pipe = new BrToNewLinePipe();

  it('replaces every supported br tag with a newline', () => {
    expect(pipe.transform('first<br>second<BR />third<br/>fourth')).toBe(
      'first\nsecond\nthird\nfourth',
    );
  });

  it('returns an empty value unchanged', () => {
    expect(pipe.transform('')).toBe('');
  });
});
