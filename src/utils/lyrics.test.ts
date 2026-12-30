import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseBestLyrics,
  parseKrcLyrics,
  parseLrcLyrics,
  parseLyricsfileYaml,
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
import {
  buildAnalogousPalette,
  deriveThemeFromTitle,
  extractPaletteFromPixels,
  harmonizeCoverRgb,
} from './coverPalette';
import {
  assignWordRoles,
  computeConstellationEdges,
  computeConstellationPath,
  computeCurvedLensLineLayout,
  computeLensFlowSlot,
  computeSquareWordLayout,
  computeWordLensFocus,
  groupWordsIntoLensRows,
  matchWordGlyph,
  partitionWordsIntoRows,
  selectLensWindowIndices,
  selectLensWindowRows,
} from './posterLayout';
import { buildTrackFromRawLyrics, resolveTrackFromResponse } from './rawLyricsToTrack';
import {
  computeConstellationEnvelope,
  computeLineState,
  computeStarReveal,
  computeSyllableState,
  computeWordState,
  getSyncDisplayMode,
  getSyncTierLabel,
  syncTierRank,
} from './syncDisplay';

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
  assert.equal(matchWordGlyph('lights'), 'bulb');
  assert.equal(matchWordGlyph('down'), 'arrowDown');
  assert.equal(matchWordGlyph('low'), 'arrowDown');
  assert.equal(matchWordGlyph('rise'), 'arrowUp');
  assert.equal(matchWordGlyph('chair'), null);

  const parsed = parseLrcLyrics('[00:01.00]on time Stay', 8_000);
  assert.ok(parsed);
  const lensRoles = assignWordRoles(parsed.lines[0].words, true);
  assert.equal(lensRoles[0], 'small');
  assert.equal(lensRoles[1], 'hero');
  assert.equal(lensRoles[2], 'boxed');
});

test('parseBestLyrics strictly prefers syllable > word > line > plain across all sources', () => {
  // Word-only YRC (no split syllables) MUST lose to syllable-synced enhancedLrc
  const wordOnlyYrc = [
    '[1000,2000](1000,500,0)Falling (1500,500,0)down',
    '[3200,2000](3200,500,0)Bright (3700,500,0)lights',
  ].join('\n');
  const syllableElrc = [
    '[00:01.00]<00:01.00>Fal<00:01.25>ling <00:01.55>down',
    '[00:03.20]<00:03.20>Bright <00:03.70>lights',
  ].join('\n');
  const res = parseBestLyrics({
    yrc: wordOnlyYrc,
    enhancedLrc: syllableElrc,
    lrc: '[00:01.00]Falling down\n[00:03.20]Bright lights',
    plain: 'Falling down\nBright lights',
  });
  assert.equal(res.syncTier, 'syllable');
  assert.equal(res.lines[0].words[0].syllables.length, 2);

  // Word-only YRC beats standard line-synced LRC
  const wordVsLine = parseBestLyrics({
    yrc: wordOnlyYrc,
    lrc: '[00:01.00]Falling down\n[00:03.20]Bright lights',
  });
  assert.equal(wordVsLine.syncTier, 'word');

  // klyric syllable beats standard LRC
  const klyricSyll = [
    '[1000,2000](1000,300,0)Mid(1300,300,0)night (1600,400,0)glow',
    '[3200,2000](3200,500,0)Stay (3700,500,0)here',
  ].join('\n');
  const kRes = parseBestLyrics({
    klyric: klyricSyll,
    lrc: '[00:01.00]Midnight glow\n[00:03.20]Stay here',
  });
  assert.equal(kRes.syncTier, 'syllable');

  // Ordering sanity
  assert.ok(syncTierRank('syllable') > syncTierRank('word'));
  assert.ok(syncTierRank('word') > syncTierRank('line'));
  assert.ok(syncTierRank('line') > syncTierRank('plain'));

  assert.equal(getSyncDisplayMode('syllable'), 'syllable');
  assert.equal(getSyncDisplayMode('word'), 'word');
  assert.equal(getSyncDisplayMode('line'), 'line');
  assert.equal(getSyncDisplayMode('plain'), 'line');
  assert.equal(getSyncTierLabel('syllable'), 'Syllable Sync');
  assert.equal(getSyncTierLabel('word'), 'Word Sync');
  assert.equal(getSyncTierLabel('line'), 'Line Sync');
});

