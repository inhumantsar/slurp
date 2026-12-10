import { requestUrl } from "obsidian";
import { logger } from "./logger";

// X (Twitter) pages are rendered client-side behind a login wall, so the HTML returned to Slurp contains
// only the "Log in or sign up" shell. The public FxTwitter API returns the same post, including the full
// body of X Articles, as JSON. It is converted to a minimal HTML document here so the rest of the pipeline
// (Readability, metadata, frontmatter) can treat it like any other page.

interface IXStatusRef {
    readonly id: string;
}

interface IXInlineStyleRange {
    readonly offset: number;
    readonly length: number;
    readonly style: string;
}

interface IXEntityRange {
    readonly offset: number;
    readonly length: number;
    readonly key: number | string;
}

export interface IXArticleBlock {
    readonly type: string;
    readonly text: string;
    readonly inlineStyleRanges?: readonly IXInlineStyleRange[];
    readonly entityRanges?: readonly IXEntityRange[];
}

export interface IXArticleEntity {
    readonly type: string;
    readonly data?: {
        readonly url?: string;
        readonly markdown?: string;
        readonly mediaItems?: ReadonlyArray<{ readonly mediaId?: string }>;
    };
}

interface IXMedia {
    readonly media_id?: string;
    readonly media_info?: { readonly original_img_url?: string };
}

export interface IXArticle {
    readonly title?: string;
    readonly preview_text?: string;
    readonly created_at?: string;
    readonly modified_at?: string;
    readonly cover_media?: IXMedia;
    readonly media_entities?: readonly IXMedia[];
    readonly content?: {
        readonly blocks?: readonly IXArticleBlock[];
        readonly entityMap?: ReadonlyArray<{ readonly key: string; readonly value: IXArticleEntity }>
            | Readonly<Record<string, IXArticleEntity>>;
    };
}

export interface IXTweet {
    readonly url?: string;
    readonly text?: string;
    readonly created_timestamp?: number;
    readonly author?: { readonly name?: string; readonly screen_name?: string };
    readonly media?: { readonly photos?: ReadonlyArray<{ readonly url?: string }> };
    readonly article?: IXArticle | null;
}

const X_HOST_PATTERN = /^(?:www\.|mobile\.)?(?:x|twitter)\.com$/i;
const X_STATUS_PATH_PATTERN = /^\/(?:[A-Za-z0-9_]+|i(?:\/web)?)\/status(?:es)?\/(\d+)(?:\/.*)?$/;
const X_STATUS_API = "https://api.fxtwitter.com/status";
const TWEET_TITLE_LENGTH = 80;

export const getXStatusRef = (url: string): IXStatusRef | null => {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return null;
    }
    if (!X_HOST_PATTERN.test(parsed.hostname)) return null;

    const match = X_STATUS_PATH_PATTERN.exec(parsed.pathname);
    return match ? { id: match[1] } : null;
};

const escapeHtml = (text: string): string => text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const metaTag = (name: string, content?: string): string =>
    content ? `<meta name="${name}" content="${escapeHtml(content)}">` : "";

const imageHtml = (url?: string): string => url ? `<figure><img src="${escapeHtml(url)}"></figure>` : "";

const STYLE_TAGS: Readonly<Record<string, string>> = { Bold: "strong", Italic: "em", Strikethrough: "s", Code: "code" };

type TEntityLookup = (key: number | string) => IXArticleEntity | undefined;

const toEntityLookup = (entityMap: NonNullable<IXArticle["content"]>["entityMap"]): TEntityLookup => {
    const entries = Array.isArray(entityMap)
        ? entityMap.map((entry) => [String(entry.key), entry.value] as const)
        : Object.entries(entityMap ?? {});
    const entities = new Map<string, IXArticleEntity>(entries);
    return (key) => entities.get(String(key));
};

// Applies a block's inline styles and links by splitting its text at every range boundary.
export const renderInlineText = (block: IXArticleBlock, entity: TEntityLookup): string => {
    const styles = block.inlineStyleRanges ?? [];
    const links = (block.entityRanges ?? []).filter((range) => entity(range.key)?.type === "LINK");
    const boundaries = new Set([0, block.text.length]);
    for (const range of [...styles, ...links]) {
        boundaries.add(range.offset);
        boundaries.add(range.offset + range.length);
    }
    const cuts = [...boundaries].filter((n) => n >= 0 && n <= block.text.length).sort((a, b) => a - b);

    let html = "";
    for (let i = 0; i < cuts.length - 1; i++) {
        html += renderSegment(block.text.slice(cuts[i], cuts[i + 1]), cuts[i], styles, links, entity);
    }
    return html.replace(/\n/g, "<br>");
};

const covers = (range: { offset: number; length: number }, position: number): boolean =>
    position >= range.offset && position < range.offset + range.length;

const renderSegment = (
    text: string,
    start: number,
    styles: readonly IXInlineStyleRange[],
    links: readonly IXEntityRange[],
    entity: TEntityLookup,
): string => {
    let html = escapeHtml(text);
    for (const style of styles.filter((range) => covers(range, start))) {
        const tag = STYLE_TAGS[style.style];
        if (tag) html = `<${tag}>${html}</${tag}>`;
    }
    const link = links.find((range) => covers(range, start));
    const url = link ? entity(link.key)?.data?.url : undefined;
    return url ? `<a href="${escapeHtml(url)}">${html}</a>` : html;
};

