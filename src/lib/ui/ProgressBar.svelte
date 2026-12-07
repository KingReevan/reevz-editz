<script lang="ts">
  let { value = 0, label = 'Progress' }: { value?: number; label?: string } = $props();
  const pct = $derived(Math.round(Math.min(1, Math.max(0, value)) * 100));
</script>

<div class="bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
  <i style:width="{pct}%"></i>
</div>

<style>
  .bar {
    height: 6px;
    border-radius: 999px;
    background: var(--line);
    overflow: hidden;
  }
  i {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: linear-gradient(90deg, var(--accent), var(--head));
    transition: width 0.2s ease-out;
  }
</style>
