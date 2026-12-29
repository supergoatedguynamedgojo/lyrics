import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseBestLyrics,
  parseLrcLyrics,
  parsePlainLyrics,
  parseYrcLyrics,
  splitWordIntoSyllables,
  formatTimeMs,
} from './lyricsParser';
import {
  analyzeSongStructure,
  classifyLyricMood,
  computeDynamicFontSize,
  findActiveLineState,
} from './lyricAnalyzer';
import { harmonizeCoverRgb, deriveThemeFromTitle } from './coverPalette';
import {
  assignWordRoles,
  computeConstellationPath,
  computeCurvedLensLineLayout,
  computeSquareWordLayout,
  computeWordLensFocus,
  matchWordGlyph,
  partitionWordsIntoRows,
} from './posterLayout';
import { buildTrackFromRawLyrics, resolveTrackFromResponse } from './rawLyricsToTrack';

test('splitWordIntoSyllables preserves full word reconstruction', () => {
  const words = ['constellation', 'burning', 'fire', 'water', 'ocean', 'shine', 'a'];
  for (const w of words) {
    const parts = splitWordIntoSyllables(w);
    assert.ok(parts.length >= 1, `expected parts for ${w}`);
    assert.equal(parts.join(''), w, `reconstruction mismatch for ${w}`);
  }
});

test('parseYrcLyrics parses syllable-synced NetEase YRC and prioritizes syllable tier', () => {
  const yrc = [
    '[1000,3000](1000,300,0)Bur(1300,350,0)ning (1650,400,0)bright(2050,500,0)er',
    '[4200,2800](4200,400,0)Hold (4600,400,0)the (5000,600,0)flame',
  ].join('\n');

  const res = parseYrcLyrics(yrc, 10_000);
  assert.ok(res);
  assert.equal(res.syncTier, 'syllable');
  assert.equal(res.isEstimatedTiming, false);
  assert.equal(res.lines.length, 2);
  assert.equal(res.lines[0].words[0].syllables.length, 2);
  assert.equal(res.lines[0].words[0].syllables[0].text, 'Bur');
});

test('parseLrcLyrics detects enhanced syllable tags and standard time-synced LRC', () => {
  const elrc = [
    '[00:02.00]<00:02.00>Mid<00:02.40>night <00:02.90>stars',
    '[00:05.50]<00:05.50>Shining <00:06.20>bright',
  ].join('\n');
  const parsedElrc = parseLrcLyrics(elrc, 12_000);
  assert.ok(parsedElrc);
  assert.equal(parsedElrc.syncTier, 'syllable');
  assert.equal(parsedElrc.lines[0].words[0].syllables.length, 2);

  const stdLrc = [
    '[00:01.00]Walking in the rain',
    '[00:04.50]Under ocean blue',
    '[00:08.00]Tides are calling home',
  ].join('\n');
  const parsedStd = parseLrcLyrics(stdLrc, 15_000);
  assert.ok(parsedStd);
  assert.equal(parsedStd.syncTier, 'line');
  assert.equal(parsedStd.lines.length, 3);
  assert.ok(parsedStd.lines[0].words.length >= 4);
});

test('parseBestLyrics respects priority: yrc > enhancedLrc > lrc > plain', () => {
  const res = parseBestLyrics({
    yrc: '[1000,2000](1000,300,0)Hea(1300,300,0)ven (1600,400,0)falls\n[3200,2000](3200,500,0)Stay (3700,500,0)close',
    lrc: '[00:01.00]Fallback line\n[00:03.00]Another line',
    plain: 'Plain line one\nPlain line two',
  });
  assert.equal(res.syncTier, 'syllable');
  assert.equal(res.lines[0].text, 'Heaven falls');

  const plainRes = parsePlainLyrics('First line\nSecond line\nThird line', 30_000);
  assert.equal(plainRes.syncTier, 'plain');
  assert.equal(plainRes.isEstimatedTiming, true);
  assert.equal(plainRes.lines.length, 3);
});

test('analyzeSongStructure identifies recurring chorus as top highlight', () => {
  const raw = [
    '[00:01.00]Quiet evening settles down',
    '[00:05.00]Shadows gather on the street',
    '[00:09.00]Wait until the spark arrives',
    '[00:13.00]Hold the flame tonight!',
    '[00:17.00]Burn through the dark sky!',
    '[00:21.00]We rise above the ash!',
    '[00:26.00]Walking slowly through the haze',
    '[00:30.00]Listening to distant rain',
    '[00:34.00]Hold the flame tonight!',
    '[00:38.00]Burn through the dark sky!',
    '[00:42.00]We rise above the ash!',
    '[00:48.00]Soft embers fade away',
  ].join('\n');

  const parsed = parseLrcLyrics(raw, 55_000);
  assert.ok(parsed);
  const analyzed = analyzeSongStructure(parsed.lines, parsed.durationMs);
  assert.ok(analyzed.highlights.length >= 1);
  assert.ok(analyzed.lines.some((l) => l.isPeak));
});

