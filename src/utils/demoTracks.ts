import type { SongTrack } from '../types/lyrics';
import { parseBestLyrics } from './lyricsParser';
import { analyzeSongStructure, classifyLyricMood } from './lyricAnalyzer';
import { createMoodProfile } from './moods';

/**
 * Original showcase tracks with true syllable-level Enhanced LRC timestamps
 * so the live wallpaper engine demonstrates real fire, water, and constellation
 * syllable wipes on the very first frame without relying on external copyright text.
 */
const ASHEN_TIDE_ELRC = `
[00:00.80]<00:00.80>Em<00:01.20>bers <00:01.65>fall <00:02.15>a<00:02.45>cross <00:02.95>the <00:03.25>o<00:03.65>pen <00:04.10>floor
[00:04.80]<00:04.80>We <00:05.20>light <00:05.75>the <00:06.10>sky <00:06.85>and <00:07.20>lock <00:07.70>the <00:08.05>door
[00:08.90]<00:08.90>Ev<00:09.25>ery <00:09.60>word <00:10.10>ig<00:10.45>nites <00:11.00>the <00:11.35>dark <00:11.95>be<00:12.30>low
[00:13.00]<00:13.00>Watch <00:13.55>the <00:13.90>mol<00:14.35>ten <00:14.90>riv<00:15.30>er <00:15.80>o<00:16.25>ver<00:16.65>flow
[00:17.50]<00:17.50>HOLD <00:18.30>THE <00:18.80>FLAME
[00:19.60]<00:19.60>Burn <00:20.10>through <00:20.55>the <00:20.90>si<00:21.30>lence <00:21.90>call <00:22.40>my <00:22.75>name!
[00:23.60]<00:23.60>Let <00:23.95>the <00:24.30>ash<00:24.75>es <00:25.25>rise <00:25.80>un<00:26.15>til <00:26.55>we <00:26.90>shine
[00:27.80]<00:27.80>Your <00:28.20>wild <00:28.80>heart <00:29.40>is <00:29.75>burn<00:30.20>ing <00:30.65>in<00:31.00>to <00:31.35>mine!
[00:32.30]<00:32.30>No <00:32.75>turn<00:33.20>ing <00:33.65>back <00:34.25>from <00:34.65>gold<00:35.10>en <00:35.60>heat
[00:36.40]<00:36.40>Sparks <00:37.00>are <00:37.35>dan<00:37.75>cing <00:38.25>ev<00:38.55>ery <00:39.00>sin<00:39.35>gle <00:39.75>beat
[00:40.70]<00:40.70>Through <00:41.20>the <00:41.60>smoke <00:42.20>our <00:42.60>sha<00:43.00>dows <00:43.55>turn <00:44.05>to <00:44.45>light
[00:45.30]<00:45.30>HOLD <00:46.10>THE <00:46.60>FLAME
[00:47.40]<00:47.40>Burn <00:47.90>through <00:48.35>the <00:48.70>si<00:49.10>lence <00:49.70>call <00:50.20>my <00:50.55>name!
[00:51.40]<00:51.40>Let <00:51.75>the <00:52.10>ash<00:52.55>es <00:53.05>rise <00:53.60>un<00:53.95>til <00:54.35>we <00:54.70>shine
[00:55.60]<00:55.60>Your <00:56.00>wild <00:56.60>heart <00:57.20>is <00:57.55>burn<00:58.00>ing <00:58.45>in<00:58.80>to <00:59.15>mine!
[01:00.20]<01:00.20>When <01:00.65>the <01:01.00>cin<01:01.40>ders <01:01.95>drift <01:02.50>in<01:02.85>to <01:03.25>the <01:03.60>sea
[01:04.40]<01:04.40>Leave <01:04.95>the <01:05.35>qui<01:05.80>et <01:06.35>glow <01:06.95>for <01:07.35>you <01:07.80>and <01:08.25>me
`;

const STARLIGHT_MERIDIAN_ELRC = `
[00:00.90]<00:00.90>Sil<00:01.35>ver <00:01.85>lines <00:02.55>con<00:02.95>nect <00:03.50>a<00:03.85>cross <00:04.35>the <00:04.70>night
[00:05.50]<00:05.50>Con<00:05.95>stel<00:06.40>la<00:06.80>tions <00:07.40>drift<00:07.90>ing <00:08.35>out <00:08.80>of <00:09.15>sight
[00:10.00]<00:10.00>Trace <00:10.55>the <00:10.95>or<00:11.35>bit <00:11.95>where <00:12.40>we <00:12.80>used <00:13.25>to <00:13.65>float
[00:14.60]<00:14.60>Ev<00:15.00>ery <00:15.40>star <00:16.00>re<00:16.40>mem<00:16.85>bers <00:17.40>ev<00:17.75>ery <00:18.20>note
[00:19.10]<00:19.10>STAY <00:20.00>IN <00:20.45>OR<00:20.95>BIT
[00:21.70]<00:21.70>Paint <00:22.25>the <00:22.65>mid<00:23.05>night <00:23.60>in <00:23.95>ce<00:24.30>les<00:24.75>tial <00:25.30>white
[00:26.20]<00:26.20>We <00:26.60>are <00:27.00>com<00:27.45>ets <00:28.00>chasing <00:28.60>mor<00:29.00>ning <00:29.50>light!
[00:30.40]<00:30.40>No <00:30.80>gra<00:31.25>vi<00:31.60>ty <00:32.15>can <00:32.60>pull <00:33.15>us <00:33.60>from <00:34.10>the <00:34.50>sky
[00:35.50]<00:35.50>Through <00:36.05>the <00:36.45>ne<00:36.85>bu<00:37.30>la <00:37.90>we <00:38.30>learn <00:38.85>to <00:39.25>fly
[00:40.20]<00:40.20>STAY <00:41.10>IN <00:41.55>OR<00:42.05>BIT
[00:42.80]<00:42.80>Paint <00:43.35>the <00:43.75>mid<00:44.15>night <00:44.70>in <00:45.05>ce<00:45.40>les<00:45.85>tial <00:46.40>white
[00:47.30]<00:47.30>We <00:47.70>are <00:48.10>com<00:48.55>ets <00:49.10>chasing <00:49.70>mor<00:50.10>ning <00:50.60>light!
[00:51.60]<00:51.60>Fold <00:52.20>the <00:52.65>dis<00:53.15>tance <00:53.80>in<00:54.20>to <00:54.65>quiet <00:55.30>gold
[00:56.20]<00:56.20>Star<00:56.70>light <00:57.30>whis<00:57.75>pers <00:58.35>sto<00:58.80>ries <00:59.35>yet <00:59.85>un<01:00.25>told
`;

