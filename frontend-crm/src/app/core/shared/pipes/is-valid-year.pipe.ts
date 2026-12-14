import { Pipe, PipeTransform } from '@angular/core';

/** Comprueba que un año tenga al menos cuatro cifras y no sea cero. */
@Pipe({
  name: 'isValidYear',
  pure: true,
  standalone: true,
})
export class IsValidYearPipe implements PipeTransform {
  transform(year: string | number | null | undefined): boolean {
    if (year === null || year === undefined || year === 0 || year === '') return false;
    return String(year).length >= 4;
  }
}
