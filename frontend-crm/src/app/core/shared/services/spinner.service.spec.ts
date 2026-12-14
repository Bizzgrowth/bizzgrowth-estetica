import { TestBed, fakeAsync, tick } from '@angular/core/testing';

import { ESPERA_VELO_MS, SpinnerService } from './spinner.service';

describe('SpinnerService', () => {
  let service: SpinnerService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(SpinnerService);
  });

  it('tracks overlapping requests until all of them finish', () => {
    service.show();
    service.show();

    expect(service.loading()).toBeTrue();
    expect(service.elementsReady()).toBeFalse();
    expect(service.spinnerKey()).toBe(2);

    service.hide();
    expect(service.loading()).toBeTrue();

    service.hide();
    expect(service.loading()).toBeFalse();
    expect(service.elementsReady()).toBeTrue();
  });

  it('never decrements below zero', () => {
    service.hide();

    expect(service.loading()).toBeFalse();
  });

  it('el velo solo aparece si la petición dura más de la espera, y se va al terminar', fakeAsync(() => {
    service.show();
    expect(service.visible()).toBeFalse();
    tick(ESPERA_VELO_MS - 1);
    expect(service.visible()).toBeFalse();
    tick(1);
    expect(service.visible()).toBeTrue();
    service.hide();
    expect(service.visible()).toBeFalse();
  }));

  it('una petición rápida no enciende el velo', fakeAsync(() => {
    service.show();
    tick(100);
    service.hide();
    tick(ESPERA_VELO_MS);
    expect(service.visible()).toBeFalse();
  }));
});
