<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { clock, sortKey } from '@/lib/app-page';
import { ownWords, type PanelOf } from '@/lib/panels';

// A whole list in a wide drawer (1.6, ADR-252; "All 100 URL patterns"): searchable, sorted by
// any column (numbers as numbers: "4.8 s" after "62 ms"), a row opens its item.
type Table = PanelOf<'table'>;
const props = defineProps<{ panel: Table }>();
const emit = defineEmits<{ open: [row: Table['rows'][number]] }>();
const { t, te } = useI18n();
const q = ref('');
const by = ref<number | null>(null);
const desc = ref(true);

function show(cell: string | number | null, j: number) {
  if (cell === null) return '–';
  if (typeof cell === 'string') return ownWords(cell, t, te);
  return props.panel.clock?.includes(j) ? clock(cell) : cell.toLocaleString('en');
}
const rows = computed(() => {
  const needle = q.value.trim().toLowerCase();
  let r = props.panel.rows.filter(
    (row) => !needle || row.cells.some((c) => String(show(c, -1)).toLowerCase().includes(needle)),
  );
  if (by.value !== null) {
    const j = by.value;
    r = [...r].sort((a, b) => {
      const x = sortKey(a.cells[j] ?? null);
      const y = sortKey(b.cells[j] ?? null);
      const c =
        typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
      return desc.value ? -c : c;
    });
  }
  return r;
});
function sort(j: number) {
  if (by.value === j) desc.value = !desc.value;
  else {
    by.value = j;
    desc.value = j !== 0;
  }
}
</script>

<template>
  <div class="flex flex-col gap-3" data-testid="sortable-table">
    <div class="flex flex-wrap items-center gap-3">
      <h3 class="text-[15px] font-semibold text-page-text">{{ $t(panel.title) }}</h3>
      <span v-if="panel.note" class="text-13 text-page-muted">{{
        $t(panel.note.key, panel.note.values ?? {})
      }}</span>
      <input
        v-model="q"
        type="search"
        :placeholder="$t('appPage.list.search')"
        :aria-label="$t('appPage.list.searchIn', { list: $t(panel.title) })"
        class="ml-auto w-64 rounded-[10px] bg-page-raised px-3 py-2 max-lg:min-h-11 text-13 text-page-text placeholder:text-page-faint max-md:w-full"
        data-testid="list-search"
      />
    </div>
    <div class="overflow-x-auto rounded-[14px] bg-page-panel shadow-page-panel">
      <table class="w-full min-w-[36rem] text-13">
        <thead>
          <tr class="text-left">
            <th
              v-for="(c, j) in panel.columns"
              :key="c"
              scope="col"
              :aria-sort="by === j ? (desc ? 'descending' : 'ascending') : 'none'"
              class="px-3 py-2.5 first:pl-4"
            >
              <button
                type="button"
                class="app-eyebrow inline-flex items-center gap-1 hover:text-page-text max-lg:min-h-11 max-lg:min-w-11"
                data-testid="list-sort"
                @click="sort(j)"
              >
                {{ $t(c) }}<span v-if="by === j" aria-hidden="true">{{ desc ? '↓' : '↑' }}</span>
              </button>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="(r, i) in rows"
            :key="i"
            :class="[
              'border-t border-page-hairline',
              r.link ? 'cursor-pointer hover:bg-page-raised' : '',
            ]"
            data-testid="list-row"
            @click="r.link && emit('open', r)"
          >
            <td
              v-for="(cell, j) in r.cells"
              :key="j"
              :class="[
                'max-w-[26rem] truncate px-3 py-2.5 first:pl-4',
                j === 0 ? 'font-mono text-page-text' : 'text-page-muted tabular-nums',
              ]"
              :style="
                j === 0 && (r.severity === 'critical' || r.severity === 'warning')
                  ? {
                      color:
                        r.severity === 'critical'
                          ? 'var(--page-red-text)'
                          : 'var(--page-amber-text)',
                    }
                  : undefined
              "
            >
              <button
                v-if="j === 0 && r.link"
                type="button"
                class="max-w-full truncate text-left hover:underline max-lg:min-h-11 max-lg:min-w-11"
                @click.stop="emit('open', r)"
              >
                {{ show(cell, j) }}
              </button>
              <template v-else>{{ show(cell, j) }}</template>
            </td>
          </tr>
          <tr v-if="!rows.length">
            <td :colspan="panel.columns.length" class="px-4 py-4 text-page-muted">
              {{ $t('appPage.list.none') }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