test('syllable, word, and line timing states distinguish upcoming, active, and past accurately', () => {
  const syl = { startMs: 1000, endMs: 1400 };
  assert.equal(computeSyllableState(syl, 800).state, 'upcoming');
  const mid = computeSyllableState(syl, 1200);
  assert.equal(mid.state, 'active');
  assert.ok(mid.progress > 0.49 && mid.progress < 0.51);
  assert.ok(mid.pulse > 0.99);
  assert.equal(computeSyllableState(syl, 1500).state, 'past');

  assert.equal(computeWordState({ startMs: 500, endMs: 1500 }, 1000).state, 'active');
  assert.equal(computeLineState({ startMs: 1000, endMs: 4000 }, 4500).state, 'past');
});

test('computeConstellationEnvelope and computeStarReveal drive smooth fade-in, hold, and fade-out', () => {
  const startEnv = computeConstellationEnvelope(0, 4000, 6500, 1000);
  assert.equal(startEnv.alpha, 0);
  assert.equal(startEnv.fadePhase, 'in');
  assert.ok(startEnv.driftY > 0);

  const holdEnv = computeConstellationEnvelope(1.2, 4000, 6500, 2200);
  assert.ok(holdEnv.alpha > 0.98);
  assert.equal(holdEnv.fadePhase, 'hold');
  assert.ok(holdEnv.threadProgress > 0.98);

  const outEnv = computeConstellationEnvelope(3.7, 4000, 6500, 4700);
  assert.ok(outEnv.alpha < 0.35, `Expected fade-out during long pause, got ${outEnv.alpha}`);
  assert.equal(outEnv.fadePhase, 'out');
  assert.ok(outEnv.driftY < 0);

  const firstStar = computeStarReveal(0.15, 0, 5);
  const lastStar = computeStarReveal(0.15, 4, 5);
  assert.ok(firstStar.alpha > lastStar.alpha, 'Expected staggered star reveal left to right');
  const settledStar = computeStarReveal(1.0, 4, 5);
  assert.equal(settledStar.alpha, 1);
  assert.equal(settledStar.scale, 1);
});

