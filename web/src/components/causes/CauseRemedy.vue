<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { ArrowUpRight } from '@lucide/vue';
import type { Causes } from '@watchlog/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { sceneChecks, sceneOf, type Ending } from '@/lib/cause-scene';
import { say, type Line } from '@/lib/causes';
import { guideUrl, placeName, remedySteps } from '@/lib/remedy';
import CommandBox from './CommandBox.vue';

// "What to do" and what then shows that it worked (ADR-328), under a firing alert's scene.
const props = defineProps<{ answer: Causes; live: boolean; ending: Ending | null }>();
const { t } = useI18n();
const tr = (key: string, values?: Record<string, unknown>, plural?: number) =>
  plural === undefined ? t(key, values ?? {}) : t(key, values ?? {}, plural);
const text = (l: Line) => say(tr, l);
const steps = computed(() => remedySteps(props.answer));
const checks = computed(() => sceneChecks(props.answer, props.live));
const scene = computed(() => sceneOf(props.answer));
const guide = computed(() => (scene.value ? guideUrl(scene.value) : null));
const name = computed(() => (scene.value?.root ? placeName(scene.value.root) : ''));
</script>

<template>
  <section
    class="grid gap-x-8 gap-y-6 border-t border-border pt-6 @3xl:grid-cols-[minmax(0,1fr)_20.75rem]"
    aria-labelledby="cause-fix-title"
    data-testid="cause-remedy"
  >
    <div class="min-w-0">
      <h3 id="cause-fix-title" class="font-title text-20 font-semibold text-text">
        {{ $t('causes.fix.title') }}
      </h3>
      <p class="mt-1 text-14 text-text-muted" data-testid="remedy-readonly">
        {{ $t('causes.fix.readOnly') }}
      </p>
      <ol class="mt-5 flex flex-col gap-6">
        <li
          v-for="(s, i) in steps"
          :key="s.id"
          class="grid grid-cols-1 gap-x-3 @xl:grid-cols-[1.625rem_minmax(0,1fr)]"
          :data-step="s.id"
        >
          <span
            class="hidden size-6.5 items-center justify-center rounded-full bg-surface-3 text-12 font-semibold text-text @xl:flex"
            aria-hidden="true"
            >{{ i + 1 }}</span
          >
          <div class="flex min-w-0 flex-col gap-1.5">
            <h4 class="text-16 font-semibold break-words text-text">{{ text(s.title) }}</h4>
            <p class="max-w-[36rem] text-14 text-text-muted">{{ text(s.why) }}</p>
            <CommandBox
              class="mt-1.5"
              :commands="s.commands"
              :head="s.head ? text(s.head) : $t(`causes.fix.tab.${s.commands[0]!.tab}`)"
            />
            <p v-if="s.note" class="mt-1 max-w-[36rem] text-13 text-text-muted">
              {{ text(s.note) }}
            </p>
          </div>
        </li>
      </ol>
      <a
        v-if="guide"
        :href="guide"
        target="_blank"
        rel="noopener"
        class="mt-5 inline-flex items-center gap-1.5 text-14 font-medium text-link hover:underline max-lg:min-h-11"
        data-testid="remedy-guide"
        >{{ $t('causes.fix.guide') }}<ArrowUpRight class="size-3.5" aria-hidden="true"
      /></a>
    </div>

    <div class="h-fit rounded-inner bg-bg px-5 py-5" data-testid="remedy-checks">
      <h3 class="text-15 font-semibold text-text">{{ $t('causes.fix.checksTitle') }}</h3>
      <ul class="mt-3.5 flex flex-col gap-3">
        <li v-for="(c, i) in checks" :key="i" class="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-3">
          <span
            class="mt-0.5 size-4 rounded-full border border-dashed border-text-subtle"
            aria-hidden="true"
          />
          <span class="flex min-w-0 flex-col text-14 leading-snug">
            <span class="font-medium break-words text-text">{{ text(c.title) }}</span>
            <span v-if="c.value" class="text-13 text-text-muted">{{ text(c.value) }}</span>
          </span>
        </li>
      </ul>
      <p
        v-if="ending?.before"
        class="mt-4 border-t border-border pt-3.5 text-13 leading-relaxed text-text-muted"
        data-testid="remedy-before"
      >
        <b class="font-semibold text-text">{{
          $t(
            ending.atLeast ? 'causes.fix.before.atLeast' : 'causes.fix.before.times',
            { n: ending.before },
            ending.before,
          )
        }}</b
        >{{ ' '
        }}<template v-if="ending.unchanged !== null && name">{{
          ending.unchanged === ending.before
            ? $t('causes.fix.before.neverChanged', { name, n: ending.before }, ending.before)
            : $t('causes.fix.before.someUnchanged', { name, n: ending.unchanged })
        }}</template>
      </p>
    </div>
  </section>
</template>
