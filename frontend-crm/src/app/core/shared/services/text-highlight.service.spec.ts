import { TestBed } from '@angular/core/testing';

import { TextHighlightService } from './text-highlight.service';
import { fakeAsync, tick } from '@angular/core/testing';

describe('TextHighlightService', () => {
  let service: TextHighlightService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(TextHighlightService);
  });

  it('wraps the first case-insensitive match and scrolls to it', fakeAsync(() => {
    const container = document.createElement('div');
    container.textContent = 'Alpha beta gamma';
    const scrollContainer = document.createElement('div');
    scrollContainer.appendChild(container);
    const espiaScroll = spyOn(scrollContainer, 'scrollTo');

    expect(service.highlightAndScroll(container, 'BETA', scrollContainer)).toBeTrue();
    expect(container.querySelector('mark')?.textContent).toBe('beta');
    expect(espiaScroll).toHaveBeenCalled();

    tick(2400);
    expect(container.querySelector('mark')?.classList).not.toContain(
      'search-text-highlight--active',
    );
  }));

  it('clears generated marks without changing their text', () => {
    const container = document.createElement('div');
    container.innerHTML =
      'before <mark data-search-highlight="true">match</mark> after';

    service.clearHighlights(container);

    expect(container.querySelector('mark')).toBeNull();
    expect(container.textContent).toBe('before match after');
  });

  it('does nothing for blank or absent queries', () => {
    const container = document.createElement('div');
    container.textContent = 'content';

    expect(service.highlightAndScroll(container, ' ', container)).toBeFalse();
    expect(service.highlightAndScroll(container, 'missing', container)).toBeFalse();
  });
});