test('parseLyricsfileYaml handles word timings, syllable trailing spaces, quotes, plain fallback, and instrumental', () => {
  const wordYaml = [
    'version: "1.0"',
    'metadata:',
    '  title: "Night: Glow"',
    '  duration_ms: 95000',
    '  instrumental: false',
    'lines:',
    '  - text: "Don\'t fade away"',
    '    start_ms: 1000',
    '    end_ms: 3600',
    '    words:',
    '      - text: "Don\'t"',
    '        start_ms: 1000',
    '        end_ms: 1600',
    '      - text: "fade"',
    '        start_ms: 1700',
    '        end_ms: 2500',
    '      - text: "away"',
    '        start_ms: 2600',
    '        end_ms: 3600',
    '  - text: "Hold the light"',
    '    start_ms: 4000',
    '    end_ms: 6200',
    '    words:',
    '      - text: "Hold"',
    '        start_ms: 4000',
    '        end_ms: 4700',
    '      - text: "the"',
    '        start_ms: 4800',
    '        end_ms: 5200',
    '      - text: "light"',
    '        start_ms: 5300',
    '        end_ms: 6200',
  ].join('\n');

  const parsedWord = parseLyricsfileYaml(wordYaml, 60_000);
  assert.ok(parsedWord);
  assert.equal(parsedWord.syncTier, 'word');
  assert.equal(parsedWord.isEstimatedTiming, false);
  assert.equal(parsedWord.durationMs, 95_000);
  assert.equal(parsedWord.lines[0].text, "Don't fade away");
  assert.equal(parsedWord.lines[0].words.length, 3);
  assert.equal(parsedWord.lines[0].words[1].startMs, 1700);

  // Space-delimited syllable chunks inside Lyricsfile YAML promote to syllable tier
  const syllYaml = [
    'version: "1.0"',
    'lines:',
    '  - text: "Falling stars"',
    '    start_ms: 1000',
    '    words:',
    '      - text: "Fal"',
    '        start_ms: 1000',
    '        end_ms: 1300',
    '      - text: "ling "',
    '        start_ms: 1300',
    '        end_ms: 1700',
    '      - text: "stars"',
    '        start_ms: 1750',
    '        end_ms: 2400',
    '  - text: "Stay here"',
    '    start_ms: 3000',
    '    words:',
    '      - text: "Stay "',
    '        start_ms: 3000',
    '        end_ms: 3500',
    '      - text: "here"',
    '        start_ms: 3550',
    '        end_ms: 4200',
  ].join('\n');

  const parsedSyll = parseLyricsfileYaml(syllYaml, 30_000);
  assert.ok(parsedSyll);
  assert.equal(parsedSyll.syncTier, 'syllable');
  assert.equal(parsedSyll.lines[0].words[0].text, 'Falling');
  assert.equal(parsedSyll.lines[0].words[0].syllables.length, 2);

  // Plain fallback inside Lyricsfile YAML
  const plainYaml = [
    'version: "1.0"',
    'plain: |',
    '  First line in plain',
    '  Second line in plain',
  ].join('\n');
  const parsedPlain = parseLyricsfileYaml(plainYaml, 20_000);
  assert.ok(parsedPlain);
  assert.equal(parsedPlain.syncTier, 'plain');
  assert.equal(parsedPlain.lines.length, 2);

  // Instrumental track returns null
  const instYaml = ['version: "1.0"', 'metadata:', '  instrumental: true'].join('\n');
  assert.equal(parseLyricsfileYaml(instYaml, 60_000), null);

  // Priority: word-synced Lyricsfile YAML beats standard LRC
  const best = parseBestLyrics({
    lyricsfile: wordYaml,
    lrc: '[00:01.00]Line one\n[00:04.00]Line two',
  });
  assert.equal(best.syncTier, 'word');
  assert.equal(best.lines[0].text, "Don't fade away");

  // Priority: syllable-synced YRC beats word-only Lyricsfile YAML
  const syllYrc = [
    '[1000,2000](1000,300,0)Fal(1300,300,0)ling (1600,400,0)down',
    '[3200,2000](3200,500,0)Stay (3700,500,0)here',
  ].join('\n');
  const bestSyll = parseBestLyrics({
    yrc: syllYrc,
    lyricsfile: wordYaml,
    lrc: '[00:01.00]Line one\n[00:04.00]Line two',
  });
  assert.equal(bestSyll.syncTier, 'syllable');

  // buildTrackFromRawLyrics labels LRCLIB Lyricsfile accurately
  const built = buildTrackFromRawLyrics({
    title: 'Night Glow',
    artist: 'Test Artist',
    durationMs: 95_000,
    lyricsfile: wordYaml,
  });
  assert.ok(built);
  assert.equal(built.syncTier, 'word');
  assert.equal(built.source, 'LRCLIB Lyricsfile');
});

test('parseKrcLyrics parses KuGou syllable timings and buildTrackFromRawLyrics labels multi-API sources', () => {
  const krc = [
    '[1000,2400]<0,300,0>Mid<300,350,0>night <650,400,0>glow',
    '[3800,2000]<0,450,0>Stay <450,550,0>close',
  ].join('\n');

  const parsed = parseKrcLyrics(krc, 20_000);
  assert.ok(parsed);
  assert.equal(parsed.syncTier, 'syllable');
  assert.equal(parsed.isEstimatedTiming, false);
  assert.equal(parsed.lines.length, 2);
  assert.equal(parsed.lines[0].words[0].text, 'Midnight');
  assert.equal(parsed.lines[0].words[0].syllables.length, 2);
  assert.equal(parsed.lines[0].words[0].syllables[0].startMs, 1000);
  assert.equal(parsed.lines[0].words[0].syllables[1].startMs, 1300);

  // KRC beats standard LRC & QQ LRC
  const best = parseBestLyrics({
    krc,
    qqLrc: '[00:01.00]Midnight glow\n[00:03.80]Stay close',
    lrc: '[00:01.00]Midnight glow\n[00:03.80]Stay close',
  });
  assert.equal(best.syncTier, 'syllable');

  const builtKrc = buildTrackFromRawLyrics({
    title: 'Midnight Glow',
    artist: 'Test Artist',
    durationMs: 20_000,
    krc,
  });
  assert.ok(builtKrc);
  assert.equal(builtKrc.syncTier, 'syllable');
  assert.equal(builtKrc.source, 'KuGou KRC');

  const builtQq = buildTrackFromRawLyrics({
    title: 'Midnight Glow',
    artist: 'Test Artist',
    durationMs: 20_000,
    qqLrc: '[00:01.00]Midnight glow\n[00:03.80]Stay close',
  });
  assert.ok(builtQq);
  assert.equal(builtQq.syncTier, 'line');
  assert.equal(builtQq.source, 'QQ Music');
});

