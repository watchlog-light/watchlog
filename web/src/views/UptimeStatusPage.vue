<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ExternalLink,
  ImageUp,
  Trash2,
  TriangleAlert,
} from '@lucide/vue';
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api, ApiError } from '@/api/client';
import BaseButton from '@/components/ui/BaseButton.vue';
import ErrorState from '@/components/ui/ErrorState.vue';
import SkeletonDetailHeader from '@/components/ui/SkeletonDetailHeader.vue';
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue';
import { useLoader } from '@/composables/useLoader';
import {
  moved,
  slugFrom,
  statusPageProblem,
  type MonitorList,
  type StatusPageBody,
  type StatusPageSettings,
} from '@/lib/uptime';
import { useAuthStore } from '@/stores/auth';
import { useToastStore } from '@/stores/toast';

// The public status page's settings (ADR-290, slice 3): whether it is public, its name and
// address, the monitors it shows under their public names and in which order, staying out of
// search engines, the WatchLog line (Pro may remove it), and its logo. Viewers see it all,
// read-only. The page itself is served by the status host, never by the dashboard.
const { t } = useI18n();
const auth = useAuthStore();
const toast = useToastStore();
const LOGO_MAX = 256 * 1024;

const loader = useLoader(async () => {
  const [settings, list] = await Promise.all([
    api<StatusPageSettings>('/uptime/status-page'),
    api<MonitorList>('/uptime/monitors'),
  ]);
  return { settings, monitors: list.monitors };
});

const settings = ref<StatusPageSettings | null>(null);
const form = ref<StatusPageBody>({
  slug: '',
  name: '',
  enabled: true,
  noindex: false,
  watchlogLine: true,
  showResponseTimes: true,
  monitors: [],
});
/** Every monitor of the org, shown ones first in their order; `shown` ticks it. */
const rows = ref<{ id: string; name: string; publicName: string; shown: boolean }[]>([]);
const slugTouched = ref(false);

function fill(s: StatusPageSettings, monitors: { id: string; name: string }[]) {
  settings.value = s;
  const p = s.page;
  form.value = p
    ? {
        slug: p.slug,
        name: p.name,
        enabled: p.enabled,
        noindex: p.noindex,
        watchlogLine: p.watchlogLine,
        showResponseTimes: p.showResponseTimes ?? true,
        monitors: p.monitors,
      }
    : {
        slug: '',
        name: '',
        enabled: true,
        noindex: false,
        watchlogLine: true,
        showResponseTimes: true,
        monitors: [],
      };
  slugTouched.value = !!p;
  const shown = new Map((p?.monitors ?? []).map((m, i) => [m.id, { ...m, i }]));
  rows.value = [
    ...(p?.monitors ?? [])
      .map((m) => monitors.find((x) => x.id === m.id))
      .filter((m): m is { id: string; name: string } => !!m)
      .map((m) => ({
        id: m.id,
        name: m.name,
        publicName: shown.get(m.id)!.publicName,
        shown: true,
      })),
    ...monitors
      .filter((m) => !shown.has(m.id))
      .map((m) => ({ id: m.id, name: m.name, publicName: m.name, shown: false })),
  ];
}

onMounted(async () => {
  await loader.load();
  const d = loader.data.value;
  if (d) fill(d.settings, d.monitors);
});

const readOnly = computed(() => !auth.canManage);
const body = computed<StatusPageBody>(() => ({
  ...form.value,
  slug: form.value.slug.trim().toLowerCase(),
  name: form.value.name.trim(),
  monitors: rows.value
    .filter((r) => r.shown)
    .map((r) => ({ id: r.id, publicName: r.publicName.trim() })),
}));
const problem = computed(() => statusPageProblem(body.value));
const host = computed(() => {
  const base = settings.value?.base;
  return base ? `${base.replace(/^https?:\/\//, '')}/` : '';
});

function onName(v: string) {
  form.value.name = v;
  if (!slugTouched.value) form.value.slug = slugFrom(v);
}
function onSlug(v: string) {
  slugTouched.value = true;
  form.value.slug = v.toLowerCase();
}
function move(i: number, by: -1 | 1) {
  // Within the shown ones only: they lead the list.
  const shownCount = rows.value.filter((r) => r.shown).length;
  if (i + by < 0 || i + by >= shownCount) return;
  rows.value = moved(rows.value, i, by);
}
function toggle(i: number) {
  const r = rows.value[i]!;
  const rest = rows.value.filter((_, k) => k !== i);
  const shown = rest.filter((x) => x.shown);
  const hidden = rest.filter((x) => !x.shown);
  // A newly shown monitor goes last among the shown; a hidden one first among the hidden.
  rows.value = r.shown
    ? [...shown, { ...r, shown: false }, ...hidden]
    : [...shown, { ...r, shown: true }, ...hidden];
}

