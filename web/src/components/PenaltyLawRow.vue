<script setup lang="ts">
// Eine Zeile im Strafenrechner: Vorschrift mit Regelstrafmaß. Eine Variante → Klick fügt hinzu,
// mehrere Varianten (z. B. km/h-Stufen) → Klick klappt die Stufen auf.
import { computed } from 'vue';
import { TAG_LABELS, TAG_TONE, variantSummary } from '../lib/laws';
import Icon from './Icon.vue';

const props = defineProps<{ law: any; count: number; expanded: boolean; showBook?: boolean }>();
const emit = defineEmits<{ add: [variant: number]; toggle: [] }>();

const single = computed(() => props.law.variants.length === 1);
const value = computed(() => (single.value ? variantSummary(props.law.variants[0]) : `${props.law.variants.length} Stufen`));
function main() {
    if (single.value) emit('add', 0);
    else emit('toggle');
}
</script>

<template>
    <div class="lr" :class="{ on: count, open: expanded && !single }">
        <button class="lmain" :title="single ? 'Hinzufügen' : 'Stufen anzeigen'" @click="main">
            <span class="num">§ {{ law.num }}<small v-if="showBook"> {{ law.short }}</small></span>
            <span class="ttl">{{ law.title }}</span>
            <span class="tags">
                <span v-for="t in law.tags" :key="t" class="chip tiny" :class="TAG_TONE[t]" :title="TAG_LABELS[t] ?? t">{{ t }}</span>
            </span>
            <span class="val" :class="{ faint: !single }">{{ value }}</span>
            <span class="act" :class="{ cnt: count }">
                <template v-if="count">{{ count }}</template>
                <Icon v-else-if="single" name="plus" :size="15" />
                <Icon v-else name="chevron" :size="15" class="chev" />
            </span>
        </button>
        <div v-if="expanded && !single" class="vars">
            <button v-for="(v, vi) in law.variants" :key="vi" class="var" :title="v.extra ?? ''" @click="emit('add', Number(vi))">
                <span class="vl">{{ v.label || 'Regelfall' }}</span>
                <span class="vv">{{ variantSummary(v) }}</span>
                <Icon name="plus" :size="14" class="faint" />
            </button>
        </div>
    </div>
</template>

<style scoped>
.lr {
    border-bottom: 1px solid var(--line);
}
.lr.on .num {
    color: var(--accent-2);
}
.lmain {
    display: grid;
    grid-template-columns: 74px minmax(0, 1fr) auto auto 26px;
    gap: var(--s2);
    align-items: center;
    width: 100%;
    min-height: 34px;
    padding: 4px var(--s2) 4px var(--s3);
    border: 0;
    background: transparent;
    color: var(--text);
    font: 400 13px var(--font);
    text-align: left;
    cursor: pointer;
}
.lmain:hover {
    background: var(--surface-2);
}
.num {
    font-weight: 600;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
}
.num small {
    font-weight: 500;
    color: var(--text-3);
    font-size: 11.5px;
}
.ttl {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.tags {
    display: flex;
    gap: 3px;
}
.chip.tiny {
    height: 18px;
    padding: 0 5px;
    font-size: 10.5px;
}
.val {
    font-weight: 600;
    font-size: 12.5px;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
}
.val.faint {
    font-weight: 500;
}
.act {
    display: inline-grid;
    place-items: center;
    width: 24px;
    height: 22px;
    border-radius: var(--r-xs);
    border: 1px solid var(--line-strong);
    color: var(--text-2);
    font-size: 11.5px;
    font-weight: 700;
}
.act.cnt {
    border-color: var(--accent-line);
    background: var(--accent-soft);
    color: var(--accent-2);
}
.lmain:hover .act {
    border-color: var(--accent-line);
    color: var(--text);
}
.chev {
    transition: transform 0.15s var(--ease);
}
.open .chev {
    transform: rotate(90deg);
}
.vars {
    display: grid;
    gap: 2px;
    padding: 2px var(--s2) var(--s2) calc(74px + var(--s3) + var(--s2));
}
.var {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto 16px;
    gap: var(--s2);
    align-items: center;
    padding: 4px var(--s2);
    border: 1px solid var(--line);
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--text);
    font: 400 12.5px var(--font);
    text-align: left;
    cursor: pointer;
}
.var:hover {
    border-color: var(--accent-line);
    background: var(--surface-3);
}
.vl {
    color: var(--text-2);
}
.vv {
    font-weight: 600;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
}
/* Schmal: Kennzeichnungen weglassen, Stufen weniger tief einrücken */
@container (max-width: 520px) {
    .lmain {
        grid-template-columns: 62px minmax(0, 1fr) auto 26px;
        padding-left: var(--s2);
    }
    .tags {
        display: none;
    }
    .vars {
        padding-left: var(--s5);
    }
}
</style>
