<script setup>
import { icons } from '../../presentation.js'
/**
 * Choose one statically discoverable Carbon icon without exposing decorative text.
 * @type {{name:import('../../types.js').IconName}}
 */
const props = defineProps({
  name: { type: String, required: true },
})
</script>

<template>
  <i class="inline-block shrink-0 text-base" :class="icons[props.name]" aria-hidden="true" />
</template>
