// Tiptap-Knoten für den Strafenrechner-Baustein. Markdown: ```strafen\n<JSON>\n```
import { Node } from '@tiptap/core';
import { VueNodeViewRenderer } from '@tiptap/vue-3';
import PenaltyBlockView from '../components/PenaltyBlockView.vue';
import { EMPTY_PENALTY } from './penaltyBlock';

export const PenaltyNode = Node.create({
    name: 'penaltyBlock',
    group: 'block',
    atom: true,
    draggable: true,
    selectable: true,
    // vor dem Codeblock prüfen, damit ```strafen nicht als normaler Code erscheint
    priority: 200,
    addAttributes() {
        return { data: { default: JSON.stringify(EMPTY_PENALTY) } };
    },
    parseHTML() {
        return [{ tag: 'div[data-penalty]', getAttrs: (el) => ({ data: (el as HTMLElement).getAttribute('data-penalty') }) }];
    },
    renderHTML({ node }) {
        return ['div', { 'data-penalty': node.attrs.data }];
    },
    markdownTokenName: 'code',
    parseMarkdown: (token: any, helpers: any) => {
        if (String(token.lang ?? '').trim() !== 'strafen') return [];
        return helpers.createNode('penaltyBlock', { data: String(token.text ?? '').trim() || JSON.stringify(EMPTY_PENALTY) });
    },
    renderMarkdown: (node: any) => `\`\`\`strafen\n${node.attrs?.data ?? JSON.stringify(EMPTY_PENALTY)}\n\`\`\``,
    addNodeView() {
        return VueNodeViewRenderer(PenaltyBlockView as any, { stopEvent: () => true });
    },
    addCommands() {
        return {
            insertPenaltyBlock:
                () =>
                ({ commands }: any) =>
                    commands.insertContent({ type: this.name, attrs: { data: JSON.stringify(EMPTY_PENALTY) } }),
        } as any;
    },
});