const GLASS_OCEAN_ELRC = `
[00:00.90]<00:00.90>Blue <00:01.45>re<00:01.85>flec<00:02.30>tions <00:02.95>rip<00:03.40>ple <00:03.90>on <00:04.30>my <00:04.70>hands
[00:05.70]<00:05.70>Salt <00:06.25>and <00:06.65>si<00:07.10>lence <00:07.75>wash <00:08.35>a<00:08.70>cross <00:09.25>the <00:09.65>sand
[00:10.60]<00:10.60>Breath<00:11.10>ing <00:11.60>un<00:12.00>der <00:12.50>cur<00:12.95>rents <00:13.55>clear <00:14.10>and <00:14.50>deep
[00:15.50]<00:15.50>Where <00:16.05>the <00:16.45>o<00:16.85>cean <00:17.45>rocks <00:18.00>the <00:18.40>moon <00:18.95>to <00:19.40>sleep
[00:20.40]<00:20.40>LET <00:21.05>THE <00:21.50>TIDE <00:22.15>RISE
[00:23.00]<00:23.00>Car<00:23.50>ry <00:23.95>ev<00:24.30>ery <00:24.80>echo <00:25.45>out <00:25.90>to <00:26.35>sea
[00:27.20]<00:27.20>Waves <00:27.85>are <00:28.25>break<00:28.75>ing <00:29.25>o<00:29.65>ver <00:30.20>you <00:30.70>and <00:31.20>me!
[00:32.20]<00:32.20>Sub<00:32.70>merged <00:33.30>in <00:33.75>glass <00:34.35>and <00:34.80>sil<00:35.25>ver <00:35.80>rain
[00:36.70]<00:36.70>Wash <00:37.30>a<00:37.65>way <00:38.20>the <00:38.65>heav<00:39.10>y <00:39.55>win<00:40.00>ter <00:40.45>strain
[00:41.50]<00:41.50>LET <00:42.15>THE <00:42.60>TIDE <00:43.25>RISE
[00:44.10]<00:44.10>Car<00:44.60>ry <00:45.05>ev<00:45.40>ery <00:45.90>echo <00:46.55>out <00:47.00>to <00:47.45>sea
[00:48.30]<00:48.30>Waves <00:48.95>are <00:49.35>break<00:49.85>ing <00:50.35>o<00:50.75>ver <00:51.30>you <00:51.80>and <00:52.30>me!
[00:53.30]<00:53.30>Drift <00:54.00>un<00:54.45>til <00:55.00>the <00:55.45>shore<00:56.00>line <00:56.60>turns <00:57.20>to <00:57.65>blue
[00:58.60]<00:58.60>Ev<00:59.05>ery <00:59.50>cur<01:00.00>rent <01:00.55>brings <01:01.15>me <01:01.65>back <01:02.25>to <01:02.75>you
`;

function buildDemoTrack(
  id: string,
  title: string,
  artist: string,
  album: string,
  elrc: string,
  mode: 'inferno' | 'constellation' | 'tide',
  bpm: number
): SongTrack {
  const parsed = parseBestLyrics({ enhancedLrc: elrc }, 68_000);
  const { lines, highlights } = analyzeSongStructure(parsed.lines, parsed.durationMs);
  const mood = createMoodProfile(mode, {
    bpm,
    energy: mode === 'inferno' ? 0.86 : mode === 'constellation' ? 0.68 : 0.56,
  });

  return {
    id,
    title,
    artist,
    album,
    durationMs: parsed.durationMs,
    source: 'Showcase ELRC',
    syncTier: parsed.syncTier,
    isEstimatedTiming: false,
    lines,
    highlights,
    mood,
  };
}

export const DEMO_TRACKS: SongTrack[] = [
  buildDemoTrack(
    'demo-ashen-tide',
    'Hold the Flame',
    'Sora & Glass',
    'Cinder Sessions',
    ASHEN_TIDE_ELRC,
    'inferno',
    112
  ),
  buildDemoTrack(
    'demo-starlight-meridian',
    'Starlight Meridian',
    'Kaelen North',
    'Quiet Orbits',
    STARLIGHT_MERIDIAN_ELRC,
    'constellation',
    100
  ),
  buildDemoTrack(
    'demo-glass-ocean',
    'Glass Ocean',
    'Maren Sol',
    'Tidal Studies',
    GLASS_OCEAN_ELRC,
    'tide',
    92
  ),
];

export function enrichTrack(track: Omit<SongTrack, 'highlights' | 'mood'> & { mood?: SongTrack['mood'] }): SongTrack {
  const { lines, highlights } = analyzeSongStructure(track.lines, track.durationMs);
  const mood = track.mood ?? classifyLyricMood(lines, track.title, track.artist);
  return {
    ...track,
    lines,
    highlights,
    mood,
  };
}
