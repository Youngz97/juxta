import { describe, expect, it } from 'vitest';
import {
  isNetflixHost,
  matchesSubtitleTargetLang,
  parseNetflixWatchId,
} from '@/lib/subtitles/platforms';
import {
  parseStructuredSubtitlePayload,
  parseTtmlSubtitles,
  parseTtmlTimestampMs,
  parseWebVttSubtitles,
  sniffSubtitleBytes,
  sniffSubtitleText,
} from '@/lib/subtitles/ttml-vtt';

describe('sniffSubtitleBytes & sniffSubtitleText', () => {
  it('recognizes UTF-8 BOM TTML and WebVTT while rejecting MP4/CMAF video segments', () => {
    const ttmlWithBom = new Uint8Array([
      0xef,
      0xbb,
      0xbf,
      ...new TextEncoder().encode('<?xml version="1.0" encoding="UTF-8"?><tt xml:lang="en"></tt>'),
    ]);
    expect(sniffSubtitleBytes(ttmlWithBom)).toBe('ttml');

    const vttBytes = new TextEncoder().encode('WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nHello');
    expect(sniffSubtitleBytes(vttBytes)).toBe('vtt');

    // Simulated MP4/CMAF `ftyp` / `moof` box header from Netflix nflxvideo.net video stream
    const mp4Box = new Uint8Array([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x64, 0x61, 0x73, 0x68,
    ]);
    expect(sniffSubtitleBytes(mp4Box)).toBeNull();
    expect(sniffSubtitleText('{"events":[]}')).toBeNull();
  });
});

describe('parseTtmlSubtitles (Netflix NFLX-TT / DFXP)', () => {
  it('parses ttp:tickRate ticks, strips Japanese furigana ruby text, and merges simultaneous cues', () => {
    const netflixTtml = `<?xml version="1.0" encoding="UTF-8"?>
      <tt xmlns="http://www.w3.org/ns/ttml"
          xmlns:ttp="http://www.w3.org/ns/ttml#parameter"
          xmlns:tts="http://www.w3.org/ns/ttml#styling"
          ttp:tickRate="10000000"
          xml:lang="ja">
        <body>
          <div>
            <p xml:id="subtitle0" begin="12500000t" end="35000000t">
              <span tts:ruby="container"><span tts:ruby="base">東京</span><span tts:ruby="text">とうきょう</span></span>へ行こう<br/>今すぐに！
            </p>
            <p xml:id="subtitle1" begin="50000000t" end="75000000t" region="top">[看板]</p>
            <p xml:id="subtitle2" begin="50200000t" end="75000000t" region="bottom">- こんにちは<br/>- ようこそ</p>
          </div>
        </body>
      </tt>`;

    const parsed = parseTtmlSubtitles(netflixTtml);
    expect(parsed).not.toBeNull();
    expect(parsed!.lang).toBe('ja');
    expect(parsed!.isForced).toBe(false);
    expect(parsed!.cues).toHaveLength(2);

    // Furigana `とうきょう` stripped cleanly without duplicating `東京`
    expect(parsed!.cues[0]).toMatchObject({
      startMs: 1250,
      endMs: 3500,
      text: '東京へ行こう 今すぐに！',
    });

    // Simultaneous top sign + bottom two-speaker dialogue merged into a single monotonic cue
    expect(parsed!.cues[1]).toMatchObject({
      startMs: 5000,
      endMs: 7500,
      text: '[看板] - こんにちは - ようこそ',
    });
  });

  it('supports clock, frame, and duration timestamps and flags forced-narrative tracks', () => {
    expect(parseTtmlTimestampMs('00:01:02.345', 10_000_000, 24)).toBe(62_345);
    expect(parseTtmlTimestampMs('00:00:10:12', 10_000_000, 24)).toBe(10_500);
    expect(parseTtmlTimestampMs('4.2s', 10_000_000, 24)).toBe(4200);

    const forcedXml = `<tt xml:lang="en" ttp:frameRate="24" forcedNarrative="true">
      <body><div>
        <p begin="00:00:05:00" dur="2.5s">MEANWHILE IN PARIS</p>
      </div></body>
    </tt>`;
    const parsed = parseStructuredSubtitlePayload(forcedXml);
    expect(parsed?.isForced).toBe(true);
    expect(parsed?.cues[0]).toMatchObject({
      startMs: 5000,
      endMs: 7500,
      text: 'MEANWHILE IN PARIS',
    });
  });
});

describe('parseWebVttSubtitles', () => {
  it('parses WebVTT headers, strips cue classes/voices, and ignores STYLE/NOTE blocks', () => {
    const vtt = `WEBVTT
Kind: captions
Language: en-US

STYLE
::cue(.bg_transparent) { background: transparent; }

NOTE This is a comment block

1
00:00:01.200 --> 00:00:04.000 align:middle line:84%
<c.bg_transparent>Winter is coming,</c>
<v Eddard>and the night is dark &amp; cold.</v>

00:05.500 --> 00:07.800
Short MM:SS timestamp.`;

    const parsed = parseWebVttSubtitles(vtt);
    expect(parsed).not.toBeNull();
    expect(parsed!.lang).toBe('en-US');
    expect(parsed!.cues).toEqual([
      {
        index: 0,
        startMs: 1200,
        endMs: 4000,
        text: 'Winter is coming, and the night is dark & cold.',
        status: 'idle',
      },
      {
        index: 1,
        startMs: 5500,
        endMs: 7800,
        text: 'Short MM:SS timestamp.',
        status: 'idle',
      },
    ]);
  });
});

describe('Netflix host, watch URL, and language helpers', () => {
  it('parses /watch/<id> URLs and distinguishes Simplified vs Traditional Chinese tracks', () => {
    expect(isNetflixHost('www.netflix.com')).toBe(true);
    expect(isNetflixHost('netflix.com')).toBe(true);
    expect(isNetflixHost('notnetflix.com')).toBe(false);

    expect(parseNetflixWatchId('https://www.netflix.com/watch/80057281?trackId=13752289')).toBe(
      '80057281',
    );
    expect(parseNetflixWatchId('https://www.netflix.com/browse')).toBeNull();

    expect(matchesSubtitleTargetLang('zh-Hans', 'zh-CN')).toBe(true);
    expect(matchesSubtitleTargetLang('zh-CN', 'zh-CN')).toBe(true);
    expect(matchesSubtitleTargetLang('zh-Hant', 'zh-CN')).toBe(false);
    expect(matchesSubtitleTargetLang('en-US', 'en')).toBe(true);
    expect(matchesSubtitleTargetLang('ja', 'ja')).toBe(true);
  });
});
