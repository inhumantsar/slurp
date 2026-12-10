jest.mock('obsidian', () => ({ requestUrl: jest.fn() }));
jest.mock('../src/lib/logger', () => ({
    logger: () => ({ debug: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

import { requestUrl } from 'obsidian';
import { BROWSER_USER_AGENT, fetchHtml } from '../src/parse';

const mockedRequestUrl = requestUrl as jest.MockedFunction<typeof requestUrl>;
const URL = 'https://www.example.com/article';
const HTML = '<html><head><title>Article</title></head><body><p>Hello</p></body></html>';

const htmlResponse = () => ({
    headers: { 'content-type': 'text/html; charset=utf-8' },
    arrayBuffer: new TextEncoder().encode(HTML).buffer,
}) as never;

describe('fetchHtml', () => {
    beforeEach(() => mockedRequestUrl.mockReset());

    it('makes a single plain request when it succeeds', async () => {
        mockedRequestUrl.mockResolvedValue(htmlResponse());

        await expect(fetchHtml(URL)).resolves.toContain('<p>Hello</p>');
        expect(mockedRequestUrl).toHaveBeenCalledTimes(1);
        expect(mockedRequestUrl).toHaveBeenCalledWith(URL);
    });

    it('retries once with a browser user agent when the server drops the request', async () => {
        mockedRequestUrl
            .mockRejectedValueOnce(new Error('Request Failed. IOException unexpected end of stream'))
            .mockResolvedValueOnce(htmlResponse());

        await expect(fetchHtml(URL)).resolves.toContain('<p>Hello</p>');
        expect(mockedRequestUrl).toHaveBeenCalledTimes(2);
        expect(mockedRequestUrl).toHaveBeenLastCalledWith({ url: URL, headers: { 'User-Agent': BROWSER_USER_AGENT } });
    });

    it('surfaces the original error when the retry also fails', async () => {
        mockedRequestUrl
            .mockRejectedValueOnce(new Error('Request failed, status 404'))
            .mockRejectedValueOnce(new Error('Request failed, status 403'));

        await expect(fetchHtml(URL)).rejects.toThrow('Request failed, status 404');
        expect(mockedRequestUrl).toHaveBeenCalledTimes(2);
    });
});
