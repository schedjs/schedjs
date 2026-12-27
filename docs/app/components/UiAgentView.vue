<script setup lang="ts">
// "See it as an AI agent does" — live @ui-sdk/vue agent snapshot of the demo
// rendered above on the same page (keyframery docs-page canon).
import { onMounted, ref } from 'vue';
import { createAgent } from '@ui-sdk/vue/agent';

const snapshot = ref<string>('(снимок ещё не снят)');
let agent: ReturnType<typeof createAgent> | null = null;

function refresh() {
  try {
    snapshot.value = JSON.stringify(agent?.snapshot?.() ?? null, null, 2);
  } catch (error) {
    snapshot.value = 'agent error: ' + String(error);
  }
}

onMounted(() => {
  agent = createAgent();
  refresh();
});
</script>

<template>
  <div class="not-prose my-4 rounded-lg border border-border bg-card p-4 text-card-foreground">
    <div class="mb-2 flex items-center gap-2">
      <span class="text-sm font-medium">Снимок моста агента (createAgent().snapshot())</span>
      <button
        type="button"
        class="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted"
        @click="refresh"
      >
        Обновить
      </button>
    </div>
    <pre class="max-h-64 overflow-auto rounded bg-muted p-2 text-xs text-muted-foreground">{{ snapshot }}</pre>
  </div>
</template>