test('computeSquareWordLayout Lens mode produces straight uniform rows with zero per-word rotation', () => {
  const parsed = parseLrcLyrics('[00:01.00]Dancing under bright electric midnight skies', 12_000);
  assert.ok(parsed);
  const layout = computeSquareWordLayout(
    parsed.lines[0],
    720,
    450,
    520,
    true,
    1,
    (text, fontSize) => text.length * fontSize * 0.54
  );

  assert.equal(layout.words.length, parsed.lines[0].words.length);
  const byRow = new Map<number, typeof layout.words>();
  for (const w of layout.words) {
    assert.equal(w.rotationRad, 0, `Expected 0 rotation in Lens mode for "${w.text}"`);
    assert.equal(w.scaleX, 1, `Expected uniform scaleX in Lens mode for "${w.text}"`);
    const list = byRow.get(w.row) ?? [];
    list.push(w);
    byRow.set(w.row, list);
  }
  for (const [row, words] of byRow.entries()) {
    const baseY = words[0].y;
    const baseFont = words[0].fontSize;
    for (const w of words) {
      assert.ok(Math.abs(w.y - baseY) < 0.01, `Row ${row} baseline mismatch: ${w.y} vs ${baseY}`);
      assert.ok(
        Math.abs(w.fontSize - baseFont) < 0.01,
        `Row ${row} fontSize mismatch: ${w.fontSize} vs ${baseFont}`
      );
    }
  }
});

test('computeSyllableState and computeWordState use exact [startMs, endMs) boundaries with zero dead frame', () => {
  const s0 = { startMs: 1000, endMs: 1300 };
  const s1 = { startMs: 1300, endMs: 1650 };

  assert.equal(computeSyllableState(s0, 999).state, 'upcoming');
  assert.equal(computeSyllableState(s0, 1000).state, 'active');
  assert.equal(computeSyllableState(s0, 1300).state, 'past');
  assert.equal(computeSyllableState(s1, 1300).state, 'active');
  assert.equal(computeSyllableState(s1, 1650).state, 'past');

  assert.equal(computeWordState({ startMs: 2000, endMs: 2600 }, 2000).state, 'active');
  assert.equal(computeWordState({ startMs: 2000, endMs: 2600 }, 2600).state, 'past');
});

test('selectLensWindowIndices caps visible Lens words at 6 and slides cleanly', () => {
  const start = selectLensWindowIndices(20, 0, 6);
  assert.equal(start.end - start.start, 6);
  assert.equal(start.start, 0);

  const mid = selectLensWindowIndices(20, 10, 6);
  assert.equal(mid.end - mid.start, 6);
  assert.equal(mid.start, 8); // 2 past + active + 3 upcoming

  const end = selectLensWindowIndices(20, 19, 6);
  assert.equal(end.end - end.start, 6);
  assert.equal(end.end, 20);

  const short = selectLensWindowIndices(4, 1, 6);
  assert.deepEqual(short, { start: 0, end: 4 });
});

