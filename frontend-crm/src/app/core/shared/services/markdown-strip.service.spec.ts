import { TestBed } from '@angular/core/testing';

import { MarkdownStripService } from './markdown-strip.service';

describe('MarkdownStripService', () => {
  let service: MarkdownStripService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(MarkdownStripService);
  });

  it('converts headings, emphasis, and lists to readable plain text', () => {
    const result = service.toPlainText('# Title\n\n- **First**\n- Second');

    expect(result).not.toContain('<');
    expect(result).toContain('Title');
    expect(result).toContain('First');
    expect(result).toContain('Second');
  });

  it('decodes common HTML entities and handles empty input', () => {
    expect(service.toPlainText('A & B < C')).toContain('A & B < C');
    expect(service.toPlainText('')).toBe('');
  });
});
