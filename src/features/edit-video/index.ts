import type { Feature } from '../types';
import EditVideoScreen from './EditVideoScreen.svelte';
import { shortcuts } from './shortcuts';

const feature: Feature = {
  id: 'edit-video',
  title: 'Edit video',
  summary: 'Cut, layer and mix videos, pictures and songs on tracks',
  icon: 'scissors',
  component: EditVideoScreen,
  shortcuts,
};

export default feature;
