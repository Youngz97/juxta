import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  srcDir: 'src',
  outDir: 'dist',
  outDirTemplate: 'juxta{{modeSuffix}}',
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  manifest: {
    default_locale: 'en',
    name: '__MSG_extName__',
    description: '__MSG_extDescription__',
    homepage_url: 'https://github.com/duanqy1995/juxta',
    permissions: ['storage', 'activeTab', 'offscreen'],
    host_permissions: ['https://*/*', 'http://*/*'],
    commands: {
      'toggle-translate': {
        suggested_key: {
          default: 'Alt+S',
          mac: 'Alt+S',
        },
        description: '__MSG_cmdToggleTranslate__',
      },
    },
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      128: 'icon/128.png',
    },
    content_security_policy: {
      extension_pages:
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src https: http:; object-src 'none'; base-uri 'none'; frame-ancestors 'none';",
    },
  },
});
