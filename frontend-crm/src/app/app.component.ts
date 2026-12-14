import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, inject } from '@angular/core';
import { RouterModule } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { SpinnerLoadComponent } from './core/shared/components/spinner-load/spinner-load.component';
import { SpinnerService } from './core/shared/services/spinner.service';
import { ViewportService } from './core/shared/services/viewport.service';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, RouterModule, SpinnerLoadComponent],
  templateUrl: './app.component.html',
  styleUrl: './app.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AppComponent implements OnInit {
  spinnerService = inject(SpinnerService);
  private viewportService = inject(ViewportService);
  private translate = inject(TranslateService);

  ngOnInit(): void {
    this.translate.setDefaultLang('es');
    void this.translate.use('es');
    this.viewportService.adjustRootFontSize();
  }
}
