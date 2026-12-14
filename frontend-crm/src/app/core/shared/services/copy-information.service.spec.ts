import { TestBed } from '@angular/core/testing';

import { CopyInformationService } from './copy-information.service';
import { TranslateModule } from '@ngx-translate/core';
import { provideHttpClient } from '@angular/common/http';
import { ToastService } from './toast.service';

describe('CopyInformationService', () => {
  let service: CopyInformationService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [TranslateModule.forRoot()],
      providers: [provideHttpClient(), { provide: ToastService }],
    });
    service = TestBed.inject(CopyInformationService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });
});