test('computeLensFlowSlot flows monotonically upward with sharp center focus and blurred neighbors', () => {
  const prev2 = computeLensFlowSlot(-2, false);
  const prev1 = computeLensFlowSlot(-1, false);
  const center = computeLensFlowSlot(0, false);
  const next1 = computeLensFlowSlot(1, false);
  const next2 = computeLensFlowSlot(2, false);

  assert.equal(center.blurPx, 0);
  assert.equal(center.opacity, 1);
  assert.equal(center.scale, 1);
  assert.ok(prev2.offsetYRatio < prev1.offsetYRatio);
  assert.ok(prev1.offsetYRatio < center.offsetYRatio);
  assert.ok(center.offsetYRatio < next1.offsetYRatio);
  assert.ok(next1.offsetYRatio < next2.offsetYRatio);
  assert.ok(prev1.blurPx >= 4.0 && next1.blurPx >= 4.0, 'Expected strong visible blur before and after active row');
  assert.ok(prev1.scale < 0.65 && next1.scale < 0.65);
  assert.ok(next2.caOffset > 0);
});

test('groupWordsIntoLensRows mixes 1-word and 2-word rows and selectLensWindowRows caps total words at 6', () => {
  const mk = (text: string, role: 'normal' | 'hero' | 'boxed' = 'normal') => ({
    word: { text, startMs: 0, endMs: 400, syllables: [] },
    role,
  });
  const items = [
    mk('in'),
    mk('the'),
    mk('midnight', 'hero'),
    mk('we'),
    mk('go'),
    mk('slow', 'boxed'),
    mk('tonight'),
  ];
  const rows = groupWordsIntoLensRows(items, 9);
  assert.deepEqual(
    rows.map((r) => r.map((x) => x.word.text)),
    [['in', 'the'], ['midnight'], ['we', 'go'], ['slow'], ['tonight']]
  );

  // Window never exceeds 6 words total and always includes focusRowIdx
  const counts = rows.map((r) => r.length);
  for (let focus = 0; focus < counts.length; focus++) {
    const win = selectLensWindowRows(counts, focus, 6);
    assert.ok(focus >= win.start && focus < win.end);
    const total = counts.slice(win.start, win.end).reduce((a, b) => a + b, 0);
    assert.ok(total <= 6, `Expected <= 6 visible words, got ${total}`);
  }
});

test('computeConstellationEdges connects primary singing chain plus secondary triangle chords', () => {
  const parsed = parseLrcLyrics('[00:01.00]needle the Let low Turn down the lights', 10_000);
  assert.ok(parsed);
  const nodes = computeConstellationPath(parsed.lines[0], 1440, 900, 1);
  const edges = computeConstellationEdges(nodes);
  const primary = edges.filter((e) => e.isPrimary);
  const secondary = edges.filter((e) => !e.isPrimary);

  assert.equal(primary.length, nodes.length - 1);
  assert.ok(secondary.length >= 1, 'Expected secondary astronomical triangle chords');
  for (const e of edges) {
    assert.ok(e.from >= 0 && e.from < nodes.length);
    assert.ok(e.to >= 0 && e.to < nodes.length);
  }
});

test('coverPalette produces valid 4-swatch RGB light-haze palettes from theme and quadrant pixels', () => {
  const derived = deriveThemeFromTitle('Neon Horizon', 'Skyline', 'aurora');
  assert.equal(derived.palette.length, 4);
  for (const swatch of derived.palette) {
    assert.equal(swatch.length, 3);
    for (const ch of swatch) {
      assert.ok(ch >= 0 && ch <= 255, `RGB channel out of bounds: ${ch}`);
    }
  }

  const analog = buildAnalogousPalette(210, 65, 62);
  assert.equal(analog.length, 4);

  // Build synthetic 4x4 RGBA image with 4 distinct quadrant colors (red, cyan, gold, violet)
  const size = 4;
  const pixels = new Uint8ClampedArray(size * size * 4);
  const quadColors: [number, number, number][] = [
    [235, 64, 52],
    [40, 210, 235],
    [245, 195, 45],
    [155, 80, 240],
  ];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const qi = (y < 2 ? 0 : 2) + (x < 2 ? 0 : 1);
      const i = (y * size + x) * 4;
      pixels[i] = quadColors[qi][0];
      pixels[i + 1] = quadColors[qi][1];
      pixels[i + 2] = quadColors[qi][2];
      pixels[i + 3] = 255;
    }
  }

  const extracted = extractPaletteFromPixels(pixels, size);
  assert.equal(extracted.palette.length, 4);
  const theme = harmonizeCoverRgb(
    extracted.dominant[0],
    extracted.dominant[1],
    extracted.dominant[2],
    extracted.palette
  );
  assert.equal(theme.palette.length, 4);
  // Ensure swatches are genuinely distinct (not 4 identical copies)
  const hexes = new Set(theme.palette.map((c) => `${c[0]},${c[1]},${c[2]}`));
  assert.ok(hexes.size >= 3, `Expected distinct album palette swatches, got ${hexes.size}`);
});

