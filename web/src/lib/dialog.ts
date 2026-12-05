import { reactive } from 'vue';

/**
 * Eigene Rückfragen statt window.confirm/prompt: Die laufen im FiveM-Tablet (NUI) nicht zuverlässig
 * und sehen im Browser fremd aus. Angezeigt von components/AppDialog.vue.
 */
export const dialog = reactive({
    open: false,
    title: '',
    text: '',
    input: null as null | { value: string; placeholder: string; required: boolean },
    confirmLabel: 'OK',
    danger: false,
    resolve: null as null | ((v: string | boolean | null) => void),
});

function show(o: { title?: string; text: string; input?: { value?: string; placeholder?: string; required?: boolean }; confirmLabel?: string; danger?: boolean }) {
    dialog.resolve?.(null);
    return new Promise<string | boolean | null>((resolve) => {
        Object.assign(dialog, {
            open: true,
            title: o.title ?? '',
            text: o.text,
            input: o.input ? { value: o.input.value ?? '', placeholder: o.input.placeholder ?? '', required: !!o.input.required } : null,
            confirmLabel: o.confirmLabel ?? (o.danger ? 'Löschen' : 'OK'),
            danger: !!o.danger,
            resolve,
        });
    });
}

export function closeDialog(value: string | boolean | null) {
    const r = dialog.resolve;
    dialog.open = false;
    dialog.resolve = null;
    r?.(value);
}

/** Ja/Nein-Rückfrage. danger: rote Schaltfläche (Standard, wenn der Text „löschen“ enthält). */
export async function ask(text: string, opts: { title?: string; confirmLabel?: string; danger?: boolean } = {}): Promise<boolean> {
    const danger = opts.danger ?? /lösch|entfern|blockier|verlass|panik/i.test(text);
    return (await show({ text, ...opts, danger, confirmLabel: opts.confirmLabel ?? (danger ? 'Ja, ausführen' : 'OK') })) === true;
}

/** Texteingabe. Gibt null bei Abbruch zurück. */
export async function askText(text: string, opts: { title?: string; value?: string; placeholder?: string; required?: boolean; confirmLabel?: string } = {}): Promise<string | null> {
    const r = await show({ text, title: opts.title, confirmLabel: opts.confirmLabel ?? 'OK', input: { value: opts.value, placeholder: opts.placeholder, required: opts.required } });
    return typeof r === 'string' ? r : null;
}
