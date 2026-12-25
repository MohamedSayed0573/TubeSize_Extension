import type { UploadSizer } from "./uploadBody";

export interface RequestScope {
    Request?: typeof Request;
}

interface RequestUpload {
    bytes: number;
    isKeepalive: boolean;
}

export interface RequestUploads {
    /** What `fetch(input, init)` or `new Request(input, init)` sends. Never throws. */
    measure(input: unknown, init: unknown): RequestUpload;
    restore(): void;
}

// A Request does not expose the size of its body, so remember it when one is created.
// Serialized into blob: workers via Function.prototype.toString(), so it must
// stay self-contained and reference only its parameters and JS/DOM globals.
export function patchRequest(scope: RequestScope, sizeOfBody: UploadSizer): RequestUploads {
    const uploads = new WeakMap<object, number>();

    // eslint-disable-next-line unicorn/consistent-function-scoping -- must stay self-contained, see above
    const read = (value: unknown, key: string): unknown =>
        typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
    const sizeOf = (input: unknown, init: unknown) => {
        const [fromInput, fromInit] = [input, init].map((value) =>
            typeof value === "object" && value !== null ? uploads.get(value) : undefined,
        );
        if (fromInit) return fromInit;
        const body = read(init, "body");
        return body === null || body === undefined ? (fromInput ?? 0) : sizeOfBody(body);
    };
    const measure: RequestUploads["measure"] = (input, init) => {
        try {
            return {
                bytes: sizeOf(input, init),
                isKeepalive: Boolean(read(init, "keepalive") ?? read(input, "keepalive")),
            };
        } catch {
            // A getter on the page's object threw. The page must only see the browser's own errors.
            return { bytes: 0, isKeepalive: false };
        }
    };

    const BaseRequest = scope.Request;
    if (typeof BaseRequest !== "function") return { measure, restore: () => undefined };

    const proto = BaseRequest.prototype;
    const cloneDesc = Object.getOwnPropertyDescriptor(proto, "clone");
    const baseClone: Request["clone"] = cloneDesc?.value;
    if (cloneDesc && typeof baseClone === "function") {
        proto.clone = function () {
            const copy = Reflect.apply(baseClone, this, []);
            uploads.set(copy, uploads.get(this) ?? 0);
            return copy;
        };
    }
    scope.Request = new Proxy(BaseRequest, {
        construct(target, args: ConstructorParameters<typeof Request>, newTarget) {
            const request: Request = Reflect.construct(target, args, newTarget);
            uploads.set(request, measure(args[0], args[1]).bytes);
            return request;
        },
    });
    proto.constructor = scope.Request;

    return {
        measure,
        restore() {
            scope.Request = BaseRequest;
            proto.constructor = BaseRequest;
            if (cloneDesc) Object.defineProperty(proto, "clone", cloneDesc);
        },
    };
}