test('stepCriticalSpring converges monotonically without overshoot and is frame-rate independent', async () => {
  const { stepCriticalSpring } = await import('./syncDisplay');
  // Single 60ms step vs four 15ms steps must agree closely
  const coarse = stepCriticalSpring(0, 0, 1, 11.2, 0.06);
  let fine = { value: 0, velocity: 0 };
  for (let i = 0; i < 4; i++) {
    fine = stepCriticalSpring(fine.value, fine.velocity, 1, 11.2, 0.015);
  }
  assert.ok(Math.abs(coarse.value - fine.value) < 0.002, `Expected frame-rate independence: ${coarse.value} vs ${fine.value}`);
  assert.ok(Math.abs(coarse.velocity - fine.velocity) < 0.01);

  // Must never overshoot target
  let state = { value: 0, velocity: 0 };
  let prev = 0;
  for (let i = 0; i < 60; i++) {
    state = stepCriticalSpring(state.value, state.velocity, 1, 11.2, 1 / 60);
    assert.ok(state.value >= prev - 1e-6, `Expected monotone approach, got ${state.value} < ${prev}`);
    assert.ok(state.value <= 1.0001, `Expected zero overshoot, got ${state.value}`);
    prev = state.value;
  }
  assert.equal(state.value, 1);
  assert.equal(state.velocity, 0);
});

test('computeLensBlurWeights cross-fades cleanly across 3 MIP levels summing to 1', async () => {
  const { computeLensBlurWeights } = await import('./syncDisplay');
  const sharp = computeLensBlurWeights(0);
  assert.deepEqual(sharp, { sharpAlpha: 1, softAlpha: 0, heavyAlpha: 0 });

  const soft = computeLensBlurWeights(5.5);
  assert.deepEqual(soft, { sharpAlpha: 0, softAlpha: 1, heavyAlpha: 0 });

  const heavy = computeLensBlurWeights(14);
  assert.deepEqual(heavy, { sharpAlpha: 0, softAlpha: 0, heavyAlpha: 1 });

  const mid1 = computeLensBlurWeights(2.75);
  assert.ok(mid1.sharpAlpha > 0 && mid1.softAlpha > 0 && mid1.heavyAlpha === 0);
  assert.ok(Math.abs(mid1.sharpAlpha + mid1.softAlpha + mid1.heavyAlpha - 1) < 1e-6);

  const mid2 = computeLensBlurWeights(9.5);
  assert.ok(mid2.sharpAlpha === 0 && mid2.softAlpha > 0 && mid2.heavyAlpha > 0);
  assert.ok(Math.abs(mid2.sharpAlpha + mid2.softAlpha + mid2.heavyAlpha - 1) < 1e-6);
});

