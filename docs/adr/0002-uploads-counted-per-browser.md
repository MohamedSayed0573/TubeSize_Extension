---
status: accepted
---

# Uploads are counted in the page on Chromium and in the background on Firefox

Chromium never shows a request's `Content-Length` to `webRequest`, not even with `extraHeaders`, so there the page script (`src/entrypoints/genericObserver.content/`) measures upload bodies. Firefox shows the header, so there `src/entrypoints/background/usage/uploads.ts` counts them and the page script counts none.

The page script counts an `XMLHttpRequest` while it is sent when the page listens for upload progress, and other bodies once the server answers. It adds its own progress listener only after `send`: one added earlier makes Chromium send a CORS preflight that some servers refuse.

Waiting for the header on Chromium can't work. Chromium adds it in [`HttpNetworkTransaction::BuildRequestHeaders`](https://github.com/chromium/chromium/blob/main/net/http/http_network_transaction.cc), which runs only after extensions have finished with the request, and no later `webRequest` event gives request headers.

## Considered Options

- **Read `requestBody` on Chromium**: rejected because it copies what people send, passwords included, into the extension, and gives a file's path instead of its size.
- **Read the final headers through `chrome.debugger` on Chromium**: rejected because Chrome shows a warning bar in every window while it is attached, and it needs a much more powerful permission.
- **Count in the page on both browsers**: rejected because the header gives Firefox the exact size, including uploads from workers loaded over http(s), which the page script can't see. Replacing streamed bodies to count them also made Firefox send empty uploads.
