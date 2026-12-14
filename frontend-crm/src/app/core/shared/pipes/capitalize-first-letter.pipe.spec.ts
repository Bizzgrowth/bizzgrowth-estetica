import { CapitalizeFirstLetterPipe } from "./capitalize-first-letter.pipe";

describe('CapitalizeFirstLetterPipe', () => {
  let pipe: CapitalizeFirstLetterPipe;

  beforeEach(() => {
    pipe = new CapitalizeFirstLetterPipe();
  });

  it('should create an instance', () => {
    expect(pipe).toBeTruthy();
  });

  it('should capitalize the first letter of a string', () => {
    expect(pipe.transform('test')).toBe('Test');
    expect(pipe.transform('')).toBe('');
  });

});
