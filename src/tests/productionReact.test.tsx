import { expect, test } from "bun:test";

import { lazy, type ReactElement, Suspense, useEffect, useLayoutEffect, useState } from "react";

import { act, renderApp, screen } from "./render";

const render = (ui: ReactElement) => renderApp(ui, { providers: "none" });

const increment = () => window.dispatchEvent(new Event("increment"));

function Counter({ failAt }: { failAt?: number }) {
    const [count, setCount] = useState(0);
    useEffect(() => {
        const addOne = () => setCount((value) => value + 1);
        window.addEventListener("increment", addOne);
        return () => window.removeEventListener("increment", addOne);
    }, []);
    if (count === failAt) throw new Error("update failed");
    return <p>count {count}</p>;
}

function FailingRender(): null {
    throw new Error("render failed");
}

function FailingEffect() {
    useEffect(() => {
        throw new Error("effect failed");
    }, []);
    return null;
}

function FailingLayoutEffect() {
    useLayoutEffect(() => {
        throw new Error("layout effect failed");
    }, []);
    return null;
}

function FailingCleanup() {
    useEffect(
        () => () => {
            throw new Error("cleanup failed");
        },
        [],
    );
    return null;
}

function CountToFive() {
    const [count, setCount] = useState(0);
    useEffect(() => {
        if (count < 5) countOneMore(setCount);
    }, [count]);
    return <p>count {count}</p>;
}

const countOneMore = (setCount: (update: (count: number) => number) => void) =>
    setCount((count) => count + 1);

test("act throws an error thrown while rendering", () => {
    expect(() => render(<FailingRender />)).toThrow("render failed");
});

test("act throws an error thrown in an effect", () => {
    expect(() => render(<FailingEffect />)).toThrow("effect failed");
});

test("act throws an error thrown in a layout effect", () => {
    expect(() => render(<FailingLayoutEffect />)).toThrow("layout effect failed");
});

test("act throws an error thrown in an effect cleanup", () => {
    const { unmount } = render(<FailingCleanup />);

    expect(() => unmount()).toThrow("cleanup failed");
});

test("act throws an error thrown by a state update", () => {
    render(<Counter failAt={1} />);

    expect(() => act(() => increment())).toThrow("update failed");
});

test("async act rejects with an error thrown by a state update", async () => {
    render(<Counter failAt={1} />);

    await expect(
        (async () => {
            await act(async () => {
                increment();
                await Bun.sleep(1);
            });
        })(),
    ).rejects.toThrow("update failed");
});

test("act throws an error thrown by its callback, and later calls still work", async () => {
    render(<Counter />);

    expect(() =>
        act(() => {
            throw new Error("callback failed");
        }),
    ).toThrow("callback failed");
    await expect(
        (async () => {
            await act(async () => {
                throw new Error("async callback failed");
            });
        })(),
    ).rejects.toThrow("async callback failed");

    act(() => {
        increment();
    });
    expect(screen.getByText("count 1")).toBeInTheDocument();
});

test("effects and the updates they cause are finished when act returns", () => {
    render(<CountToFive />);

    expect(screen.getByText("count 5")).toBeInTheDocument();
});

test("async act finishes updates made after an await", async () => {
    render(<Counter />);

    await act(async () => {
        await Bun.sleep(1);
        increment();
    });

    expect(screen.getByText("count 1")).toBeInTheDocument();
});

test("act also finishes an update that was already waiting", () => {
    render(<Counter />);

    increment();
    act(() => {
        increment();
    });

    expect(screen.getByText("count 2")).toBeInTheDocument();
});

test("updates outside act still reach the page", async () => {
    const LazyText = lazy(async () => {
        await Promise.resolve();
        return { default: () => <p>loaded</p> };
    });
    render(
        <Suspense fallback={<p>loading</p>}>
            <LazyText />
        </Suspense>,
    );
    expect(screen.getByText("loading")).toBeInTheDocument();

    expect(await screen.findByText("loaded")).toBeInTheDocument();
});
