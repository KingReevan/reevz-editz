// Every feature in the app, in sidebar order.
//
// To add a feature: make a folder in src/features/ with an index.ts that exports a `Feature`,
// and add it here. To remove one, delete its line (and its folder).
import type { Feature } from './types';
import counterOverlay from './counter-overlay';
import editVideo from './edit-video';
import songOverVideo from './song-over-video';

export const features: Feature[] = [editVideo, songOverVideo, counterOverlay];
