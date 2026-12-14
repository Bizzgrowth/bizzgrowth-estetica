import { TestBed } from '@angular/core/testing';

import { ScrollService } from './scroll.service';

describe('ScrollService', () => {
  let service: ScrollService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(ScrollService);
  });

  it('emits only when scrolling down to the bottom', () => {
    const element = {
      scrollTop: 50,
      clientHeight: 50,
      scrollHeight: 100,
    } as HTMLElement;

    service.handleScroll({ target: element } as unknown as Event);
    expect(service.scrollBottomReached()).toBe(1);

    element.scrollTop = 40;
    service.handleScroll({ target: element } as unknown as Event);
    expect(service.scrollBottomReached()).toBe(1);
  });

  it('resets the bottom counter', () => {
    service.scrollBottomReached.set(3);

    service.reset();

    expect(service.scrollBottomReached()).toBe(0);
  });
});
