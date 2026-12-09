import van from "vanjs-core";

const { div, style } = van.tags;

type MountShadowHostOptions = {
    id: string;
    css: string;
    content: Node;
    hostStyle?: string;
    attach?: (host: HTMLDivElement) => void;
};

export function mountShadowHost({
    id,
    css,
    content,
    hostStyle,
    attach,
}: MountShadowHostOptions): HTMLDivElement {
    let host = document.querySelector<HTMLDivElement>(`#${id}`);
    if (!host) {
        host = div(hostStyle ? { id, style: hostStyle } : { id });
        if (!attach) document.body.append(host);
    }

    attach?.(host);

    const shadowRoot = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    const styleEl = shadowRoot.querySelector("style") ?? style(css);
    if (styleEl.textContent !== css) styleEl.textContent = css;

    shadowRoot.replaceChildren(styleEl, content);
    return host;
}

export function unmountShadowHost(id: string): void {
    document.querySelector(`#${id}`)?.remove();
}
