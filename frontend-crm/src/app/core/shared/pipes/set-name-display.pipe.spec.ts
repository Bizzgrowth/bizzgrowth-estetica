import { SetNameDisplayPipe } from './set-name-display.pipe';

describe('SetNameDisplayPipe', () => {
  it('create an instance', () => {
    const pipe = new SetNameDisplayPipe();
    expect(pipe).toBeTruthy();
  });

  it('returns the translation key for a cross-cutting set', () => {
    const pipe = new SetNameDisplayPipe();

    expect(pipe.transform('Cross-cutting')).toBe('LESSONS.CROSSCUTTING.CROSSCUTTING_TITLE');
  });
});
