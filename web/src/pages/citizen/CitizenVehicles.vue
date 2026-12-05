<script setup lang="ts">
// Fahrzeuge der Person: Kennzeichen, Typ, Modell, Fahndungsstatus; Klick öffnet die Fahrzeugakte.
import { computed } from 'vue';
import VehicleModel from '../../components/VehicleModel.vue';
import { useCitizen } from '../../lib/citizen';

const { data } = useCitizen();
const TYPE: Record<string, string> = { car: 'PKW', automobile: 'PKW', bike: 'Motorrad', motorcycle: 'Motorrad', boat: 'Boot', plane: 'Flugzeug', heli: 'Hubschrauber', helicopter: 'Hubschrauber', truck: 'LKW' };
const vehicles = computed<any[]>(() => [...(data.value.vehicles ?? [])].sort((a, b) => Number(!!b.wanted) - Number(!!a.wanted) || a.plate.localeCompare(b.plate)));
const wantedCount = computed(() => vehicles.value.filter((v) => v.wanted).length);
</script>

<template>
    <section>
        <div class="s-head">
            <h2>Fahrzeuge</h2>
            <span class="faint small">{{ vehicles.length }} zugelassen<template v-if="wantedCount"> · {{ wantedCount }} zur Fahndung</template></span>
        </div>
        <table v-if="vehicles.length" class="table">
            <thead>
                <tr>
                    <th>Kennzeichen</th>
                    <th>Typ</th>
                    <th>Modell</th>
                    <th>Status</th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="v in vehicles" :key="v.plate" class="clickable" @click="$router.push(`/vehicles/${encodeURIComponent(v.plate)}`)">
                    <td><span class="plate">{{ v.plate }}</span></td>
                    <td class="muted">{{ TYPE[v.type] ?? v.type ?? '–' }}</td>
                    <td><VehicleModel :info="v.modelInfo" :raw="v.model" /></td>
                    <td>
                        <span v-if="v.wanted" class="chip bad" :title="v.wantedReason ?? ''">Fahndung</span>
                        <span v-else class="faint">–</span>
                    </td>
                </tr>
            </tbody>
        </table>
        <p v-else class="empty">Keine Fahrzeuge auf diese Person zugelassen.</p>
    </section>
</template>

<style scoped>
section {
    display: grid;
    gap: var(--s3);
}
.s-head {
    display: flex;
    align-items: baseline;
    gap: 10px;
    padding-bottom: var(--s2);
    border-bottom: 1px solid var(--line-strong);
}
.empty {
    margin: 0;
    color: var(--text-3);
    font-size: 13px;
}
.small {
    font-size: 12px;
}
</style>
