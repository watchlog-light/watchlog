<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script setup lang="ts">
import { LoaderCircle } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import {
  cloudApi,
  cloudErrorKey,
  funnel,
  leaveFor,
  problemCode,
  type BillingState,
} from '@/api/cloud';
import ActivationHeader from '@/components/activation/ActivationHeader.vue';
import ServerStack from '@/components/plan/ServerStack.vue';
import {
  MOST_SERVERS,
  readServers,
  readTerm,
  SLIDER_END,
  START_SERVERS,
  type ProTerm,
} from '@/lib/pro-step';
import { money, paidUnit, runningNow } from '@/lib/what-changed-upgrade';
import { useAuthStore } from '@/stores/auth';
import { usePlanStore } from '@/stores/plan';

// "How many servers do you have?" (ADR-363, Pay.dc.html): the step between "Start with Pro" on the
// website and Stripe's page. It starts with the number and the term chosen there; the amount on the
// button is what Stripe then shows as due today, an earlier month's credit taken off. Only an Owner
// on Free, with billing open, sees it: everyone else goes on to Plan & billing or the welcome page.
const { t } = useI18n();
const auth = useAuthStore();
const plan = usePlanStore();
const route = useRoute();
const router = useRouter();

const ready = ref(false);
const billing = ref<BillingState | null>(null);
const busy = ref(false);
const error = ref<string | null>(null);

const n = ref(readServers(route.query.servers) ?? START_SERVERS);
const term = ref<ProTerm>(readTerm(route.query.term) ?? 'monthly');
const yearly = computed(() => term.value === 'yearly');
const cancelled = computed(() => route.query.checkout === 'cancelled');

const unit = computed(() => paidUnit(plan.info));
const price = computed(() => plan.info?.price ?? null);
const usd = (amount: number) => money(amount, price.value?.currency ?? 'USD');
/** By the month never fewer than what runs now, as in Plan & billing; by the year it is a choice. */
const least = computed(() =>
  yearly.value ? (price.value?.annualMinimumNodes ?? 1) : runningNow(plan.info),
);
const end = computed(() => (least.value < SLIDER_END ? SLIDER_END : least.value * 2));
const set = (v: number) => (n.value = Math.min(MOST_SERVERS, Math.max(least.value, v)));
watch(least, () => set(n.value));

const total = computed(() =>
  price.value ? n.value * (yearly.value ? price.value.annualPerNode : price.value.perNodeMonth) : 0,
);
const credit = computed(() => Math.min(billing.value?.credit ?? 0, total.value));
/** What the button says and Stripe shows as due today. */
const amount = computed(() => usd(total.value - credit.value));
const count = computed(() => t(`activation.pro.count.${unit.value}`, { n: n.value }));
const monthsFree = computed(() =>
  price.value ? 12 - price.value.annualPerNode / price.value.perNodeMonth : 0,
);
/** How far along the slider's coloured part goes. */
const along = computed(
  () => `${Math.min(1, (n.value - least.value) / (end.value - least.value)) * 100}%`,
);
const freeLimit = computed(() => plan.info?.limits.nodes ?? null);

const PAYING = ['active', 'trialing', 'past_due', 'unpaid'];
const toPlan = () => router.replace({ name: 'settings', query: { tab: 'billing' } });
const toWelcome = () => router.replace({ name: 'welcome' });

async function readBilling() {
  billing.value = await cloudApi.billing().catch(() => null);
}
/** The plan, and billing's state as it is now: the shell's may be from earlier in the session. */
async function read() {
  const earlier = plan.billing !== null;
  await plan.load();
  if (earlier) await readBilling();
  else billing.value = plan.billing;
}

/** Where someone goes for whom the step isn't; undefined for those it is for. */
function elsewhere() {
  if (auth.user?.role !== 'owner') return toPlan();
  if (plan.info && plan.info.plan !== 'free') return toPlan();
  const b = billing.value;
  if (b?.subscription && PAYING.includes(b.subscription.status)) return toPlan();
  // Billing is off, or the plan can't be read: there is no price to show.
  if (b?.available && !b.live) return toWelcome();
  if (!price.value) return toWelcome();
}

onMounted(async () => {
  window.addEventListener('pageshow', back);
  if (auth.user?.role === 'owner') await read();
  if (elsewhere()) return;
  set(n.value);
  ready.value = true;
  funnel('pro_step_seen');
});
// The browser's Back from Stripe can bring this very page again: its button works again.
const back = (e: PageTransitionEvent) => {
  if (e.persisted) busy.value = false;
};
onBeforeUnmount(() => window.removeEventListener('pageshow', back));

