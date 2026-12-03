import { beforeEach } from 'vitest';
import { setUiLocale } from '@/lib/i18n';

beforeEach(() => {
  setUiLocale('zh-CN');
});
