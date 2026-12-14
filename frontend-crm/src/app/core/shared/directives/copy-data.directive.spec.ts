import { ElementRef } from '@angular/core';
import { CopyDataDirective } from './copy-data.directive';

describe('CopyDataDirective', () => {
  const copyInformationServiceSpy = jasmine.createSpyObj(
    'CopyInformationService',
    ['showMessage']
  );

  it('should create an instance manually', () => {
    const elementRef = new ElementRef(document.createElement('div'));
    const directive = new CopyDataDirective(
      elementRef,
      copyInformationServiceSpy
    );
    expect(directive).toBeTruthy();
  });
});
