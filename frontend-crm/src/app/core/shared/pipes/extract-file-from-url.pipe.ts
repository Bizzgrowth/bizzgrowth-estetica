import { Pipe, PipeTransform } from '@angular/core';

@Pipe({
  name: 'extractFileFromUrl',
})
export class ExtractFileFromUrlPipe implements PipeTransform {
  transform(value: string | null | undefined): string | null {
    if (!value || typeof value !== 'string') {
      return null;
    }
    try {
      const url = new URL(value);
      const pathname = url.pathname;
      const filename = pathname.split('/').pop();
      if (!filename || filename.trim() === '') {
        return null;
      }
      const cleanFilename = filename.split('?')[0];
      return cleanFilename;
    } catch {
      const parts = value.split('/');
      const lastPart = parts[parts.length - 1];
      if (lastPart) {
        const filename = lastPart.split('?')[0];
        return filename || null;
      }
      return null;
    }
  }
}