function problemText(err: unknown): string {
  if (err instanceof ApiError) return err.problem?.detail ?? err.problem?.title ?? err.message;
  return String(err);
}

const saving = ref(false);
const saveError = ref('');
async function save() {
  if (readOnly.value) return;
  if (problem.value) {
    saveError.value = t(problem.value);
    return;
  }
  saving.value = true;
  saveError.value = '';
  try {
    const s = await api<StatusPageSettings>('/uptime/status-page', {
      method: 'PUT',
      body: body.value,
    });
    fill(
      s,
      rows.value.map((r) => ({ id: r.id, name: r.name })),
    );
    toast.show(t('uptime.statusPage.saved'));
  } catch (err) {
    saveError.value = problemText(err);
  } finally {
    saving.value = false;
  }
}

const logoBusy = ref(false);
const logoError = ref('');
const fileInput = ref<HTMLInputElement | null>(null);
async function onLogo(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  logoError.value = '';
  if (file.size > LOGO_MAX) {
    logoError.value = t('uptime.statusPage.logoTooBig');
    return;
  }
  logoBusy.value = true;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    const s = await api<StatusPageSettings>('/uptime/status-page/logo', {
      method: 'PUT',
      body: { image: btoa(bin) },
    });
    settings.value = s;
    toast.show(t('uptime.statusPage.logoSaved'));
  } catch (err) {
    logoError.value = problemText(err);
  } finally {
    logoBusy.value = false;
  }
}
async function removeLogo() {
  logoBusy.value = true;
  logoError.value = '';
  try {
    settings.value = await api<StatusPageSettings>('/uptime/status-page/logo', {
      method: 'DELETE',
    });
  } catch (err) {
    logoError.value = problemText(err);
  } finally {
    logoBusy.value = false;
  }
}

const input =
  'h-11 w-full min-w-0 rounded-control border border-border-strong bg-surface-1 px-3 text-14 text-text placeholder:text-text-subtle focus:border-primary focus:outline-none disabled:opacity-60';
const iconButton =
  'inline-flex size-11 shrink-0 items-center justify-center rounded-control text-text-muted hover:bg-surface-2 hover:text-text disabled:opacity-40 lg:size-9';
</script>

