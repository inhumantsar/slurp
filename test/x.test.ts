jest.mock('obsidian', () => ({ requestUrl: jest.fn() }));
jest.mock('../src/lib/logger', () => ({
    logger: () => ({ debug: jest.fn(), error: jest.fn() }),
}));

import { JSDOM } from 'jsdom';
import { requestUrl } from 'obsidian';
import { buildXHtml, getXStatusRef, type IXTweet } from '../src/lib/x';
import { fetchHtml, parseMetadata, parsePage } from '../src/parse';
import type { IFrontMatterProp, TFrontMatterProps } from '../src/types';

const mockedRequestUrl = requestUrl as jest.MockedFunction<typeof requestUrl>;

const POST_URL = 'https://x.com/someone/status/2130726328886317398?a=abc&s=09';

const paragraph = (n: number) => ({
    type: 'unstyled',
    text: `Paragraph ${n} explains, at some length, how a folder of Markdown notes can work as a reliable second brain.`,
});

const SAMPLE_ARTICLE_POST: IXTweet = {
    url: 'https://x.com/someone/status/2130726328886317398',
    text: 'https://x.com/i/article/2130720033190080512',
    created_timestamp: 1796839718,
    author: { name: 'Some One', screen_name: 'someone' },
    article: {
        title: 'Second Brain: Folder Workflow & Proof',
        preview_text: 'Most people save everything and trust nothing.',
        created_at: '2026-12-09T18:08:38.000Z',
        modified_at: '2026-12-09T19:00:00.000Z',
        cover_media: { media_info: { original_img_url: 'https://pbs.twimg.com/media/cover.jpg' } },
        media_entities: [{ media_id: '42', media_info: { original_img_url: 'https://pbs.twimg.com/media/42.jpg' } }],
        content: {
            blocks: [
                paragraph(1),
                { type: 'header-two', text: 'The layout' },
                {
                    type: 'unordered-list-item',
                    text: 'Instructions. A CLAUDE.md file tells Claude Code where facts live.',
                    inlineStyleRanges: [{ offset: 0, length: 13, style: 'Bold' }],
                    entityRanges: [{ offset: 37, length: 11, key: 1 }],
                },
                { type: 'unordered-list-item', text: 'Evidence <in> refs/ & topics/.' },
                { type: 'atomic', text: ' ', entityRanges: [{ offset: 0, length: 1, key: 0 }] },
                { type: 'atomic', text: ' ', entityRanges: [{ offset: 0, length: 1, key: 2 }] },
                { type: 'unstyled', text: '' },
                ...[2, 3, 4, 5].map(paragraph),
            ],
            entityMap: [
                { key: '0', value: { type: 'MARKDOWN', data: { markdown: '```bash\nls brain/\necho "<ok>"\n```' } } },
                { key: '1', value: { type: 'LINK', data: { url: 'https://code.claude.com/docs' } } },
                { key: '2', value: { type: 'MEDIA', data: { mediaItems: [{ mediaId: '42' }] } } },
            ],
        },
    },
};

const SAMPLE_TWEET: IXTweet = {
    url: 'https://x.com/jack/status/20',
    text: 'just setting up my twttr',
    created_timestamp: 1142974214,
    author: { name: 'jack', screen_name: 'jack' },
    media: { photos: [{ url: 'https://pbs.twimg.com/media/photo.jpg' }] },
};

const parseDoc = (html: string) => new JSDOM(html).window.document;

const createProps = (entries: Array<[string, string[]]>): TFrontMatterProps =>
    new Map(entries.map(([id, metaFields]) => [id, { id, metaFields } as IFrontMatterProp])) as TFrontMatterProps;

