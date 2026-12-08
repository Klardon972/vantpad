<script setup lang="ts">
// Bildbetrachter: Klick auf ein Vorschaubild in einer Leseansicht (.paper-read, .md) öffnet es groß.
// Mehrere Bilder auf der Seite: mit Pfeiltasten bzw. Pfeilen blättern. Esc oder Klick daneben schließt.
import { onMounted, onUnmounted, ref } from 'vue';

const list = ref<{ src: string; alt: string }[]>([]);
const index = ref(-1);

function onClick(e: MouseEvent) {
    const img = (e.target as HTMLElement | null)?.closest?.('img') as HTMLImageElement | null;
    if (!img || e.button !== 0) return;
    const root = img.closest('.paper-read, .md');
    if (!root || img.closest('a')) return;
    e.preventDefault();
    const all = Array.from(root.querySelectorAll<HTMLImageElement>('img')).filter((x) => x.src && !x.src.startsWith('data:image/gif'));
    list.value = all.map((x) => ({ src: x.currentSrc || x.src, alt: x.alt }));
    index.value = Math.max(0, all.indexOf(img));
}
function close() {
    index.value = -1;
}
function go(d: number) {
    if (list.value.length < 2) return;
    index.value = (index.value + d + list.value.length) % list.value.length;
}
function onKey(e: KeyboardEvent) {
    if (index.value < 0) return;
    if (e.key === 'Escape') (e.stopPropagation(), close());
    else if (e.key === 'ArrowRight') go(1);
    else if (e.key === 'ArrowLeft') go(-1);
}
onMounted(() => {
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey, true);
});
onUnmounted(() => {
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey, true);
});
</script>

<template>
    <Teleport to="body">
        <div v-if="index >= 0 && list[index]" class="iv" role="dialog" aria-label="Bild" @click.self="close">
            <img :src="list[index].src" :alt="list[index].alt" class="iv-img" />
            <div class="iv-bar">
                <span v-if="list[index].alt" class="iv-alt">{{ list[index].alt }}</span>
                <span v-if="list.length > 1" class="iv-n">{{ index + 1 }} / {{ list.length }}</span>
            </div>
            <button v-if="list.length > 1" type="button" class="iv-nav prev" aria-label="Vorheriges Bild" @click="go(-1)">‹</button>
            <button v-if="list.length > 1" type="button" class="iv-nav next" aria-label="Nächstes Bild" @click="go(1)">›</button>
            <button type="button" class="iv-close" aria-label="Schließen" @click="close">×</button>
        </div>
    </Teleport>
</template>

<style scoped>
.iv {
    position: fixed;
    inset: 0;
    z-index: 2000;
    display: grid;
    place-items: center;
    padding: 48px 56px;
    background: rgba(8, 8, 12, 0.86);
    cursor: zoom-out;
}
.iv-img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    border-radius: 4px;
    box-shadow: 0 10px 40px rgba(0, 0, 0, 0.5);
    cursor: default;
}
.iv-bar {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 12px;
    display: flex;
    justify-content: center;
    gap: 14px;
    color: #ddd;
    font-size: 13px;
    pointer-events: none;
}
.iv-nav,
.iv-close {
    position: absolute;
    border: 0;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.12);
    color: #fff;
    cursor: pointer;
}
.iv-nav {
    top: 50%;
    width: 40px;
    height: 40px;
    margin-top: -20px;
    font-size: 26px;
    line-height: 1;
}
.iv-nav.prev {
    left: 10px;
}
.iv-nav.next {
    right: 10px;
}
.iv-close {
    top: 10px;
    right: 10px;
    width: 34px;
    height: 34px;
    font-size: 22px;
}
.iv-nav:hover,
.iv-close:hover {
    background: rgba(255, 255, 255, 0.24);
}
</style>
