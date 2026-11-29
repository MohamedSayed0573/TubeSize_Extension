import { describe, expect, test } from "bun:test";

import {
    isPointerInsideCardHoverZone,
    isYoutubePreviewOverlay,
    resolveYoutubeCardTarget,
} from "@/entrypoints/content/hoverPreview/youtubeCardTarget";

function mockRect(el: Element, rect: { left: number; top: number; width: number; height: number }) {
    const domRect: DOMRect = {
        x: rect.left,
        y: rect.top,
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
        toJSON: () => ({}),
    };
    el.getBoundingClientRect = () => domRect;
}

describe("resolveYoutubeCardTarget", () => {
    test("resolves legacy YouTube cards from both thumbnail and title hovers and anchors to thumbEl", () => {
        const card = document.createElement("ytd-rich-item-renderer");
        card.innerHTML = `
            <ytd-thumbnail>
                <a id="thumbnail" href="/watch?v=dQw4w9WgXcQ&t=42s">
                    <img src="https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" />
                </a>
            </ytd-thumbnail>
            <div class="meta">
                <a id="video-title-link" href="/watch?v=dQw4w9WgXcQ">Rick Astley</a>
                <a class="channel-link" href="/@RickAstleyYT">Rick Astley</a>
            </div>
        `;
        document.body.append(card);

        const thumb = card.querySelector("ytd-thumbnail")!;
        const img = card.querySelector("img")!;
        const title = card.querySelector("a#video-title-link")!;
        const titleText = title.firstChild!;

        const fromThumb = resolveYoutubeCardTarget(img);
        expect(fromThumb).toEqual({
            mediaId: "dQw4w9WgXcQ",
            url: "https://youtube.com/watch?v=dQw4w9WgXcQ",
            cardEl: card,
            thumbEl: thumb,
            titleEl: title,
        });

        const fromTitle = resolveYoutubeCardTarget(titleText);
        expect(fromTitle).toEqual({
            mediaId: "dQw4w9WgXcQ",
            url: "https://youtube.com/watch?v=dQw4w9WgXcQ",
            cardEl: card,
            thumbEl: thumb,
            titleEl: title,
        });
    });

    test("resolves yt-lockup-view-model cards and /live/ URLs", () => {
        const card = document.createElement("yt-lockup-view-model");
        card.innerHTML = `
            <a class="yt-lockup-view-model__content-image" href="/live/jfKfPfyJRdk">
                <yt-thumbnail-view-model>
                    <img src="https://i.ytimg.com/vi/jfKfPfyJRdk/hqdefault.jpg" />
                </yt-thumbnail-view-model>
            </a>
            <a class="yt-lockup-metadata-view-model__title" href="/live/jfKfPfyJRdk">
                <span>lofi hip hop radio</span>
            </a>
        `;
        document.body.append(card);

        const thumb = card.querySelector("yt-thumbnail-view-model")!;
        const title = card.querySelector("a.yt-lockup-metadata-view-model__title")!;
        const titleSpan = title.querySelector("span")!;

        expect(resolveYoutubeCardTarget(titleSpan)).toEqual({
            mediaId: "jfKfPfyJRdk",
            url: "https://youtube.com/watch?v=jfKfPfyJRdk",
            cardEl: card,
            thumbEl: thumb,
            titleEl: title,
        });
    });

    test("falls back to image-containing anchor for thumbEl and hovered anchor for titleEl", () => {
        const card = document.createElement("ytd-compact-video-renderer");
        card.innerHTML = `
            <a class="avatar" href="/@Creator"><img src="avatar.jpg" /></a>
            <a class="custom-thumb" href="/watch?v=M7lc1UVf-VE"><img src="thumb.jpg" /></a>
            <a class="custom-title" href="/watch?v=M7lc1UVf-VE">Demo Video</a>
        `;
        document.body.append(card);

        const customThumb = card.querySelector("a.custom-thumb")!;
        const customTitle = card.querySelector("a.custom-title")!;

        expect(resolveYoutubeCardTarget(customTitle)).toEqual({
            mediaId: "M7lc1UVf-VE",
            url: "https://youtube.com/watch?v=M7lc1UVf-VE",
            cardEl: card,
            thumbEl: customThumb,
            titleEl: customTitle,
        });

        expect(resolveYoutubeCardTarget(customThumb)).toEqual({
            mediaId: "M7lc1UVf-VE",
            url: "https://youtube.com/watch?v=M7lc1UVf-VE",
            cardEl: card,
            thumbEl: customThumb,
            titleEl: null,
        });
    });

    test("rejects Shorts URLs and cards inside Shorts containers", () => {
        const shortsUrlCard = document.createElement("ytd-video-renderer");
        shortsUrlCard.innerHTML = `
            <ytd-thumbnail><a id="thumbnail" href="/shorts/dQw4w9WgXcQ"><img /></a></ytd-thumbnail>
        `;
        document.body.append(shortsUrlCard);
        expect(resolveYoutubeCardTarget(shortsUrlCard.querySelector("img"))).toBeNull();

        const shortsContainers = [
            "<ytd-reel-item-renderer>",
            "<ytd-reel-shelf-renderer>",
            "<ytm-shorts-lockup-view-model>",
            "<ytm-shorts-lockup-view-model-v2>",
            '<ytd-rich-shelf-renderer is-shorts="">',
        ];

        for (const openTag of shortsContainers) {
            const wrapper = document.createElement("div");
            wrapper.innerHTML = `${openTag}
                <ytd-rich-item-renderer>
                    <ytd-thumbnail><a id="thumbnail" href="/watch?v=dQw4w9WgXcQ"><img /></a></ytd-thumbnail>
                </ytd-rich-item-renderer>
            </div>`;
            document.body.append(wrapper);
            expect(resolveYoutubeCardTarget(wrapper.querySelector("img"))).toBeNull();
        }
    });

    test("rejects playlist and mix URLs containing list=", () => {
        const card = document.createElement("ytd-grid-video-renderer");
        card.innerHTML = `
            <ytd-thumbnail>
                <a id="thumbnail" href="/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ"><img /></a>
            </ytd-thumbnail>
            <a id="video-title" href="/watch?v=dQw4w9WgXcQ&list=PL12345">Mix</a>
        `;
        document.body.append(card);

        expect(resolveYoutubeCardTarget(card.querySelector("img"))).toBeNull();
        expect(resolveYoutubeCardTarget(card.querySelector("a#video-title"))).toBeNull();
    });

    test("rejects comment/description links outside card containers and channel links inside cards", () => {
        const comment = document.createElement("ytd-comment-renderer");
        comment.innerHTML = `<a href="/watch?v=dQw4w9WgXcQ">Check out this video</a>`;
        document.body.append(comment);
        expect(resolveYoutubeCardTarget(comment.querySelector("a"))).toBeNull();

        const card = document.createElement("ytd-video-renderer");
        card.innerHTML = `
            <ytd-thumbnail><a id="thumbnail" href="/watch?v=dQw4w9WgXcQ"><img /></a></ytd-thumbnail>
            <a class="channel" href="/@Creator">Creator Name</a>
        `;
        document.body.append(card);
        expect(resolveYoutubeCardTarget(card.querySelector("a.channel"))).toBeNull();
    });

    test("rejects description and chapter links inside cards, whether pointing to another video or the same video", () => {
        const card = document.createElement("ytd-video-renderer");
        card.innerHTML = `
            <ytd-thumbnail><a id="thumbnail" href="/watch?v=I82j7AzMU80"><img /></a></ytd-thumbnail>
            <a id="video-title" href="/watch?v=I82j7AzMU80">Main VOD Video</a>
            <div id="description-text">
                <a class="desc-other" href="/live/feSFplc7tMY">Other stream</a>
                <a class="desc-same" href="/watch?v=I82j7AzMU80&t=60s">Timestamp link</a>
            </div>
            <ytd-macro-markers-list-item-renderer>
                <a class="chapter-link" href="/watch?v=I82j7AzMU80&t=120s">Chapter 1</a>
            </ytd-macro-markers-list-item-renderer>
        `;
        document.body.append(card);

        expect(resolveYoutubeCardTarget(card.querySelector("a.desc-other"))).toBeNull();
        expect(resolveYoutubeCardTarget(card.querySelector("a.desc-same"))).toBeNull();
        expect(resolveYoutubeCardTarget(card.querySelector("a.chapter-link"))).toBeNull();
        expect(resolveYoutubeCardTarget(card.querySelector("a#video-title"))?.mediaId).toBe(
            "I82j7AzMU80",
        );
    });

    test("rejects cards without a thumbnail element and non-element targets", () => {
        const card = document.createElement("ytd-video-renderer");
        card.innerHTML = `<a id="video-title" href="/watch?v=dQw4w9WgXcQ">No Thumb</a>`;
        document.body.append(card);

        expect(resolveYoutubeCardTarget(card.querySelector("a#video-title"))).toBeNull();
        expect(resolveYoutubeCardTarget(null)).toBeNull();
        expect(resolveYoutubeCardTarget(window)).toBeNull();
    });
});

