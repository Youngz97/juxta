import { describe, expect, it } from 'vitest';
import { isExtensionPageSender, isOptionsPageSender } from '@/lib/messaging';

const EXT_ID = 'ext-juxta-123';
const EXT_ORIGIN = `chrome-extension://${EXT_ID}/`;
const OPTIONS_URL = `${EXT_ORIGIN}options.html`;

describe('sender verification guards', () => {
  it('restricts isOptionsPageSender strictly to top-level options.html (rejecting popup/offscreen/pdf/spoofed URLs)', () => {
    expect(
      isOptionsPageSender({ id: EXT_ID, url: OPTIONS_URL, frameId: 0 }, EXT_ID, OPTIONS_URL),
    ).toBe(true);
    expect(
      isOptionsPageSender(
        { id: EXT_ID, url: `${OPTIONS_URL}#import=abc`, frameId: 0 },
        EXT_ID,
        OPTIONS_URL,
      ),
    ).toBe(true);
    expect(
      isOptionsPageSender(
        { id: EXT_ID, url: `${OPTIONS_URL}?profile=or`, frameId: 0 },
        EXT_ID,
        OPTIONS_URL,
      ),
    ).toBe(true);

    // Reject popup, offscreen, pdf-viewer, missing url, iframe, spoofed prefix, foreign extension
    expect(
      isOptionsPageSender({ id: EXT_ID, url: `${EXT_ORIGIN}popup.html`, frameId: 0 }, EXT_ID, OPTIONS_URL),
    ).toBe(false);
    expect(
      isOptionsPageSender({ id: EXT_ID, url: `${EXT_ORIGIN}offscreen.html`, frameId: 0 }, EXT_ID, OPTIONS_URL),
    ).toBe(false);
    expect(
      isOptionsPageSender({ id: EXT_ID, url: `${EXT_ORIGIN}pdf-viewer.html`, frameId: 0 }, EXT_ID, OPTIONS_URL),
    ).toBe(false);
    expect(
      isOptionsPageSender({ id: EXT_ID, url: `${OPTIONS_URL}.evil.html`, frameId: 0 }, EXT_ID, OPTIONS_URL),
    ).toBe(false);
    expect(
      isOptionsPageSender({ id: EXT_ID, url: undefined, frameId: 0 }, EXT_ID, OPTIONS_URL),
    ).toBe(false);
    expect(
      isOptionsPageSender({ id: EXT_ID, url: OPTIONS_URL, frameId: 1 }, EXT_ID, OPTIONS_URL),
    ).toBe(false);
    expect(
      isOptionsPageSender({ id: 'other-ext', url: OPTIONS_URL, frameId: 0 }, EXT_ID, OPTIONS_URL),
    ).toBe(false);
  });

  it('allows top-level extension pages via isExtensionPageSender while rejecting webpages and subframes', () => {
    expect(
      isExtensionPageSender({ id: EXT_ID, url: `${EXT_ORIGIN}popup.html`, frameId: 0 }, EXT_ID, EXT_ORIGIN),
    ).toBe(true);
    expect(
      isExtensionPageSender(
        { id: EXT_ID, url: `${EXT_ORIGIN}pdf-viewer.html?src=x`, frameId: 0 },
        EXT_ID,
        EXT_ORIGIN,
      ),
    ).toBe(true);
    expect(
      isExtensionPageSender(
        { id: EXT_ID, url: 'https://example.com/article', frameId: 0 },
        EXT_ID,
        EXT_ORIGIN,
      ),
    ).toBe(false);
    expect(
      isExtensionPageSender(
        { id: EXT_ID, url: `${EXT_ORIGIN}popup.html`, frameId: 2 },
        EXT_ID,
        EXT_ORIGIN,
      ),
    ).toBe(false);
  });
});
