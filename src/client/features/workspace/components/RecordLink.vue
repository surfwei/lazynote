<script setup>
import { publication, recordRoute } from '../../../publication.js'

/** A published bookmark goes directly to the reviewed URL, never to a local capture.
 * @type {Readonly<{record:import('../../../../shared.js').NoteRecord}>} */
const props = defineProps({ record: { type: Object, required: true } })
</script>

<template>
  <a v-if="publication && props.record.kind === 'link'" :href="record.url" rel="noreferrer"><slot /></a>
  <RouterLink v-else :to="recordRoute(record.id)"><slot /></RouterLink>
</template>
