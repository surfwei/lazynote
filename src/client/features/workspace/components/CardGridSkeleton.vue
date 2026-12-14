<template>
  <section class="skeleton-grid" aria-busy="true" aria-hidden="true" inert>
    <article v-for="n in 6" :key="n" class="skeleton-card">
      <div class="skeleton-line short" />
      <div class="skeleton-line title" />
      <div class="skeleton-line" />
      <div class="skeleton-line" />
      <div class="skeleton-line short bottom" />
    </article>
  </section>
</template>
