/**
 * Mount a Shadow DOM UI host safely inside webpage documents.
 * Defaults to `mode: 'closed'` so webpage scripts cannot read or manipulate extension UI nodes;
 * pass `mode: 'open'` only when external DevTools/benchmark selectors explicitly inspect it.
 */

export const UI_FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

export interface MountShadowOptions {
  id: string;
  cssText: string;
  styles: string;
  mode?: 'open' | 'closed';
  parent?: Element;
}

export function mountShadowHost(options: MountShadowOptions): {
  host: HTMLDivElement;
  shadow: ShadowRoot;
} {
  const host = document.createElement('div');
  host.id = options.id;
  host.setAttribute('data-juxta-ui', '1');
  host.setAttribute('translate', 'no');
  host.style.cssText = options.cssText;

  const shadow = host.attachShadow({ mode: options.mode ?? 'closed' });
  const style = document.createElement('style');
  style.textContent = options.styles;
  shadow.appendChild(style);

  (options.parent ?? document.body).appendChild(host);
  return { host, shadow };
}
