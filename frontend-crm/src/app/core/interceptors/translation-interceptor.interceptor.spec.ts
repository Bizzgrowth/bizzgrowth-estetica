import { TestBed } from '@angular/core/testing';
import {
  HttpClient,
  HTTP_INTERCEPTORS,
  HttpRequest,
  HttpHandler,
  HttpEvent,
} from '@angular/common/http';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { Observable, of } from 'rxjs';
import { TranslationInterceptor } from './translation-interceptor.interceptor';

const TEST_URL = '/api/test';

describe('TranslationInterceptor', () => {
  let httpController: HttpTestingController;
  let httpClient: HttpClient;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [
        TranslationInterceptor,
        {
          provide: HTTP_INTERCEPTORS,
          useClass: TranslationInterceptor,
          multi: true,
        },
      ],
    });

    httpClient = TestBed.inject(HttpClient);
    httpController = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpController.verify();
    localStorage.clear();
  });

  describe('Accept-Language header injection', () => {
    it('should set Accept-Language to the value stored in localStorage', () => {
      localStorage.setItem('language', 'es');

      httpClient.get(TEST_URL).subscribe();

      const req = httpController.expectOne(TEST_URL);
      expect(req.request.headers.get('Accept-Language')).toBe('es');
      req.flush({});
    });

    it('should fall back to "en" when localStorage has no language key', () => {
      localStorage.removeItem('language');

      httpClient.get(TEST_URL).subscribe();

      const req = httpController.expectOne(TEST_URL);
      expect(req.request.headers.get('Accept-Language')).toBe('en');
      req.flush({});
    });

    it('should use any valid language code stored in localStorage', () => {
      localStorage.setItem('language', 'fr');

      httpClient.get(TEST_URL).subscribe();

      const req = httpController.expectOne(TEST_URL);
      expect(req.request.headers.get('Accept-Language')).toBe('fr');
      req.flush({});
    });
  });

  describe('request immutability', () => {
    it('should not mutate the original request (clone only)', () => {
      const interceptor = TestBed.inject(TranslationInterceptor);
      let capturedRequest: HttpRequest<unknown> | undefined;

      const handlerSpy: HttpHandler = {
        handle(r: HttpRequest<unknown>): Observable<HttpEvent<unknown>> {
          capturedRequest = r;
          return of();
        },
      };

      const original = new HttpRequest<unknown>('GET', TEST_URL);
      interceptor.intercept(original as HttpRequest<any>, handlerSpy);

      expect(capturedRequest).not.toBe(original);
      expect(original.headers.has('Accept-Language')).toBe(false);
    });
  });

  describe('pass-through behaviour', () => {
    it('should forward the request to the next handler', () => {
      localStorage.setItem('language', 'en');

      httpClient.get(TEST_URL).subscribe();

      const req = httpController.expectOne(TEST_URL);
      expect(req.request.method).toBe('GET');
      req.flush({ ok: true });
    });

    it('should preserve existing headers on the request', () => {
      localStorage.setItem('language', 'pt');

      httpClient.get(TEST_URL, { headers: { 'X-Custom-Header': 'value' } }).subscribe();

      const req = httpController.expectOne(TEST_URL);
      expect(req.request.headers.get('X-Custom-Header')).toBe('value');
      expect(req.request.headers.get('Accept-Language')).toBe('pt');
      req.flush({});
    });
  });
});
