import { TestBed } from '@angular/core/testing';

import { ViewportService } from './viewport.service';

describe('ViewportService', () => {
	let service: ViewportService;
	// El tamaño de letra de <html> es de toda la corrida: si la prueba de Windows deja 12.8px, cada rem del panel mide
	// menos en los specs que vienen después (el orden es al azar) y fallan los que miden el diseño.
	let fuenteAntes = '';

	beforeEach(() => {
		fuenteAntes = document.documentElement.style.fontSize;
		TestBed.configureTestingModule({});
		service = TestBed.inject(ViewportService);
	});

	afterEach(() => {
		document.documentElement.style.fontSize = fuenteAntes;
	});

	it('should be created', () => {
		expect(service).toBeTruthy();
	});

	it('should preserve Windows display-scale compensation', () => {
		spyOnProperty(navigator, 'userAgent', 'get').and.returnValue(
			'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
		);
		spyOnProperty(window, 'devicePixelRatio', 'get').and.returnValue(1.25);

		service.adjustRootFontSize();

		expect(document.documentElement.style.fontSize).toBe('12.8px');
	});

	it('should not override the root font size outside Windows', () => {
		document.documentElement.style.fontSize = '12px';
		spyOnProperty(navigator, 'userAgent', 'get').and.returnValue(
			'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
		);

		service.adjustRootFontSize();

		expect(document.documentElement.style.fontSize).toBe('');
	});
});