describe("isPointerInsideCardHoverZone", () => {
    test("checks thumbEl and titleEl bounds and ignores zero-sized rects", () => {
        const card = document.createElement("ytd-rich-item-renderer");
        card.innerHTML = `
            <ytd-thumbnail><a id="thumbnail" href="/watch?v=dQw4w9WgXcQ"><img /></a></ytd-thumbnail>
            <a id="video-title-link" href="/watch?v=dQw4w9WgXcQ">Title</a>
        `;
        document.body.append(card);

        const target = resolveYoutubeCardTarget(card.querySelector("img"))!;
        expect(isPointerInsideCardHoverZone(target, 0, 0)).toBe(false);

        mockRect(target.thumbEl, { left: 100, top: 100, width: 320, height: 180 });
        mockRect(target.titleEl!, { left: 100, top: 290, width: 300, height: 36 });

        expect(isPointerInsideCardHoverZone(target, 100, 100)).toBe(true);
        expect(isPointerInsideCardHoverZone(target, 200, 150)).toBe(true);
        expect(isPointerInsideCardHoverZone(target, 420, 150)).toBe(false);
        expect(isPointerInsideCardHoverZone(target, 200, 280)).toBe(false);
        expect(isPointerInsideCardHoverZone(target, 150, 300)).toBe(true);
        expect(isPointerInsideCardHoverZone(target, 400, 300)).toBe(false);
        expect(isPointerInsideCardHoverZone(target, 150, 326)).toBe(false);
        expect(isPointerInsideCardHoverZone(target, 200, 285)).toBe(false);
        expect(isPointerInsideCardHoverZone(target, 200, 350)).toBe(false);
    });
});

describe("isYoutubePreviewOverlay", () => {
    test("detects elements and text nodes inside ytd-video-preview", () => {
        const preview = document.createElement("ytd-video-preview");
        preview.innerHTML = `<div class="player"><span>Preview</span></div>`;
        const outside = document.createElement("div");
        document.body.append(preview, outside);

        expect(isYoutubePreviewOverlay(preview)).toBe(true);
        expect(isYoutubePreviewOverlay(preview.querySelector("span"))).toBe(true);
        expect(isYoutubePreviewOverlay(preview.querySelector("span")!.firstChild)).toBe(true);
        expect(isYoutubePreviewOverlay(outside)).toBe(false);
        expect(isYoutubePreviewOverlay(null)).toBe(false);
    });
});