<template>
  <div class="flex flex-col gap-5" data-testid="uptime-status-page">
    <RouterLink
      :to="{ name: 'uptime' }"
      class="inline-flex min-h-11 w-fit items-center gap-1.5 text-14 text-text-muted hover:text-text"
    >
      <ArrowLeft class="size-4" aria-hidden="true" />{{ $t('uptime.statusPage.back') }}
    </RouterLink>

    <ErrorState
      v-if="loader.error.value"
      :inline="loader.loaded.value"
      :message="$t('uptime.statusPage.error')"
      :retrying="loader.loading.value"
      @retry="loader.load"
    />
    <SkeletonDetailHeader v-if="loader.skeleton.value" :label="$t('common.loading')" />

    <template v-else-if="loader.loaded.value && settings">
      <header class="flex flex-wrap items-end justify-between gap-4">
        <div class="flex max-w-3xl flex-col gap-2">
          <h1 class="text-24 font-semibold tracking-tight text-text">
            {{ $t('uptime.statusPage.title') }}
          </h1>
          <p class="text-14 text-text-muted">{{ $t('uptime.statusPage.intro') }}</p>
        </div>
        <a
          v-if="settings.url && settings.page?.enabled && !settings.page.takenDown"
          :href="settings.url"
          target="_blank"
          rel="noopener"
          class="inline-flex min-h-11 items-center gap-2 rounded-control border border-border-strong px-4 text-14 font-medium text-text hover:bg-surface-2 lg:min-h-10"
          data-testid="status-page-open"
        >
          {{ $t('uptime.statusPage.open') }}<ExternalLink class="size-4" aria-hidden="true" />
        </a>
      </header>

      <p
        v-if="settings.page?.takenDown"
        class="flex items-start gap-2 rounded-card border border-critical/40 bg-critical/10 px-4 py-3 text-14 text-text"
        role="alert"
        data-testid="status-page-taken-down"
      >
        <TriangleAlert class="mt-0.5 size-4 shrink-0 text-critical-text" aria-hidden="true" />{{
          $t('uptime.statusPage.takenDown')
        }}
      </p>
      <p
        v-else-if="!settings.base"
        class="rounded-card border border-border bg-surface-1 px-4 py-3 text-14 text-text-muted"
      >
        {{ $t('uptime.statusPage.noHost') }}
      </p>

      <div class="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <form
          class="flex min-w-0 flex-col gap-6 rounded-card border border-border bg-surface-1 p-5 sm:p-6"
          novalidate
          data-testid="status-page-form"
          @submit.prevent="save"
        >
          <div class="flex flex-col gap-1">
            <ToggleSwitch
              v-model="form.enabled"
              class="self-start"
              :disabled="readOnly"
              data-testid="status-page-enabled"
            >
              <span class="text-14 font-semibold text-text">{{
                $t('uptime.statusPage.enabled')
              }}</span>
            </ToggleSwitch>
            <span class="text-13 text-text-muted">{{ $t('uptime.statusPage.enabledHint') }}</span>
          </div>

          <label class="flex flex-col gap-1.5">
            <span class="text-14 font-semibold text-text">{{ $t('uptime.statusPage.name') }}</span>
            <input
              :value="form.name"
              type="text"
              maxlength="80"
              autocomplete="off"
              :disabled="readOnly"
              :class="input"
              data-testid="status-page-name"
              @input="onName(($event.target as HTMLInputElement).value)"
            />
            <span class="text-13 text-text-muted">{{
              $t('uptime.statusPage.nameHint', { name: form.name.trim() || '…' })
            }}</span>
          </label>

          <label class="flex flex-col gap-1.5">
            <span class="text-14 font-semibold text-text">{{
              $t('uptime.statusPage.address')
            }}</span>
            <span
              class="flex min-w-0 items-center rounded-control border border-border-strong bg-surface-2 focus-within:border-primary"
            >
              <span
                v-if="host"
                class="shrink-0 truncate pl-3 font-mono text-13 text-text-muted max-sm:max-w-[45%]"
                aria-hidden="true"
                >{{ host }}</span
              >
              <input
                :value="form.slug"
                type="text"
                maxlength="40"
                autocomplete="off"
                spellcheck="false"
                autocapitalize="none"
                :disabled="readOnly"
                class="h-11 w-full min-w-0 rounded-r-control bg-surface-1 px-2 font-mono text-14 text-text focus:outline-none disabled:opacity-60"
                data-testid="status-page-slug"
                @input="onSlug(($event.target as HTMLInputElement).value)"
              />
            </span>
            <span class="text-13 text-text-muted">{{ $t('uptime.statusPage.addressHint') }}</span>
          </label>

          <fieldset class="flex min-w-0 flex-col gap-2.5">
            <legend class="mb-1 text-14 font-semibold text-text">
              {{ $t('uptime.statusPage.monitors') }}
            </legend>
            <p class="text-13 text-text-muted">{{ $t('uptime.statusPage.monitorsHint') }}</p>
            <p v-if="!rows.length" class="text-14 text-text-muted">
              {{ $t('uptime.statusPage.noMonitors') }}
            </p>
            <ul
              v-else
              class="flex flex-col divide-y divide-border rounded-card border border-border"
            >
              <li
                v-for="(r, i) in rows"
                :key="r.id"
                class="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5"
                data-testid="status-page-monitor"
                :data-shown="r.shown"
              >
                <label class="flex min-h-11 min-w-0 flex-1 basis-40 items-center gap-3 lg:min-h-9">
                  <input
                    type="checkbox"
                    :checked="r.shown"
                    :disabled="readOnly"
                    class="size-4 shrink-0 accent-primary"
                    :aria-label="$t('uptime.statusPage.show', { name: r.name })"
                    @change="toggle(i)"
                  />
                  <span class="truncate text-14 text-text">{{ r.name }}</span>
                </label>
                <template v-if="r.shown">
                  <input
                    v-model="r.publicName"
                    type="text"
                    maxlength="60"
                    :disabled="readOnly"
                    :aria-label="$t('uptime.statusPage.publicName', { name: r.name })"
                    :class="[input, 'flex-1 basis-40 lg:h-9']"
                    data-testid="status-page-public-name"
                  />
                  <span class="flex">
                    <button
                      type="button"
                      :class="iconButton"
                      :disabled="readOnly || i === 0"
                      :aria-label="$t('uptime.statusPage.up', { name: r.name })"
                      @click="move(i, -1)"
                    >
                      <ArrowUp class="size-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      :class="iconButton"
                      :disabled="readOnly || !rows[i + 1]?.shown"
                      :aria-label="$t('uptime.statusPage.down', { name: r.name })"
                      @click="move(i, 1)"
                    >
                      <ArrowDown class="size-4" aria-hidden="true" />
                    </button>
                  </span>
                </template>
              </li>
            </ul>
          </fieldset>

          <div class="flex flex-col gap-3">
            <div class="flex flex-col gap-1">
              <ToggleSwitch
                v-model="form.showResponseTimes"
                class="self-start"
                :disabled="readOnly"
                data-testid="status-page-response-times"
              >
                <span class="text-14 text-text">{{
                  $t('uptime.statusPage.showResponseTimes')
                }}</span>
              </ToggleSwitch>
              <span class="text-13 text-text-muted">{{
                $t('uptime.statusPage.showResponseTimesHint')
              }}</span>
            </div>
            <ToggleSwitch
              v-model="form.noindex"
              class="self-start"
              :disabled="readOnly"
              data-testid="status-page-noindex"
            >
              <span class="text-14 text-text">{{ $t('uptime.statusPage.noindex') }}</span>
            </ToggleSwitch>
            <div class="flex flex-col gap-1">
              <ToggleSwitch
                v-model="form.watchlogLine"
                class="self-start"
                :disabled="readOnly || !settings.canRemoveWatchlogLine"
                data-testid="status-page-line"
              >
                <span class="text-14 text-text">{{ $t('uptime.statusPage.watchlogLine') }}</span>
              </ToggleSwitch>
              <span v-if="!settings.canRemoveWatchlogLine" class="text-13 text-text-muted">{{
                $t('uptime.statusPage.watchlogLinePro')
              }}</span>
            </div>
          </div>

          <div v-if="!readOnly" class="flex flex-wrap items-center gap-3">
            <BaseButton type="submit" :loading="saving" data-testid="status-page-save">
              {{ $t('uptime.statusPage.save') }}
            </BaseButton>
            <p
              v-if="saveError"
              class="text-14 text-critical-text"
              role="alert"
              data-testid="status-page-error"
            >
              {{ saveError }}
            </p>
          </div>
        </form>

        <section
          class="flex h-fit flex-col gap-4 rounded-card border border-border bg-surface-1 p-5"
          aria-labelledby="status-page-logo"
          data-testid="status-page-logo"
        >
          <h2 id="status-page-logo" class="text-14 font-semibold text-text">
            {{ $t('uptime.statusPage.logo') }}
          </h2>
          <div class="flex items-center gap-3">
            <img
              v-if="settings.page?.logo"
              :src="settings.page.logo.dataUrl"
              :alt="$t('uptime.statusPage.logoAlt')"
              class="h-12 w-auto max-w-32 rounded-control object-contain"
            />
            <span
              v-else
              class="flex size-11 items-center justify-center rounded-control bg-text text-20 font-bold text-bg"
              aria-hidden="true"
              >{{ (form.name.trim()[0] ?? 'S').toUpperCase() }}</span
            >
            <span class="min-w-0 truncate text-16 font-bold text-text"
              >{{ form.name.trim() || '…' }} status</span
            >
          </div>
          <p class="text-13 text-text-muted">
            {{
              settings.page ? $t('uptime.statusPage.logoHint') : $t('uptime.statusPage.logoFirst')
            }}
          </p>
          <div v-if="!readOnly && settings.page" class="flex flex-wrap gap-2">
            <input
              ref="fileInput"
              type="file"
              accept="image/png,image/jpeg"
              class="sr-only"
              data-testid="status-page-logo-file"
              :aria-label="$t('uptime.statusPage.logoUpload')"
              @change="onLogo"
            />
            <BaseButton
              variant="secondary"
              :loading="logoBusy"
              data-testid="status-page-logo-upload"
              @click="fileInput?.click()"
            >
              <ImageUp class="size-4" aria-hidden="true" />{{ $t('uptime.statusPage.logoUpload') }}
            </BaseButton>
            <BaseButton
              v-if="settings.page.logo"
              variant="secondary"
              :disabled="logoBusy"
              data-testid="status-page-logo-remove"
              @click="removeLogo"
            >
              <Trash2 class="size-4" aria-hidden="true" />{{ $t('uptime.statusPage.logoRemove') }}
            </BaseButton>
          </div>
          <p v-if="logoError" class="text-14 text-critical-text" role="alert">{{ logoError }}</p>
        </section>
      </div>
    </template>
  </div>
</template>