async function pay() {
  if (busy.value) return;
  busy.value = true;
  error.value = null;
  try {
    if (!billing.value?.available) {
      const shown = amount.value;
      await readBilling();
      if (elsewhere()) return;
      if (!(billing.value as BillingState | null)?.available) {
        error.value = t('cloud.plan.billing.unavailableNow');
        busy.value = false;
        return;
      }
      // An earlier month's credit came with it: the new amount is read before it is paid.
      if (amount.value !== shown) {
        busy.value = false;
        return;
      }
    }
    // The address keeps the number, for the browser's Back.
    await router.replace({
      name: 'welcome-pro',
      query: { servers: String(n.value), term: term.value },
    });
    const { url } = await cloudApi.checkout(
      yearly.value ? 'annual' : 'monthly',
      n.value,
      'welcome',
    );
    leaveFor(url);
  } catch (err) {
    const code = problemCode(err);
    if (code === 'already-subscribed' || code === 'already-pro') return void toPlan();
    if (code === 'billing-not-live') return void toWelcome();
    error.value = t(cloudErrorKey(err));
    busy.value = false;
  }
}

function notNow() {
  funnel('pro_not_now');
  void toWelcome();
}

const TERMS = ['monthly', 'yearly'] as const;
</script>

<template>
  <div class="page flex min-h-screen flex-col text-16 text-text" :aria-busy="!ready">
    <ActivationHeader roomy />
    <main
      v-if="ready"
      class="mx-auto flex w-full max-w-[1048px] flex-col items-center gap-7 px-[23px] pt-[34px] pb-12 max-[761px]:px-[15px] max-[761px]:pt-[26px] max-[761px]:pb-10"
      data-testid="pro-step"
    >
      <div class="flex flex-col items-center gap-3.5 text-center">
        <span
          class="inline-flex items-center gap-2 rounded-full border border-primary-border bg-primary-soft px-[13px] py-1 text-14 text-ok-text"
          data-testid="pro-ready"
        >
          <span class="size-2 rounded-full bg-primary" aria-hidden="true" />
          {{ $t('activation.welcome.ready') }}
        </span>
        <h1
          class="text-[46px] leading-[1.1] font-[650] tracking-[-0.03em] text-balance max-[761px]:text-[30px]"
          data-testid="pro-title"
        >
          {{ $t(`activation.pro.title.${unit}`) }}
        </h1>
      </div>

      <section
        class="card grid w-full grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] overflow-hidden rounded-[22px] border border-primary-border bg-surface-1 max-[761px]:grid-cols-[minmax(0,1fr)]"
        :aria-label="$t('activation.pro.plan')"
        data-testid="pro-choice"
      >
        <div
          class="scene flex min-h-[440px] items-center max-[761px]:min-h-[226px]"
          data-testid="pro-scene"
        >
          <ServerStack :n="n" :label="count" class="block h-[360px] w-full max-[761px]:h-[206px]" />
        </div>
        <div
          class="flex flex-col px-9 pt-8 pb-[34px] max-[761px]:px-5 max-[761px]:pt-6 max-[761px]:pb-[26px]"
          data-testid="pro-form"
        >
          <div
            role="group"
            :aria-label="$t('activation.pro.how')"
            class="flex gap-1 rounded-full bg-surface-2 p-1"
            data-testid="pro-terms"
          >
            <button
              v-for="choice in TERMS"
              :key="choice"
              type="button"
              :aria-pressed="term === choice"
              :class="[
                'term min-h-11 flex-[1_1_0] rounded-full px-3 text-[15px] font-semibold whitespace-nowrap max-[761px]:flex-[1_1_auto] max-[761px]:text-14 max-[361px]:px-2',
                term === choice ? 'chosen bg-bg text-text' : 'text-text-muted hover:text-text',
              ]"
              :data-testid="`pro-${choice}`"
              @click="term = choice"
            >
              {{ $t(`activation.pro.${choice}`, { n: monthsFree }) }}
            </button>
          </div>

          <div class="mt-[26px] flex items-center justify-between gap-3">
            <button
              type="button"
              class="step"
              :aria-label="$t('activation.pro.less')"
              :disabled="n <= least"
              data-testid="pro-less"
              @click="set(n - 1)"
            >
              −
            </button>
            <span class="min-w-0 text-center" aria-live="polite">
              <b
                :class="[
                  'block leading-none font-[680] tracking-[-0.05em] tabular-nums',
                  n > 999
                    ? 'text-[60px] max-[761px]:text-48'
                    : 'text-[84px] max-[761px]:text-[72px]',
                ]"
                data-testid="pro-number"
                >{{ n }}</b
              >
              <span class="text-text-muted">{{ $t(`activation.pro.word.${unit}`, { n }, n) }}</span>
              <span class="sr-only">, {{ amount }}</span>
            </span>
            <button
              type="button"
              class="step"
              :aria-label="$t('activation.pro.more')"
              :disabled="n >= MOST_SERVERS"
              data-testid="pro-more"
              @click="set(n + 1)"
            >
              +
            </button>
          </div>
          <input
            type="range"
            class="range mt-2.5"
            :min="least"
            :max="end"
            :value="Math.min(n, end)"
            :aria-label="$t(`activation.pro.slider.${unit}`)"
            :aria-valuetext="`${count}, ${amount}`"
            :style="{ '--along': along }"
            data-testid="pro-slider"
            @input="set(Number(($event.target as HTMLInputElement).value))"
          />

          <p
            v-if="cancelled"
            class="mt-5 -mb-2 text-center text-[15px] font-semibold"
            role="status"
            data-testid="pro-not-charged"
          >
            {{ $t('activation.pro.notCharged') }}
          </p>
          <button
            type="button"
            class="mt-5 inline-flex min-h-[58px] items-center justify-center gap-2 rounded-[12px] bg-primary px-4 text-[18px] font-[650] text-on-primary transition-colors hover:bg-primary-hover disabled:cursor-progress"
            :disabled="busy"
            :aria-busy="busy"
            data-testid="pro-pay"
            @click="pay"
          >
            <LoaderCircle v-if="busy" class="size-5 animate-spin" aria-hidden="true" />
            {{ $t('activation.pro.pay', { amount }) }}
          </button>
          <p
            v-if="error"
            class="mt-3.5 text-center text-14 text-critical-text"
            role="alert"
            data-testid="pro-error"
          >
            {{ error }}
          </p>
          <p
            v-if="credit"
            class="mt-3.5 text-center text-[15px] text-text"
            data-testid="pro-credit"
          >
            {{ $t('activation.pro.credit', { total: usd(total), credit: usd(credit) }) }}
          </p>
          <p
            class="mt-3.5 text-center text-[15px] text-balance text-text-muted"
            data-testid="pro-note"
          >
            {{
              yearly
                ? $t(`activation.pro.noteYearly.${unit}`, {
                    perNode: usd(price?.perNodeMonth ?? 0),
                  })
                : $t('activation.pro.noteMonthly')
            }}
          </p>
        </div>
      </section>

      <button
        type="button"
        class="inline-flex min-h-11 items-center text-center font-semibold hover:text-primary-hover"
        data-testid="pro-not-now"
        @click="notNow"
      >
        {{
          freeLimit === null
            ? $t('activation.pro.notNowPlain')
            : $t(`activation.pro.notNow.${unit}`, { n: freeLimit }, freeLimit)
        }}
      </button>
    </main>
  </div>
