import type { Feature } from '../types';
import SongOverVideo from './SongOverVideo.svelte';

const feature: Feature = {
  id: 'song-over-video',
  title: 'Song over video',
  summary: 'Add a song to a video, or turn an image into a music video',
  icon: 'songOverVideo',
  component: SongOverVideo,
};

export default feature;
