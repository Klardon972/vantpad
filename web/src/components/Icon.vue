<script setup lang="ts">
// Eigene, schlichte Linien-Icons (1.5px, 20er Raster). Nur für Navigation und Bedienelemente, nie als Deko.
defineProps<{ name: string; size?: number }>();
const paths: Record<string, string> = {
    patients: 'M10 16.5s-6-3.6-6-8a3.3 3.3 0 0 1 6-1.9 3.3 3.3 0 0 1 6 1.9c0 4.4-6 8-6 8ZM8 9.5h4M10 7.5v4',
    orders: 'M6.5 4.5h7a1 1 0 0 1 1 1v11h-9v-11a1 1 0 0 1 1-1ZM8 3.5h4v2H8zM8 9h4M8 12h2.5',
    home: 'M3.5 9.5 10 4l6.5 5.5V16a1 1 0 0 1-1 1h-3.5v-4.5h-4V17H4.5a1 1 0 0 1-1-1z',
    citizens: 'M10 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm-5.5 7c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5',
    vehicles: 'M3.5 13.5V11l1.6-4.2A1.5 1.5 0 0 1 6.5 6h7a1.5 1.5 0 0 1 1.4.8l1.6 4.2v2.5M3.5 13.5h13M3.5 13.5V15h2v-1.5m9 0V15h2v-1.5M6 10.5h.01M14 10.5h.01',
    documents: 'M5.5 3.5h6l3 3v10h-9zM11.5 3.5v3h3M8 10h4M8 13h4',
    dispatch: 'M10 17s-5-4.3-5-8.5a5 5 0 0 1 10 0C15 12.7 10 17 10 17Zm0-6.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
    livemap: 'M3.5 5.5 7.5 4l5 1.5 4-1.5v10.5l-4 1.5-5-1.5-4 1.5zM7.5 4v10.5m5-9V16',
    staff: 'M7 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Zm6.5 0a2 2 0 1 0 0-4m-11 11c.5-2.6 2.3-4 4.5-4s4 1.4 4.5 4m2-4c1.6.3 2.7 1.6 3 3.5',
    timeclock: 'M10 16.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13ZM10 6.5V10l2.5 1.5',
    calendar: 'M4 6a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v9.5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM4 8.5h12M7.5 3.5v3m5-3v3',
    mail: 'M3.5 5.5h13v9h-13zM3.5 6l6.5 5 6.5-5',
    laws: 'M10 3.5v13M6 16.5h8M4.5 6h11M4.5 6 2.5 11a2 2 0 0 0 4 0zM15.5 6l-2 5a2 2 0 0 0 4 0z',
    factions: 'M4 16.5V4.5l6-1 6 1v12M7.5 16.5v-3h5v3M7.5 7.5h.01m5 0h.01M7.5 10.5h.01m5 0h.01',
    audit: 'M4.5 5h11M4.5 10h11M4.5 15h7',
    settings: 'M10 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM10 3v2m0 10v2m7-7h-2M5 10H3m11.95-4.95-1.4 1.4m-7.1 7.1-1.4 1.4m9.9 0-1.4-1.4m-7.1-7.1-1.4-1.4',
    search: 'M9 15a6 6 0 1 0 0-12 6 6 0 0 0 0 12Zm7.5 1.5-3.2-3.2',
    check: 'm4.5 10.5 3.5 3.5 7.5-8',
    x: 'M5.5 5.5l9 9m0-9-9 9',
    chevron: 'm8 5 5 5-5 5',
    back: 'm12 5-5 5 5 5',
    plus: 'M10 4.5v11M4.5 10h11',
    spark: 'M10 3.5 11.6 8.4 16.5 10 11.6 11.6 10 16.5 8.4 11.6 3.5 10 8.4 8.4Z',
    logout: 'M8 4.5H5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h3M12 13.5 15.5 10 12 6.5M15.5 10H8',
    bolt: 'M11 3 5 11.5h5L9 17l6-8.5h-5z',
    shield: 'M10 3.5 4.5 5.5v4.2c0 3.4 2.3 5.8 5.5 6.8 3.2-1 5.5-3.4 5.5-6.8V5.5z',
    db: 'M10 7c3.3 0 6-1 6-2.2S13.3 2.5 10 2.5 4 3.5 4 4.8 6.7 7 10 7Zm-6-2.2v10.4c0 1.3 2.7 2.3 6 2.3s6-1 6-2.3V4.8M4 10c0 1.3 2.7 2.3 6 2.3s6-1 6-2.3',
    link: 'M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-.8.8m-.8 5.4a3 3 0 0 0-4.2 0L2.7 13.5a3 3 0 0 0 4.2 4.2l.8-.8',
    sync: 'M15.5 8A5.7 5.7 0 0 0 5 6.2L3.5 8m1 4a5.7 5.7 0 0 0 10.5 1.8L16.5 12M3.5 4v4h4m9 8v-4h-4',
    pin: 'M10 12v5M6.5 12h7l-1-3V4.5h-5V9z',
    grip: 'M7.5 5h.01M12.5 5h.01M7.5 10h.01M12.5 10h.01M7.5 15h.01M12.5 15h.01',
    menu: 'M3.5 6h13M3.5 10h13M3.5 14h13',
    rotate: 'M7 2.5h6a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 12V4A1.5 1.5 0 0 1 7 2.5ZM3 11.5a7 7 0 0 0 6.5 6M3 11.5l-1.2 2M3 11.5l2 1',
};
</script>

<template>
    <svg :width="size ?? 18" :height="size ?? 18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path :d="paths[name] ?? ''" />
    </svg>
</template>