describe('getXStatusRef', () => {
    it('extracts the post id from x.com and twitter.com links', () => {
        expect(getXStatusRef(POST_URL)).toEqual({ id: '2130726328886317398' });
        expect(getXStatusRef('https://twitter.com/jack/status/20')).toEqual({ id: '20' });
        expect(getXStatusRef('https://mobile.twitter.com/jack/status/20/photo/1')).toEqual({ id: '20' });
        expect(getXStatusRef('https://www.x.com/i/web/status/20')).toEqual({ id: '20' });
    });

    it('ignores non-X and non-post links', () => {
        expect(getXStatusRef('https://example.com/jack/status/20')).toBeNull();
        expect(getXStatusRef('https://notx.com/jack/status/20')).toBeNull();
        expect(getXStatusRef('https://x.com/jack')).toBeNull();
        expect(getXStatusRef('https://x.com/i/article/2130720033190080512')).toBeNull();
        expect(getXStatusRef('not a url')).toBeNull();
    });
});

describe('buildXHtml', () => {
    it('renders article blocks, styles, links, code and images', () => {
        const doc = parseDoc(buildXHtml(SAMPLE_ARTICLE_POST));

        expect(doc.title).toBe('Second Brain: Folder Workflow & Proof');
        expect(doc.querySelector('h2')?.textContent).toBe('The layout');
        expect(doc.querySelectorAll('ul > li')).toHaveLength(2);
        expect(doc.querySelector('li strong')?.textContent).toBe('Instructions.');
        expect(doc.querySelector('li a')?.getAttribute('href')).toBe('https://code.claude.com/docs');
        expect(doc.querySelector('li a')?.textContent).toBe('Claude Code');
        expect(doc.querySelectorAll('ul > li')[1].textContent).toBe('Evidence <in> refs/ & topics/.');
        expect(doc.querySelector('pre code')?.textContent).toBe('ls brain/\necho "<ok>"');
        expect(doc.querySelector('pre code')?.className).toBe('language-bash');
        expect([...doc.querySelectorAll('img')].map((img) => img.getAttribute('src'))).toEqual([
            'https://pbs.twimg.com/media/cover.jpg',
            'https://pbs.twimg.com/media/42.jpg',
        ]);
    });

    it('renders a plain post with a generated title and photos', () => {
        const doc = parseDoc(buildXHtml(SAMPLE_TWEET));

        expect(doc.title).toBe('jack on X: just setting up my twttr');
        expect(doc.querySelector('article p')?.textContent).toBe('just setting up my twttr');
        expect(doc.querySelector('img')?.getAttribute('src')).toBe('https://pbs.twimg.com/media/photo.jpg');
    });

    it('exposes post details as metadata the pipeline already understands', () => {
        const doc = parseDoc(buildXHtml(SAMPLE_ARTICLE_POST));
        const props = createProps([
            ['author', ['author']],
            ['site', ['og:site_name']],
            ['excerpt', ['description']],
            ['date', ['article:published_time']],
            ['twitter', ['twitter:creator']],
        ]);

        expect(parseMetadata(doc, props, 'slurp', 'iKebab-case')).toMatchObject({
            author: 'Some One',
            site: 'X',
            excerpt: 'Most people save everything and trust nothing.',
            date: '2026-12-09T18:08:38.000Z',
            twitter: 'someone',
        });
    });

    it('produces a page Readability can parse', () => {
        const article = parsePage(parseDoc(buildXHtml(SAMPLE_ARTICLE_POST)));

        expect(article.title).toBe('Second Brain: Folder Workflow & Proof');
        expect(article.content).toContain('Paragraph 5');
        expect(article.content).toContain('ls brain/');
    });
});

describe('fetchHtml with X links', () => {
    beforeEach(() => mockedRequestUrl.mockReset());

    it('fetches the post from the FxTwitter API instead of the login-walled page', async () => {
        mockedRequestUrl.mockResolvedValue({ json: { code: 200, tweet: SAMPLE_ARTICLE_POST } } as never);

        const html = await fetchHtml(POST_URL);

        expect(mockedRequestUrl).toHaveBeenCalledTimes(1);
        expect(mockedRequestUrl).toHaveBeenCalledWith('https://api.fxtwitter.com/status/2130726328886317398');
        expect(html).toContain('<title>Second Brain: Folder Workflow &amp; Proof</title>');
    });

    it('throws when the API returns no post', async () => {
        mockedRequestUrl.mockResolvedValue({ json: { code: 404, message: 'NOT_FOUND' } } as never);

        await expect(fetchHtml(POST_URL)).rejects.toThrow('Unable to fetch X post.');
    });
});
