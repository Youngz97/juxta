import { describe, expect, it } from 'vitest';

import { createDefaultSettings } from '@/lib/settings/defaults';
import { applySitePolicyToSettings } from '@/lib/settings/storage';
import { createEmbedOptInGuard } from '@/lib/subtitles/platforms';

describe('youtube-embed opt-in guard', () => {
  it('keeps third-party embed subtitles disabled on initial load and SETTINGS_CHANGED until explicit opt-in', () => {
    const guard = createEmbedOptInGuard();
    const globalEnabled = createDefaultSettings();
    globalEnabled.subtitle.enabled = true;

    // Initial load: disabled despite global subtitle.enabled = true
    expect(guard.isOptedIn()).toBe(false);
    expect(guard.apply(applySitePolicyToSettings(globalEnabled, 'youtube.com')).subtitle.enabled).toBe(false);

    // Another tab triggers SETTINGS_CHANGED (e.g. changing display mode or target language)
    const updatedBroadcast = { ...globalEnabled, targetLang: 'ja' as const };
    const afterBroadcast = guard.apply(applySitePolicyToSettings(updatedBroadcast, 'youtube.com'));
    expect(afterBroadcast.subtitle.enabled).toBe(false);
    expect(afterBroadcast.targetLang).toBe('ja');

    // User clicks the embed player toggle to opt in
    guard.setOptedIn(true);
    expect(guard.isOptedIn()).toBe(true);
    expect(guard.apply(applySitePolicyToSettings(updatedBroadcast, 'youtube.com')).subtitle.enabled).toBe(true);

    // Even after opting in, a 'never' site policy still takes precedence
    const withNeverPolicy = {
      ...updatedBroadcast,
      sitePolicies: { ...updatedBroadcast.sitePolicies, 'youtube.com': 'never' as const },
    };
    expect(guard.apply(applySitePolicyToSettings(withNeverPolicy, 'youtube.com')).subtitle.enabled).toBe(false);

    // User clicks toggle off inside the iframe: future broadcasts stay disabled again
    guard.setOptedIn(false);
    expect(guard.apply(applySitePolicyToSettings(globalEnabled, 'youtube.com')).subtitle.enabled).toBe(false);
  });
});
