<script lang="ts">
  // The Edit video screen as the app shell shows it: the editor for the open project, made anew
  // for each project opened (see src/lib/projects/projects.svelte.ts).
  import { projects } from '$lib/projects/projects.svelte';
  import type { FeatureProps } from '../types';
  import EditVideo from './EditVideo.svelte';

  let { active }: FeatureProps = $props();
</script>

{#if projects.open}
  {#key projects.open.id}
    <EditVideo {active} project={projects.open} />
  {/key}
{/if}
