<script lang="ts">
  let {
    value = $bindable(0),
    label,
    min = 0,
    max = 100,
    step = 1,
    unit = '%',
    disabled = false,
  }: {
    value?: number;
    label: string;
    min?: number;
    max?: number;
    step?: number;
    unit?: string;
    disabled?: boolean;
  } = $props();

  const id = `slider-${Math.random().toString(36).slice(2, 9)}`;
  const fill = $derived(`${((value - min) / (max - min || 1)) * 100}%`);
</script>

<div class="slider" class:disabled>
  <label for={id}>{label}</label>
  <output for={id}>{Math.round(value)}{unit}</output>
  <input {id} type="range" {min} {max} {step} bind:value {disabled} style:--fill={fill} />
</div>

<style>
  .slider {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 6px 12px;
    align-items: center;
  }
  .slider.disabled {
    opacity: 0.5;
  }
  label {
    font-size: 14px;
    font-weight: 500;
  }
  output {
    font-size: 13px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  input {
    grid-column: 1 / -1;
  }
</style>
