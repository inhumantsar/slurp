import { requestUrl } from "obsidian";
import { logger } from "./logger";

// MSN article pages are rendered client-side, so the HTML returned to Slurp contains no article text.
// MSN exposes the same article as JSON, which is converted to a minimal HTML document here so the
// rest of the pipeline (Readability, metadata, frontmatter) can treat it like any other page.

interface IMsnArticleRef {
    readonly locale: string;
    readonly id: string;
}

interface IMsnImageResource {
    readonly cmsId?: string;
    readonly url?: string;
}

export interface IMsnArticle {
    readonly title?: string;
    readonly abstract?: string;
    readonly body?: string;
    readonly publishedDateTime?: string;
    readonly updatedDateTime?: string;
    readonly authors?: ReadonlyArray<{ readonly name?: string }>;
    readonly provider?: { readonly name?: string };
    readonly imageResources?: readonly IMsnImageResource[];
}

const MSN_HOST_PATTERN = /(^|\.)msn\.com$/i;
const MSN_ARTICLE_PATH_PATTERN = /^\/([a-z]{2}-[a-z]{2})\/(?:.+\/)?ar-([A-Za-z0-9]+)\/?$/i;
const MSN_ARTICLE_API = "https://assets.msn.com/content/view/v2/Detail";

export const getMsnArticleRef = (url: string): IMsnArticleRef | null => {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return null;
    }
    if (!MSN_HOST_PATTERN.test(parsed.hostname)) return null;

    const match = MSN_ARTICLE_PATH_PATTERN.exec(parsed.pathname);
    return match ? { locale: match[1].toLowerCase(), id: match[2] } : null;
};

const escapeHtml = (text: string): string => text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const metaTag = (name: string, content?: string): string =>
    content ? `<meta name="${name}" content="${escapeHtml(content)}">` : "";

// MSN bodies reference images by CMS id instead of URL, eg: <img data-document-id="cms/api/amp/image/AA123">
const resolveImages = (body: string, images: readonly IMsnImageResource[] = []): string => {
    const urls = new Map(images
        .filter((image) => image.cmsId && image.url)
        .map((image) => [image.cmsId as string, image.url as string]));

    return body.replace(/<img\b([^>]*?)data-document-id="([^"]+)"([^>]*)>/g, (match, before: string, id: string, after: string) => {
        const url = urls.get(id);
        if (!url || /\ssrc=/.test(match)) return match;
        return `<img${before}data-document-id="${id}"${after} src="${escapeHtml(url)}">`;
    });
};

export const buildMsnHtml = (article: IMsnArticle): string => {
    const title = article.title ?? "";
    const authors = (article.authors ?? []).map((author) => author.name).filter(Boolean).join(", ");
    const head = [
        '<meta charset="utf-8">',
        `<title>${escapeHtml(title)}</title>`,
        metaTag("author", authors),
        metaTag("og:site_name", article.provider?.name),
        metaTag("description", article.abstract),
        metaTag("article:published_time", article.publishedDateTime),
        metaTag("article:modified_time", article.updatedDateTime),
    ].filter(Boolean).join("\n");
    const body = resolveImages(article.body ?? "", article.imageResources);

    return `<!DOCTYPE html>\n<html>\n<head>\n${head}\n</head>\n<body>\n<article>\n${body}\n</article>\n</body>\n</html>`;
};

export const fetchMsnHtml = async (ref: IMsnArticleRef): Promise<string> => {
    const apiUrl = `${MSN_ARTICLE_API}/${ref.locale}/${ref.id}`;
    logger().debug("fetching msn article json", { apiUrl });

    const article = (await requestUrl(apiUrl)).json as IMsnArticle;
    if (!article?.body || !article.title) {
        logger().error("MSN article response missing title or body", { apiUrl });
        throw new Error("Unable to fetch MSN article.");
    }
    return buildMsnHtml(article);
};
