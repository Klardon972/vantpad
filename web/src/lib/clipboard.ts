// Text in die Zwischenablage. Im FiveM-Tablet (CEF im iframe) ist navigator.clipboard meist gesperrt oder fehlt –
// deshalb zuerst der klassische Weg über ein unsichtbares Textfeld (execCommand), danach die moderne Schnittstelle.
export async function copyText(text: string): Promise<boolean> {
    const value = String(text ?? '');
    if (!value) return false;
    const active = document.activeElement as HTMLElement | null;
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, value.length);
    let ok = false;
    try {
        ok = document.execCommand('copy');
    } catch {
        ok = false;
    }
    ta.remove();
    active?.focus?.({ preventScroll: true });
    if (ok) return true;
    try {
        await navigator.clipboard?.writeText(value);
        return !!navigator.clipboard;
    } catch {
        return false;
    }
}
