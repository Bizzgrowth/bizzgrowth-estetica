import { Pipe, PipeTransform, inject } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { DATE_FORMAT_OPTIONS } from '../constants/date-format-options';

@Pipe({
  name: 'localizedDate',
  standalone: true,
  pure: false,
})
export class LocalizedDatePipe implements PipeTransform {
  private translateService = inject(TranslateService);

  transform(dateValue?: string | number | Date, locale?: string): string {
    if (!dateValue) {
      return '';
    }

    const date = new Date(dateValue);

    if (Number.isNaN(date.getTime())) {
      return '';
    }

    const currentLocale = locale || this.translateService.currentLang || this.translateService.defaultLang || 'en';
    const formatter = new Intl.DateTimeFormat(currentLocale, DATE_FORMAT_OPTIONS);
    const dateParts = formatter.formatToParts(date);
    const month = dateParts.find(part => part.type === 'month')?.value;
    const day = dateParts.find(part => part.type === 'day')?.value;
    const year = dateParts.find(part => part.type === 'year')?.value;

    if (!month || !day || !year) {
      return formatter.format(date);
    }

    return `${month} ${day}, ${year}`;
  }
}
