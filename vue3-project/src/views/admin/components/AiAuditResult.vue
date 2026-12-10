<template>
  <section class="detail-section">
    <div class="section-title">AI 评估</div>
    <div v-if="loading" class="ai-loading">AI 正在评估...</div>
    <template v-else>
      <span class="ai-tag" :class="verdict">{{ verdictLabel }}</span>
      <p class="ai-reason">{{ reason || '未返回理由' }}</p>
    </template>
  </section>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
  verdict: { type: String, default: '' },
  confidence: { type: [Number, String], default: null },
  reason: { type: String, default: '' },
  loading: { type: Boolean, default: false }
})

const verdictLabel = computed(() => {
  const label = {
    violation: '疑似违规',
    clean: '倾向正常',
    uncertain: '存疑'
  }[props.verdict] || '未评估'
  const percent = Number(props.confidence)
  return Number.isFinite(percent) && props.confidence !== null
    ? `${label} · ${Math.round(percent * 100)}%`
    : label
})
</script>

<style scoped>
.ai-tag {
  display: inline-block;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 12px;
  color: var(--text-color-tertiary);
  background: var(--bg-color-secondary);
}

.ai-tag.violation {
  color: #ff4d4f;
  background: rgba(255, 77, 79, 0.12);
}

.ai-tag.clean {
  color: #1f9d55;
  background: rgba(31, 157, 85, 0.1);
}

.ai-tag.uncertain {
  color: #b26a00;
  background: rgba(255, 159, 10, 0.12);
}

.ai-reason {
  margin: 8px 0 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-color-secondary);
  white-space: pre-wrap;
}

.ai-loading {
  font-size: 13px;
  color: var(--text-color-tertiary);
}
</style>
