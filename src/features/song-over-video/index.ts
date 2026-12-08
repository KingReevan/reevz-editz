import type { Feature } from '../types';
import SongOverVideo from './SongOverVideo.svelte';

const feature: Feature = {
  id: 'song-over-video',
  title: 'Song over video',
  summary: 'Add a song to a video, or turn an image into a music video',
  icon: 'songOverVideo',
  component: SongOverVideo,
  shortcuts: {
    keys: [
      [['Space'], 'Play or pause the preview'],
      [['←', '→'], 'Move the part of the song half a second (with Shift: 5 seconds), once the waveform is clicked'],
    ],
  },
};

export default feature;
