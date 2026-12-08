import type { Feature } from '../types';
import EditVideo from './EditVideo.svelte';

const feature: Feature = {
  id: 'edit-video',
  title: 'Edit video',
  summary: 'Cut out parts of a video on a timeline',
  icon: 'scissors',
  component: EditVideo,
};

export default feature;