test('classifyLyricMood picks matching atmosphere from keywords', () => {
  const oceanParsed = parsePlainLyrics(
    'Deep ocean waves and blue tide\nRain falls on the river mist\nDrowning under silver water',
    30_000
  );
  assert.equal(classifyLyricMood(oceanParsed.lines).mode, 'tide');

  const spaceParsed = parsePlainLyrics(
    'Stars and moon across the galaxy\nConstellation orbit in the midnight sky\nComet light in outer space',
    30_000
  );
  assert.equal(classifyLyricMood(spaceParsed.lines).mode, 'constellation');
});

test('computeDynamicFontSize scales short hooks larger than long verses', () => {
  const shortSize = computeDynamicFontSize('HOLD ON', 1440, 900, true, 'cinema', 1);
  const longSize = computeDynamicFontSize(
    'Every single shadow fades into the distant midnight horizon',
    1440,
    900,
    false,
    'cinema',
    1
  );
  assert.ok(shortSize > longSize, `Expected ${shortSize} > ${longSize}`);
});

test('findActiveLineState and formatTimeMs handle boundaries accurately', () => {
  const parsed = parseLrcLyrics('[00:02.00]Line one\n[00:06.00]Line two', 12_000);
  assert.ok(parsed);
  assert.equal(findActiveLineState(parsed.lines, 500).activeIndex, -1);
  assert.equal(findActiveLineState(parsed.lines, 2500).activeIndex, 0);
  assert.equal(findActiveLineState(parsed.lines, 2500).isBetween, false);
  assert.equal(formatTimeMs(65_000), '1:05');
  assert.equal(formatTimeMs(-500), '0:00');
});