test('rtlAndScript detects RTL, Arabic, Urdu, overrides, and selects proper webfonts', async () => {
  const {
    hasRtlCharacters,
    hasArabicScript,
    isUrduScript,
    detectTextDirection,
    resolveFontFamilyForText,
    detectTrackDirection,
  } = await import('./rtlAndScript');

  const urdu = 'تم میرے پاس ہوتے ہو';
  const arabic = 'مرحبا بالعالم الجميل';
  const english = 'Walking under midnight stars';

  assert.equal(hasRtlCharacters(urdu), true);
  assert.equal(hasArabicScript(urdu), true);
  assert.equal(isUrduScript(urdu), true);

  assert.equal(hasRtlCharacters(arabic), true);
  assert.equal(hasArabicScript(arabic), true);
  assert.equal(isUrduScript(arabic), false);

  assert.equal(hasRtlCharacters(english), false);
  assert.equal(hasArabicScript(english), false);
  assert.equal(isUrduScript(english), false);

  // First-strong detection & explicit overrides
  assert.equal(detectTextDirection(urdu, 'auto'), 'rtl');
  assert.equal(detectTextDirection(arabic, 'auto'), 'rtl');
  assert.equal(detectTextDirection(english, 'auto'), 'ltr');
  assert.equal(detectTextDirection('123 — سلام hello', 'auto'), 'rtl');
  assert.equal(detectTextDirection('Hello سلام', 'auto'), 'ltr');
  assert.equal(detectTextDirection(english, 'rtl'), 'rtl');
  assert.equal(detectTextDirection(urdu, 'ltr'), 'ltr');

  // Font resolution preserves English base font and adds cursive webfonts for Arabic/Urdu
  const base = '"Inter", sans-serif';
  assert.equal(resolveFontFamilyForText(base, english), base);
  const arFont = resolveFontFamilyForText(base, arabic);
  assert.match(arFont, /Vazirmatn/);
  assert.match(arFont, /Noto Naskh Arabic/);
  assert.ok(arFont.includes(base));
  const urFont = resolveFontFamilyForText(base, urdu);
  assert.match(urFont, /Noto Nastaliq Urdu/);
  assert.match(urFont, /Vazirmatn/);

  assert.equal(detectTrackDirection([{ text: urdu }, { text: arabic }, { text: english }], 'auto'), 'rtl');
  assert.equal(detectTrackDirection([{ text: english }, { text: urdu }, { text: english }], 'auto'), 'ltr');
  assert.equal(detectTrackDirection([{ text: english }], 'rtl'), 'rtl');
});

test('transliterateFallback and buildRomanizedTrack preserve timing and downgrade syllable sync honestly', async () => {
  const { transliterateFallback, buildRomanizedTrack } = await import('./rtlAndScript');

  const urduOut = transliterateFallback('دل ہے تم');
  assert.ok(urduOut.length > 0);
  assert.equal(/[\u0600-\u06FF]/.test(urduOut), false, 'Expected Urdu script transliterated to Latin');

  const arabicOut = transliterateFallback('سلام');
  assert.ok(arabicOut.length > 0);
  assert.equal(/[\u0600-\u06FF]/.test(arabicOut), false, 'Expected Arabic script transliterated to Latin');

  const cyrillicOut = transliterateFallback('Привет');
  assert.ok(/Privet/i.test(cyrillicOut), `Expected Cyrillic transliteration, got ${cyrillicOut}`);

  const hindiOut = transliterateFallback('नमस्ते');
  assert.ok(hindiOut.length > 0);
  assert.equal(/[\u0900-\u097F]/.test(hindiOut), false, 'Expected Devanagari transliterated to Latin');

  // Latin strings stay unchanged
  assert.equal(transliterateFallback('Midnight stars glow'), 'Midnight stars glow');

  const track = buildTrackFromRawLyrics({
    title: 'Sample',
    artist: 'Artist',
    durationMs: 10_000,
    yrc: '[1000,3000](1000,500,0)Mid(1500,500,0)night (2000,1000,0)sky\n[4200,2000](4200,1000,0)Stay (5200,1000,0)here',
  });
  assert.ok(track);
  assert.equal(track.syncTier, 'syllable');
  track.lines[0].romanized = 'Raat ka aasman';
  track.lines[1].romanized = 'Yahan raho';

  const romTrack = buildRomanizedTrack(track);
  assert.equal(romTrack.syncTier, 'word');
  assert.equal(romTrack.lines[0].text, 'Raat ka aasman');
  assert.equal(romTrack.lines[0].startMs, track.lines[0].startMs);
  assert.equal(romTrack.lines[0].endMs, track.lines[0].endMs);
  assert.equal(romTrack.lines[0].words.length, 3);
  assert.equal(romTrack.lines[0].words[0].text, 'Raat');
  assert.equal(romTrack.lines[0].words[2].text, 'aasman');
  assert.equal(romTrack.lines[0].words[0].startMs, track.lines[0].startMs);
  assert.equal(romTrack.lines[0].words[2].endMs, track.lines[0].endMs);
});

