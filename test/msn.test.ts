jest.mock('obsidian', () => ({ requestUrl: jest.fn() }));
jest.mock('../src/lib/logger', () => ({
    logger: () => ({ debug: jest.fn(), error: jest.fn() }),
}));

import { JSDOM } from 'jsdom';
import { requestUrl } from 'obsidian';
import { buildMsnHtml, getMsnArticleRef, type IMsnArticle } from '../src/lib/msn';
import { fetchHtml, parseMetadata, parsePage } from '../src/parse';
import type { IFrontMatterProp, TFrontMatterProps } from '../src/types';

const mockedRequestUrl = requestUrl as jest.MockedFunction<typeof requestUrl>;

const ARTICLE_URL = 'https://www.msn.com/en-us/entertainment/comics/ten-great-books/ar-AA2iZimH?ocid=sapphireappshare';

const paragraph = (n: number) =>
    `<p>Paragraph ${n} talks at length about a fantasy novel, its characters, its humor, and why readers keep coming back to it.</p>`;

const SAMPLE_ARTICLE: IMsnArticle = {
    title: 'Ten Great Fantasy Books',
    abstract: 'A short summary of the list.',
    publishedDateTime: '2026-12-06T13:00:12Z',
    updatedDateTime: '2026-12-07T09:30:00Z',
    authors: [{ name: 'Jane Writer' }, { name: 'John Editor' }],
    provider: { name: 'Example Site' },
    imageResources: [{ cmsId: 'cms/api/amp/image/AA1', url: 'https://img.example.com/AA1.img' }],
    body: [
        paragraph(1),
        '<img data-reference="image" data-document-id="cms/api/amp/image/AA1">',
        '<img data-reference="image" data-document-id="cms/api/amp/image/MISSING">',
        ...[2, 3, 4, 5, 6].map(paragraph),
    ].join('\n'),
};

const parseDoc = (html: string) => new JSDOM(html).window.document;

const createProps = (entries: Array<[string, string[]]>): TFrontMatterProps =>
    new Map(entries.map(([id, metaFields]) => [id, { id, metaFields } as IFrontMatterProp])) as TFrontMatterProps;

describe('getMsnArticleRef', () => {
    it('extracts the locale and article id from MSN article links', () => {
        expect(getMsnArticleRef(ARTICLE_URL)).toEqual({ locale: 'en-us', id: 'AA2iZimH' });
        expect(getMsnArticleRef('https://msn.com/EN-GB/news/world/some-story/ar-BB1abc/')).toEqual({ locale: 'en-gb', id: 'BB1abc' });
    });

    it('ignores non-MSN and non-article links', () => {
        expect(getMsnArticleRef('https://www.cbr.com/ar-AA2iZimH')).toBeNull();
        expect(getMsnArticleRef('https://notmsn.com/en-us/news/story/ar-AA2iZimH')).toBeNull();
        expect(getMsnArticleRef('https://www.msn.com/en-us/news')).toBeNull();
        expect(getMsnArticleRef('https://www.msn.com/en-us/video/clip/vi-AA2iZimH')).toBeNull();
        expect(getMsnArticleRef('not a url')).toBeNull();
    });
});

describe('buildMsnHtml', () => {
    it('produces a document that Readability and the metadata parser can read', () => {
        const doc = parseDoc(buildMsnHtml(SAMPLE_ARTICLE));
        const article = parsePage(doc);
        expect(article.title).toBe('Ten Great Fantasy Books');
        expect(article.content).toContain('Paragraph 6');

        const metadata = parseMetadata(doc, createProps([
            ['byline', ['author']],
            ['siteName', ['og:site_name']],
            ['excerpt', ['description']],
            ['publishedTime', ['article:published_time']],
            ['modifiedTime', ['article:modified_time']],
        ]), 'slurp', 'iKebab-case');
        expect(metadata).toMatchObject({
            byline: 'Jane Writer, John Editor',
            siteName: 'Example Site',
            excerpt: 'A short summary of the list.',
            publishedTime: '2026-12-06T13:00:12Z',
            modifiedTime: '2026-12-07T09:30:00Z',
        });
    });

    it('resolves image CMS ids to URLs and leaves unknown ids alone', () => {
        const doc = parseDoc(buildMsnHtml(SAMPLE_ARTICLE));
        const images = Array.from(doc.querySelectorAll('img'));
        expect(images[0].getAttribute('src')).toBe('https://img.example.com/AA1.img');
        expect(images[1].hasAttribute('src')).toBe(false);
    });

    it('escapes text placed in the document head', () => {
        const doc = parseDoc(buildMsnHtml({ ...SAMPLE_ARTICLE, title: 'A <b>"bold"</b> & daring title' }));
        expect(doc.title).toBe('A <b>"bold"</b> & daring title');
        expect(doc.querySelector('head b')).toBeNull();
    });
});

describe('fetchHtml with MSN links', () => {
    beforeEach(() => mockedRequestUrl.mockReset());

    it('fetches the article JSON instead of the client-rendered page', async () => {
        mockedRequestUrl.mockResolvedValue({ json: SAMPLE_ARTICLE } as never);

        const html = await fetchHtml(ARTICLE_URL);

        expect(mockedRequestUrl).toHaveBeenCalledTimes(1);
        expect(mockedRequestUrl).toHaveBeenCalledWith('https://assets.msn.com/content/view/v2/Detail/en-us/AA2iZimH');
        expect(html).toContain('<title>Ten Great Fantasy Books</title>');
    });

    it('throws a clear error when the article JSON has no body', async () => {
        mockedRequestUrl.mockResolvedValue({ json: { title: 'Empty' } } as never);

        await expect(fetchHtml(ARTICLE_URL)).rejects.toThrow('Unable to fetch MSN article.');
    });

    it('fetches other sites directly as before', async () => {
        const html = '<html><head><title>Other</title></head><body><a href="/page">x</a></body></html>';
        mockedRequestUrl.mockResolvedValue({
            headers: { 'content-type': 'text/html; charset=utf-8' },
            arrayBuffer: new TextEncoder().encode(html).buffer,
        } as never);

        const result = await fetchHtml('https://example.com/story');

        expect(mockedRequestUrl).toHaveBeenCalledWith('https://example.com/story');
        expect(result).toContain('href="https://example.com/page"');
    });
});
