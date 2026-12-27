<script setup lang="ts">
import registry from '../../public/ui/r/registry.json'
import { buildUiCatalog } from '../utils/ui-catalog'

definePageMeta({
  layout: 'docs',
})

const items = buildUiCatalog(registry)
const catalogVersion = registry.version ?? ''

useSeoMeta({
  title: 'UI реестр sched',
  description:
    'Компоненты админ-интерфейса sched как shadcn-реестр: доменные (cron-field, run-status, upcoming-runs, data-table, run-log) и примитивы оболочки (sidebar, card, badge, button, input, select, segmented-control, field, separator, tooltip).',
})
</script>

<template>
  <UPage>
    <UPageHeader
      headline="Реестр"
      title="UI компоненты sched"
      :description="`shadcn-совместимый реестр админ-интерфейса планировщика. Версия волны: ${catalogVersion}.`"
    />

    <UPageBody>
      <div v-if="items.length === 0" class="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
        В реестре пока нет item'ов.
      </div>

      <div v-else class="grid gap-4">
        <UCard v-for="item in items" :key="item.name">
          <div class="flex flex-wrap items-center gap-2">
            <h2 class="text-lg font-semibold text-foreground">
              <NuxtLink :to="item.docsPath" class="underline-offset-4 hover:underline">
                {{ item.title }}
              </NuxtLink>
            </h2>
            <UBadge variant="outline" color="neutral">
              {{ item.name }}
            </UBadge>
            <UBadge variant="outline" color="neutral">
              {{ item.type }}
            </UBadge>
            <UBadge variant="outline" color="neutral">
              v{{ item.version }}
            </UBadge>
          </div>

          <p class="mt-2 text-sm text-muted-foreground">
            {{ item.description }}
          </p>

          <div class="mt-3 space-y-1 text-xs">
            <p class="text-muted-foreground">React:</p>
            <pre class="overflow-auto rounded bg-muted p-2 text-foreground"><code>{{ item.installReact }}</code></pre>
            <p class="text-muted-foreground">Vue:</p>
            <pre class="overflow-auto rounded bg-muted p-2 text-foreground"><code>{{ item.installVue }}</code></pre>
          </div>

          <div class="mt-3">
            <UButton :to="item.docsPath" variant="outline" size="sm">
              Страница item'а
            </UButton>
          </div>
        </UCard>
      </div>

      <section class="mt-8 rounded-lg border border-border bg-card p-4 text-sm">
        <h2 class="text-base font-semibold text-foreground">Мост токенов shadcn ↔ Nuxt UI</h2>
        <p class="mt-2 text-muted-foreground">
          Компоненты реестра пишут классы shadcn (<code>bg-primary</code>, <code>text-muted-foreground</code>),
          тема документации — на переменных Nuxt UI (<code>--ui-*</code>). Рецепт <code>@theme inline</code> и
          порядок импорта <code>@ui-sdk/core/layer.css</code> первым — на странице
          <NuxtLink to="/docs/ui-tokens" class="underline">UI реестр: мост токенов</NuxtLink>.
        </p>
      </section>
    </UPageBody>
  </UPage>
</template>
