import { ComponentFixture, TestBed } from '@angular/core/testing';
import { GeneralAlertComponent } from './general-alert.component';
import { TranslateModule } from '@ngx-translate/core';

describe('GeneralAlertComponent', () => {
  let component: GeneralAlertComponent;
  let fixture: ComponentFixture<GeneralAlertComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [GeneralAlertComponent, TranslateModule.forRoot()],
    }).compileComponents();

    fixture = TestBed.createComponent(GeneralAlertComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