test('computeSquareWordLayout and computeConstellationPath place words right-to-left when isRtl is true', () => {
  const parsed = parseLrcLyrics('[00:01.00]تم میرے پاس ہو', 10_000);
  assert.ok(parsed);
  const line = parsed.lines[0];

  const sq = computeSquareWordLayout(
    line,
    720,
    450,
    500,
    false,
    1,
    (text, fontSize) => Math.max(12, text.length * fontSize * 0.56),
    true
  );
  // Words sharing a row must flow right-to-left (earlier wordIndex has larger x)
  const firstRowWords = sq.words.filter((w) => w.row === sq.words[0].row);
  assert.ok(firstRowWords.length >= 1);
  for (let i = 1; i < firstRowWords.length; i++) {
    assert.ok(
      firstRowWords[i - 1].x > firstRowWords[i].x,
      `Expected RTL row order: word ${i - 1} (${firstRowWords[i - 1].x}) > word ${i} (${firstRowWords[i].x})`
    );
  }

  const stars = computeConstellationPath(line, 1440, 900, 1, true);
  assert.equal(stars.length, line.words.length);
  assert.ok(
    stars[0].starX > stars[stars.length - 1].starX,
    `Expected RTL constellation star 0 (${stars[0].starX}) right of last star (${stars[stars.length - 1].starX})`
  );
});

test('normKey handles Unicode scripts without collisions and isSafeHttpsUrl upgrades http', async () => {
  const { normKey, isSafeHttpsUrl } = await import('../../server/lyricsService');

  const keyUrdu1 = normKey('دل دل پاکستان', 'وائٹل سائنز');
  const keyUrdu2 = normKey('تم ہی ہو', 'اریجیت سنگھ');
  const keyArabic = normKey('يا ليل يا عين', 'فيروز');

  assert.notEqual(keyUrdu1, '|');
  assert.notEqual(keyUrdu2, '|');
  assert.notEqual(keyArabic, '|');
  assert.notEqual(keyUrdu1, keyUrdu2);
  assert.notEqual(keyUrdu1, keyArabic);

  // Strip parenthetical remix/edition tags safely
  assert.equal(normKey('Midnight (Remastered)', 'Echo [Live]'), 'midnight|echo');

  assert.equal(isSafeHttpsUrl('http://example.com/cover.jpg'), 'https://example.com/cover.jpg');
  assert.equal(isSafeHttpsUrl('https://is1-ssl.mzstatic.com/image/a.jpg'), 'https://is1-ssl.mzstatic.com/image/a.jpg');
  assert.equal(isSafeHttpsUrl('javascript:alert(1)'), undefined);
  assert.equal(isSafeHttpsUrl('ftp://example.com/a.jpg'), undefined);
  assert.equal(isSafeHttpsUrl(''), undefined);
});

test('getProxiedArtworkUrl proxies remote HTTP/HTTPS covers and leaves local/data URLs untouched', async () => {
  const { getProxiedArtworkUrl } = await import('./coverPalette');

  const httpsUrl = 'https://is1-ssl.mzstatic.com/image/cover.jpg?a=1';
  assert.equal(
    getProxiedArtworkUrl(httpsUrl),
    `/api/artwork-proxy?url=${encodeURIComponent(httpsUrl)}`
  );

  const httpUrl = 'http://p1.music.126.net/cover.jpg';
  assert.equal(
    getProxiedArtworkUrl(httpUrl),
    `/api/artwork-proxy?url=${encodeURIComponent('https://p1.music.126.net/cover.jpg')}`
  );

  assert.equal(getProxiedArtworkUrl('/assets/local.png'), '/assets/local.png');
  assert.equal(getProxiedArtworkUrl('data:image/png;base64,abc'), 'data:image/png;base64,abc');
  assert.equal(getProxiedArtworkUrl(''), '');
});

