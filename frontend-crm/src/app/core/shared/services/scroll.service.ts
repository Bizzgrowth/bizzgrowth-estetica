import { Injectable, signal } from '@angular/core';

@Injectable({
  providedIn: 'root'
})
export class ScrollService {
  scrollBottomReached = signal(0);
  private lastScrollTop = 0;
  handleScroll(event: Event): void {
    const element = event.target as HTMLElement;
    const scrollTop = element.scrollTop;
    const scrollPosition = scrollTop + element.clientHeight;
    const scrollHeight = element.scrollHeight;
    const atBottom = scrollPosition >= scrollHeight - 1;

    if (atBottom && scrollTop > this.lastScrollTop) {
      this.scrollBottomReached.update(val => val + 1);
    }

    this.lastScrollTop = scrollTop;
  }

  reset(): void {
    this.scrollBottomReached.set(0);
  }
}
