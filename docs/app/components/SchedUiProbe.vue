<script setup lang="ts">
// Проба: Vue-пример на @ui-sdk/vue в Docus, стили — на shadcn-токенах (мост в main.css).
import { onMounted, ref } from "vue"
import { Button } from "@ui-sdk/vue/button"
import { Switch, SwitchThumb } from "@ui-sdk/vue/switch"
import { createAgent } from "@ui-sdk/vue/agent"

const paused = ref(false)
const agentSees = ref<string>("(snapshot ещё не снят)")
let agent: ReturnType<typeof createAgent> | null = null

onMounted(() => {
  agent = createAgent()
  snapshot()
  ;(window as unknown as { __schedUiProbe?: unknown }).__schedUiProbe = { agent }
})

function snapshot() {
  try {
    const s = agent?.snapshot?.()
    agentSees.value = JSON.stringify(s, null, 2).slice(0, 600)
  } catch (e) {
    agentSees.value = "agent error: " + String(e)
  }
}

function onToggle(value: boolean) {
  paused.value = value
  snapshot()
}
</script>

<template>
  <div class="not-prose my-4 rounded-lg border border-border bg-card p-4 text-card-foreground">
    <div class="flex items-center gap-3">
      <Button
        class="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground"
        @click="paused = !paused"
      >
        {{ paused ? "Resume queue" : "Pause queue" }}
      </Button>
      <label class="flex items-center gap-2 text-sm text-foreground">
        Queue paused
        <Switch :checked="paused" @update:checked="onToggle">
          <SwitchThumb class="block size-4 rounded-full bg-background" />
        </Switch>
      </label>
    </div>
    <pre class="mt-3 overflow-auto rounded bg-muted p-2 text-xs text-muted-foreground">{{ agentSees }}</pre>
  </div>
</template>
