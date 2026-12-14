import { TestBed } from '@angular/core/testing';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { LocalizedDatePipe } from './localized-date.pipe';

describe('LocalizedDatePipe', () => {
  let pipe: LocalizedDatePipe;
  let translateService: TranslateService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [TranslateModule.forRoot()],
      providers: [LocalizedDatePipe],
    });

    pipe = TestBed.inject(LocalizedDatePipe);
    translateService = TestBed.inject(TranslateService);
  });

  it('should create an instance', () => {
    expect(pipe).toBeTruthy();
  });

  it('should transform a date using the provided locale', () => {
    const date = new Date('2024-06-01T12:00:00Z');

    expect(pipe.transform(date, 'en')).toBe('Jun 1, 2024');
  });

  it('should use the current translation language when no locale is provided', () => {
    translateService.currentLang = 'en';
    const date = new Date('2024-06-01T12:00:00Z');

    expect(pipe.transform(date)).toBe('Jun 1, 2024');
  });

  it('should return an empty string when the date is missing or invalid', () => {
    expect(pipe.transform()).toBe('');
    expect(pipe.transform('invalid-date')).toBe('');
  });

  it('should use formatter output when date parts are incomplete', () => {
    const formatSpy = jasmine
      .createSpy<Intl.DateTimeFormat['format']>('format')
      .and.returnValue('fallback date');
    const formatToPartsSpy = jasmine
      .createSpy<Intl.DateTimeFormat['formatToParts']>('formatToParts')
      .and.returnValue([
        { type: 'month', value: 'Jun' },
      ] as Intl.DateTimeFormatPart[]);
    const formatterMock = {
      format: formatSpy,
      formatToParts: formatToPartsSpy,
    } as Partial<Intl.DateTimeFormat> as Intl.DateTimeFormat;

    spyOn(Intl, 'DateTimeFormat').and.returnValue(formatterMock);

    expect(pipe.transform(new Date('2024-06-01T12:00:00Z'), 'en')).toBe('fallback date');
    expect(formatSpy).toHaveBeenCalled();
  });
});
