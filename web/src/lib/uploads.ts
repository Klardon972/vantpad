// Bilder hochladen und anzeigen.
// Hochladen: Bild im Browser verkleinern (längste Seite höchstens 1600 px), dann als data-URL an /api/uploads.
// Anzeigen: im Normalfall direkt /api/uploads/<key>. Im Notbetrieb gibt es keinen HTTP-Server – dort wird das Bild
// über die normale API (Spielserver) als base64 geholt und als data-URL gesetzt.
import { get, NUI, post } from './api';

const MAX_SIDE = 1600;
const MAX_BYTES = 1_400_000;
const UPLOAD_RE = /^\/api\/uploads\/([a-f0-9]{32})$/;

export const isUploadSrc = (src: string | null | undefined) => !!src && UPLOAD_RE.test(src);

function readAsDataUrl(blob: Blob): Promise<string> {
    return new Promise((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result));
        r.onerror = () => rej(new Error('Das Bild konnte nicht gelesen werden.'));
        r.readAsDataURL(blob);
    });
}

function loadImage(url: string): Promise<HTMLImageElement> {
    return new Promise((res, rej) => {
        const img = new Image();
        img.onload = () => res(img);
        img.onerror = () => rej(new Error('Das Bild konnte nicht gelesen werden.'));
        img.src = url;
    });
}

/** Verkleinert große Bilder; kleine (und animierte GIFs) bleiben unverändert. */
async function prepare(file: Blob): Promise<string> {
    if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) throw new Error('Nur Bilder im Format PNG, JPG, GIF oder WebP.');
    const original = await readAsDataUrl(file);
    if (file.type === 'image/gif') {
        if (file.size > MAX_BYTES) throw new Error('Das GIF ist zu groß (höchstens 1,4 MB).');
        return original;
    }
    const img = await loadImage(original);
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    if (scale === 1 && file.size <= 400_000) return original;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const q of [0.86, 0.75, 0.6]) {
        let out = canvas.toDataURL('image/webp', q);
        if (!out.startsWith('data:image/webp')) out = canvas.toDataURL('image/jpeg', q);
        if (out.length * 0.75 <= MAX_BYTES) return out;
    }
    throw new Error('Das Bild ist zu groß.');
}

/** Lädt ein Bild hoch und gibt die Adresse für Markdown zurück (/api/uploads/<key>). */
export async function uploadImage(file: Blob): Promise<string> {
    const data = await prepare(file);
    const r = await post<{ url: string }>('/api/uploads', { data });
    return r.url;
}

/** Erstes Bild aus einer Dateiliste (Einfügen/Ablegen). */
export function imageFrom(list: FileList | DataTransferItemList | null | undefined): File | null {
    if (!list) return null;
    for (const x of Array.from(list as ArrayLike<File | DataTransferItem>)) {
        const f = x instanceof File ? x : x.kind === 'file' ? x.getAsFile() : null;
        if (f && f.type.startsWith('image/')) return f;
    }
    return null;
}

// ------------------------------------------------------------------ Anzeige im Notbetrieb
const cache = new Map<string, Promise<string>>();
/** Adresse, die ein <img> laden kann (im Notbetrieb eine data-URL). */
export function resolveUpload(src: string): Promise<string> {
    if (!NUI || !isUploadSrc(src)) return Promise.resolve(src);
    let p = cache.get(src);
    if (!p) {
        p = get<{ mime: string; data: string }>(`${src}?format=json`).then((r) => `data:${r.mime};base64,${r.data}`);
        p.catch(() => cache.delete(src));
        cache.set(src, p);
    }
    return p;
}

/** Notbetrieb: Bilder aus gerendertem Markdown nachladen (v-html kann keine eigenen Adressen auflösen). */
export function fillUploads(root: ParentNode) {
    if (!NUI) return;
    root.querySelectorAll<HTMLImageElement>('img[data-upload]').forEach((img) => {
        const src = img.dataset.upload!;
        img.removeAttribute('data-upload');
        resolveUpload(src)
            .then((u) => (img.src = u))
            .catch(() => (img.alt = img.alt || 'Bild nicht verfügbar'));
    });
}

export function watchUploads() {
    if (!NUI || typeof MutationObserver === 'undefined') return;
    fillUploads(document);
    new MutationObserver(() => fillUploads(document)).observe(document.body, { childList: true, subtree: true });
}