test('harmonizeCoverRgb clamps extreme luminance and keeps vibrant dark-friendly accent', () => {
  const darkSample = harmonizeCoverRgb(5, 8, 12);
  assert.ok(darkSample.light >= 52 && darkSample.light <= 68);
  assert.match(darkSample.hex, /^#[0-9a-f]{6}$/i);

  const brightSample = harmonizeCoverRgb(255, 255, 255);
  assert.ok(brightSample.light >= 52 && brightSample.light <= 68);
  assert.ok(brightSample.sat >= 24);

  const derived = deriveThemeFromTitle('Starlight Meridian', 'Kaelen North', 'constellation');
  assert.match(derived.glowRgba(0.5), /^rgba\(\d+, \d+, \d+, 0\.500\)$/);
});

test('computeSquareWordLayout keeps words in reading order inside one square with varied sizes, rotation, 3D depth, and no boxed role', () => {
  const parsed = parseLrcLyrics('[00:01.00]Embers fall across the open floor', 10_000);
  assert.ok(parsed);
  const line = parsed.lines[0];
  const rows = partitionWordsIntoRows(line.words);
  const flatText = rows.flat().map((w) => w.text);
  assert.deepEqual(flatText, line.words.map((w) => w.text));
  assert.ok(rows.length >= 2 && rows.length <= 4);

  const roles = assignWordRoles(line.words, false);
  assert.ok(roles.includes('hero'));
  assert.ok(!roles.includes('boxed'), 'Lens/Poster should not assign boxed rectangle highlight');

  const box = 480;
  const layout = computeSquareWordLayout(
    line,
    720,
    450,
    box,
    false,
    1,
    (text, fontSize) => text.length * fontSize * 0.56
  );

  assert.equal(layout.words.length, line.words.length);
  const heroWord = layout.words.find((w) => w.role === 'hero');
  const smallWord = layout.words.find((w) => w.role === 'small');
  assert.ok(heroWord && smallWord, 'Expected both hero and small words in square poster layout');
  assert.ok(heroWord.fontSize > smallWord.fontSize * 1.4, `Expected hero (${heroWord.fontSize}) to dominate small (${smallWord.fontSize})`);
  assert.ok(layout.words.some((w) => Math.abs(w.rotationRad) > 0.005), 'Expected subtle rotation on some words');
  for (const w of layout.words) {
    assert.ok(w.x >= layout.bounds.x - 16 && w.x + w.width <= layout.bounds.x + layout.bounds.size + 16);
    assert.ok(Math.abs(w.rotationRad) <= 0.08, `Rotation too steep: ${w.rotationRad}`);
    assert.ok(w.depth > 0.3 && w.depth <= 1.0, `Expected positive 3D depth: ${w.depth}`);
  }
});

test('computeWordLensFocus blurs upcoming words more strongly than played words', () => {
  const active = computeWordLensFocus(2, 2, false);
  const past = computeWordLensFocus(1, 2, false);
  const upcoming = computeWordLensFocus(3, 2, false);
  const farUpcoming = computeWordLensFocus(5, 2, false);

  assert.equal(active.blurPx, 0);
  assert.equal(active.opacity, 1);
  assert.equal(active.zLift, 1);

  assert.equal(past.state, 'past');
  assert.equal(upcoming.state, 'upcoming');
  assert.ok(past.blurPx < upcoming.blurPx, `Expected past blur (${past.blurPx}) < upcoming blur (${upcoming.blurPx})`);
  assert.ok(past.opacity > upcoming.opacity, `Expected past opacity (${past.opacity}) > upcoming opacity (${upcoming.opacity})`);
  assert.ok(farUpcoming.blurPx >= upcoming.blurPx);
});

test('computeCurvedLensLineLayout keeps words on one horizontal line tilted in 3D right', () => {
  const parsed = parseLrcLyrics('[00:01.00]Stay right here inside the glow', 10_000);
  assert.ok(parsed);
  const res = computeCurvedLensLineLayout(
    parsed.lines[0],
    1440,
    900,
    1,
    1,
    (text, fontSize) => text.length * fontSize * 0.56
  );

  assert.equal(res.words.length, parsed.lines[0].words.length);
  for (let i = 0; i < res.words.length; i++) {
    assert.equal(res.words[i].row, 0, 'Expected all Lens words on one single line');
    assert.ok(res.words[i].skewY < 0, `Expected 3D tilt-right skewY < 0, got ${res.words[i].skewY}`);
    if (i > 0) {
      assert.ok(
        res.words[i].centerX > res.words[i - 1].centerX,
        'Expected left-to-right horizontal order'
      );
      assert.ok(
        res.words[i].perspectiveScale <= res.words[i - 1].perspectiveScale + 0.001,
        'Expected upcoming words receding right to shrink in 3D perspective'
      );
    }
  }
});

test('computeConstellationPath plots words sequentially across the sky', () => {
  const parsed = parseLrcLyrics('[00:01.00]Turn down the lights', 10_000);
  assert.ok(parsed);
  const nodes = computeConstellationPath(parsed.lines[0], 1440, 900, 1);
  assert.equal(nodes.length, 4);
  for (let i = 1; i < nodes.length; i++) {
    assert.ok(nodes[i].starX > nodes[i - 1].starX, 'Expected left-to-right singing order');
  }
});

test('buildTrackFromRawLyrics converts raw Rust NetEase YRC payload into syllable-synced SongTrack', () => {
  const yrc = [
    '[1000,3000](1000,300,0)Star(1300,350,0)light (1650,400,0)falls',
    '[4200,2800](4200,400,0)Through (4600,400,0)the (5000,600,0)glass',
  ].join('\n');

  const track = buildTrackFromRawLyrics({
    title: 'Starlight Glass',
    artist: 'Test Artist',
    durationMs: 120_000,
    source: 'NetEase YRC',
    yrc,
  });

  assert.ok(track);
  assert.equal(track.syncTier, 'syllable');
  assert.equal(track.source, 'NetEase YRC');
  assert.equal(track.lines.length, 2);
  assert.equal(track.lines[0].words[0].syllables.length, 2);

  const viaResolver = resolveTrackFromResponse({
    track: null,
    rawLyrics: {
      title: 'Starlight Glass',
      artist: 'Test Artist',
      durationMs: 120_000,
      yrc,
    },
  });
  assert.ok(viaResolver);
  assert.equal(viaResolver.syncTier, 'syllable');
});

test('matchWordGlyph maps iconic lyric words and Lens mode assigns boxed anchor role', () => {
  assert.equal(matchWordGlyph('time'), 'clock');
  assert.equal(matchWordGlyph('love!'), 'heart');
  assert.equal(matchWordGlyph('burn'), 'flame');
  assert.equal(matchWordGlyph('stars'), 'star');
  assert.equal(matchWordGlyph('song'), 'note');
  assert.equal(matchWordGlyph('rain'), 'drop');
  assert.equal(matchWordGlyph('moon'), 'moon');
  assert.equal(matchWordGlyph('glow'), 'sun');
  assert.equal(matchWordGlyph('chair'), null);

  const parsed = parseLrcLyrics('[00:01.00]on time Stay', 8_000);
  assert.ok(parsed);
  const lensRoles = assignWordRoles(parsed.lines[0].words, true);
  assert.equal(lensRoles[0], 'small');
  assert.equal(lensRoles[1], 'hero');
  assert.equal(lensRoles[2], 'boxed');
});
