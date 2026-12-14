import { TestBed } from '@angular/core/testing';

import { ToastService } from './toast.service';
import { TranslateModule } from '@ngx-translate/core';

describe('ToastService', () => {
  let service: ToastService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [TranslateModule.forRoot()],
    });
    service = TestBed.inject(ToastService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });
});
