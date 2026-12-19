// The person's projects, as the Rust side keeps them (src-tauri/src/projects): one SQLite file in
// the app's data folder. What a project's edit, view and chat hold is up to the editor
// (src/features/edit-video/project.ts); here they are text.
import { invoke } from '@tauri-apps/api/core';

/** A project as the projects grid shows it. Times are milliseconds since 1970. */
export interface ProjectSummary {
  id: number;
  name: string;
  createdAt: number;
  /** When its edit or chat last changed. The grid puts the latest first. */
  updatedAt: number;
  /** Seconds of finished video. */
  duration: number;
  width: number;
  height: number;
  clips: number;
  /** When its picture last changed; 0 when it has none. */
  thumbnailAt: number;
}

/** A whole project, to open it. Empty text: nothing saved yet. */
export interface ProjectData extends ProjectSummary {
  edit: string;
  view: string;
  chat: string;
}

/** What changed; anything left out stays as it was. */
export interface ProjectChanges {
  edit?: string;
  view?: string;
  chat?: string;
  stats?: { duration: number; width: number; height: number; clips: number };
}

export const listProjects = () => invoke<ProjectSummary[]>('projects_list');
export const createProject = (name?: string) => invoke<ProjectSummary>('project_create', { name: name ?? null });
export const openProject = (id: number) => invoke<ProjectData>('project_open', { id });
export const saveProject = (id: number, changes: ProjectChanges) => invoke<ProjectSummary>('project_save', { id, changes });
export const renameProject = (id: number, name: string) => invoke<ProjectSummary>('project_rename', { id, name });
export const duplicateProject = (id: number) => invoke<ProjectSummary>('project_duplicate', { id });
export const deleteProject = (id: number) => invoke<void>('project_delete', { id });

/** Keeps a JPEG of the project for the grid. */
export async function setProjectThumbnail(id: number, jpeg: Blob): Promise<ProjectSummary> {
  const bytes = new Uint8Array(await jpeg.arrayBuffer());
  return invoke<ProjectSummary>('project_set_thumbnail', bytes, { headers: { project: String(id) } });
}

/** The project's picture, or null when it has none. */
export async function projectThumbnail(id: number): Promise<Blob | null> {
  const bytes = await invoke<ArrayBuffer>('project_thumbnail', { id });
  return bytes.byteLength ? new Blob([bytes], { type: 'image/jpeg' }) : null;
}
