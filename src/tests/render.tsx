import { AppProviders } from "@layouts/appProviders";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
    // eslint-disable-next-line testing-library/no-manual-cleanup -- bun:test has no global afterEach for RTL auto-cleanup
    cleanup,
    render as rtlRender,
    renderHook as rtlRenderHook,
    waitFor as rtlWaitFor,
    type RenderHookOptions,
    type RenderOptions,
    type waitForOptions,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType, ReactElement, ReactNode } from "react";
import { MemoryRouter } from "react-router";

import { createAppQueryClient } from "@/ui/queryClient";

import { registerGlobalAfterEach } from "./setup";
import { DEFAULT_WAIT_FOR_INTERVAL_MS } from "./waitFor";

export { act, fireEvent, screen } from "@testing-library/react";

// eslint-disable-next-line no-restricted-syntax -- wraps @testing-library/react waitFor with a shorter default polling interval
export function waitFor<T>(callback: () => Promise<T> | T, options?: waitForOptions): Promise<T> {
    return rtlWaitFor(callback, { interval: DEFAULT_WAIT_FOR_INTERVAL_MS, ...options });
}

const activeQueryClients: QueryClient[] = [];

registerGlobalAfterEach(async () => {
    cleanup();
    for (const client of activeQueryClients.splice(0)) {
        client.clear();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
});

function createTestQueryClient(options: { retry?: boolean; gcTime?: number } = {}): QueryClient {
    const { retry, gcTime = 0 } = options;
    const client = createAppQueryClient({
        queries: { gcTime, ...(retry !== undefined && { retry }) },
        mutations: { gcTime, ...(retry !== undefined && { retry }) },
    });
    activeQueryClients.push(client);
    return client;
}

type ProviderMode = "app" | "query" | "none";

interface RenderAppOptions extends Omit<RenderOptions, "wrapper"> {
    providers?: ProviderMode;
    queryClient?: QueryClient;
    retry?: boolean;
    gcTime?: number;
    wrapper?: ComponentType<{ children: ReactNode }>;
}

function buildWrapper(
    providers: ProviderMode,
    queryClient: QueryClient,
    InnerWrapper?: ComponentType<{ children: ReactNode }>,
) {
    return function TestProviders({ children }: { children: ReactNode }) {
        let tree = InnerWrapper ? <InnerWrapper>{children}</InnerWrapper> : children;

        if (providers === "app") {
            tree = (
                <AppProviders>
                    <QueryClientProvider client={queryClient}>
                        <MemoryRouter>{tree}</MemoryRouter>
                    </QueryClientProvider>
                </AppProviders>
            );
        } else if (providers === "query") {
            tree = <QueryClientProvider client={queryClient}>{tree}</QueryClientProvider>;
        }

        return tree;
    };
}

export function renderApp(ui: ReactElement, options: RenderAppOptions = {}) {
    const {
        providers = "app",
        retry,
        gcTime,
        queryClient = createTestQueryClient({
            ...(retry !== undefined && { retry }),
            ...(gcTime !== undefined && { gcTime }),
        }),
        wrapper,
        ...renderOptions
    } = options;

    const user = userEvent.setup();
    const view = rtlRender(ui, {
        wrapper: buildWrapper(providers, queryClient, wrapper),
        ...renderOptions,
    });

    return { ...view, queryClient, user };
}

interface RenderAppHookOptions<Props> extends Omit<RenderHookOptions<Props>, "wrapper"> {
    providers?: ProviderMode;
    queryClient?: QueryClient;
    retry?: boolean;
    gcTime?: number;
    wrapper?: ComponentType<{ children: ReactNode }>;
}

export function renderAppHook<Result, Props = undefined>(
    hook: (props: Props) => Result,
    options: RenderAppHookOptions<Props> = {},
) {
    const {
        providers = "none",
        retry,
        gcTime,
        queryClient = createTestQueryClient({
            ...(retry !== undefined && { retry }),
            ...(gcTime !== undefined && { gcTime }),
        }),
        wrapper,
        ...hookOptions
    } = options;

    const utils = rtlRenderHook(hook, {
        wrapper: buildWrapper(providers, queryClient, wrapper),
        ...hookOptions,
    });

    return { ...utils, queryClient };
}
