/**
 * UI/Text — one styled text run with the documented variant size steps.
 */
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html, nothing } from 'lit';
import { readmeDescription } from '../../_readme';

type TextVariant = 'body' | 'h1' | 'h2' | 'h3' | 'h4' | 'caption';

interface TextArgs {
    /** `body` is the default (no attribute). */
    variant: TextVariant;
    content: string;
}

const VARIANTS: TextVariant[] = ['body', 'h1', 'h2', 'h3', 'h4', 'caption'];

const meta = {
    title: 'UI/Text',
    tags: ['autodocs'],
    parameters: {
        layout: 'padded',
        docs: { description: { component: readmeDescription('ui/text') } },
    },
    argTypes: {
        variant: { control: 'select', options: VARIANTS },
        content: { control: 'text' },
    },
    args: { variant: 'body', content: 'Two responders acknowledged the alert.' },
    render: ({ variant, content }) => html`
        <nd-text variant=${variant === 'body' ? nothing : variant}>${content}</nd-text>
    `,
} satisfies Meta<TextArgs>;

export default meta;
type Story = StoryObj<TextArgs>;

/** The default body run. */
export const Default: Story = {};

/** The heading steps, largest first. */
export const Headings: Story = {
    render: () => html`
        <nd-text variant="h1">Page title</nd-text>
        <nd-text variant="h2">Section heading</nd-text>
        <nd-text variant="h3">Subsection heading</nd-text>
        <nd-text variant="h4">Minor heading</nd-text>
    `,
};

/** Supporting text for meta lines. */
export const Caption: Story = {
    render: () => html`<nd-text variant="caption">Updated 12:04 UTC</nd-text>`,
};