</template>

<style scoped>
.page {
  background:
    radial-gradient(760px 300px at 50% 0%, var(--primary-soft), transparent 75%), var(--bg);
}
.card {
  box-shadow: 0 0 70px -24px var(--primary-glow);
}
.scene {
  background: var(--pay-scene);
}
.chosen {
  box-shadow: 0 0 0 1px var(--border-strong);
}
.step {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 52px;
  height: 52px;
  border: 1px solid var(--border-strong);
  border-radius: 50%;
  background: var(--bg);
  color: var(--text);
  font-size: 26px;
  line-height: 1;
}
.step:hover:enabled {
  background: var(--surface-2);
}
.step:disabled {
  cursor: not-allowed;
  color: var(--text-subtle);
}
.range {
  --track: linear-gradient(90deg, var(--primary) 0 var(--along), var(--pay-rest) var(--along));
  display: block;
  width: 100%;
  height: 44px;
  appearance: none;
  background: transparent;
  cursor: ew-resize;
}
.range::-webkit-slider-runnable-track {
  height: 8px;
  border-radius: 9px;
  background: var(--track);
}
.range::-webkit-slider-thumb {
  width: 30px;
  height: 30px;
  margin-top: -11px;
  appearance: none;
  border-radius: 50%;
  background: var(--pay-knob);
  box-shadow: var(--pay-knob-shadow);
}
.range::-moz-range-track {
  height: 8px;
  border-radius: 9px;
  background: var(--track);
}
.range::-moz-range-thumb {
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: 50%;
  background: var(--pay-knob);
  box-shadow: var(--pay-knob-shadow);
}
</style>
