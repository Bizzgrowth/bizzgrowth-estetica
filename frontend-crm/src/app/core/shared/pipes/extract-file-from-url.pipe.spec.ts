import { ExtractFileFromUrlPipe } from './extract-file-from-url.pipe';

describe('ExtractFileFromUrlPipe', () => {
  const pipe = new ExtractFileFromUrlPipe();

  it('extracts a file name from absolute and relative URLs', () => {
    expect(pipe.transform('https://example.com/docs/report.pdf?page=2')).toBe(
      'report.pdf',
    );
    expect(pipe.transform('docs/report.pdf?page=2')).toBe('report.pdf');
  });

  it('returns null when there is no file name', () => {
    expect(pipe.transform(null)).toBeNull();
    expect(pipe.transform('https://example.com/docs/')).toBeNull();
  });
});