// Code samples are embedded as MARKDOWN entities holding a fenced code block.
const renderMarkdownEntity = (markdown: string): string => {
    const fence = /^```([\w+-]*)\n([\s\S]*?)\n?```\s*$/.exec(markdown.trim());
    const code = fence ? fence[2] : markdown;
    const lang = fence?.[1] ? ` class="language-${escapeHtml(fence[1])}"` : "";
    return `<pre><code${lang}>${escapeHtml(code)}</code></pre>`;
};

const renderAtomicBlock = (block: IXArticleBlock, entity: TEntityLookup, media: Map<string, string>): string => {
    const html: string[] = [];
    for (const range of block.entityRanges ?? []) {
        const value = entity(range.key);
        if (value?.type === "MARKDOWN" && value.data?.markdown) html.push(renderMarkdownEntity(value.data.markdown));
        if (value?.type !== "MEDIA") continue;
        for (const item of value.data?.mediaItems ?? []) html.push(imageHtml(media.get(item.mediaId ?? "")));
    }
    return html.join("\n");
};

const BLOCK_TAGS: Readonly<Record<string, string>> = {
    "header-one": "h1",
    "header-two": "h2",
    "header-three": "h3",
    "blockquote": "blockquote",
    "code-block": "pre",
};

const LIST_TAGS: Readonly<Record<string, string>> = { "unordered-list-item": "ul", "ordered-list-item": "ol" };

const renderBlock = (block: IXArticleBlock, entity: TEntityLookup, media: Map<string, string>): string => {
    if (block.type === "atomic") return renderAtomicBlock(block, entity, media);
    if (!block.text.trim()) return "";

    const inner = renderInlineText(block, entity);
    if (LIST_TAGS[block.type]) return `<li>${inner}</li>`;
    const tag = BLOCK_TAGS[block.type] ?? "p";
    return `<${tag}>${inner}</${tag}>`;
};

export const renderArticleBody = (article: IXArticle): string => {
    const entity = toEntityLookup(article.content?.entityMap);
    const media = new Map((article.media_entities ?? [])
        .filter((item) => item.media_id && item.media_info?.original_img_url)
        .map((item) => [item.media_id as string, item.media_info?.original_img_url as string]));

    const html: string[] = [imageHtml(article.cover_media?.media_info?.original_img_url)];
    let openList: string | undefined;
    for (const block of article.content?.blocks ?? []) {
        const listTag = LIST_TAGS[block.type];
        if (openList && openList !== listTag) html.push(`</${openList}>`);
        if (listTag && openList !== listTag) html.push(`<${listTag}>`);
        openList = listTag;
        html.push(renderBlock(block, entity, media));
    }
    if (openList) html.push(`</${openList}>`);
    return html.filter(Boolean).join("\n");
};

const renderTweetBody = (tweet: IXTweet): string => {
    const paragraphs = (tweet.text ?? "")
        .split(/\n{2,}/)
        .filter((text) => text.trim())
        .map((text) => `<p>${escapeHtml(text).replace(/\n/g, "<br>")}</p>`);
    const photos = (tweet.media?.photos ?? []).map((photo) => imageHtml(photo.url));
    return [...paragraphs, ...photos].filter(Boolean).join("\n");
};

const tweetTitle = (tweet: IXTweet): string => {
    const text = (tweet.text ?? "").replace(/\s+/g, " ").trim();
    const excerpt = text.length > TWEET_TITLE_LENGTH ? `${text.slice(0, TWEET_TITLE_LENGTH).trim()}…` : text;
    return `${tweet.author?.name ?? tweet.author?.screen_name ?? "Post"} on X: ${excerpt}`;
};

const toIsoTime = (timestamp?: number): string | undefined =>
    timestamp ? new Date(timestamp * 1000).toISOString() : undefined;

export const buildXHtml = (tweet: IXTweet): string => {
    const article = tweet.article ?? undefined;
    const title = article?.title ?? tweetTitle(tweet);
    const head = [
        '<meta charset="utf-8">',
        `<title>${escapeHtml(title)}</title>`,
        // Without og:title, Readability may drop everything before a colon in the title.
        metaTag("og:title", title),
        metaTag("author", tweet.author?.name),
        metaTag("og:site_name", "X"),
        metaTag("og:url", tweet.url),
        metaTag("twitter:creator", tweet.author?.screen_name),
        metaTag("description", article?.preview_text ?? tweet.text),
        metaTag("article:published_time", article?.created_at ?? toIsoTime(tweet.created_timestamp)),
        metaTag("article:modified_time", article?.modified_at),
    ].filter(Boolean).join("\n");
    const body = article ? renderArticleBody(article) : renderTweetBody(tweet);

    return `<!DOCTYPE html>\n<html>\n<head>\n${head}\n</head>\n<body>\n<article>\n${body}\n</article>\n</body>\n</html>`;
};

export const fetchXHtml = async (ref: IXStatusRef): Promise<string> => {
    const apiUrl = `${X_STATUS_API}/${ref.id}`;
    logger().debug("fetching x post json", { apiUrl });

    const tweet = ((await requestUrl(apiUrl)).json as { tweet?: IXTweet })?.tweet;
    if (!tweet || (!tweet.article?.content?.blocks?.length && !tweet.text)) {
        logger().error("X post response missing content", { apiUrl });
        throw new Error("Unable to fetch X post.");
    }
    return buildXHtml(tweet);
};
