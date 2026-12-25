import type { UploadSizer } from "./uploadBody";

export interface RequestScope {
    Request?: typeof Request;
}

export interface RequestUploads {
    /** Body bytes that `fetch(input, init)` or `new Request(input, init)` sends. */
    sizeOf(input: unknown, init: unknown): number;
    restore(): void;
}

// A Request does not expose the size of its body, so remember it when one is created.
// Serialized into blob: workers via Function.prototype.toString(), so it must
// stay self-contained and reference only its parameters and JS/DOM globals.
export function patchRequest(scope: RequestScope, sizeOfBody: UploadSizer): RequestUploads {
    const uploads = new WeakMap<object, number>();

    const sizeOf: RequestUploads["sizeOf"] = (input, init) => {
        const [fromInput, fromInit] = [input, init].map((value) =>
            typeof value === "object" && value !== null ? uploads.get(value) : undefined,
        );
        if (fromInit) return fromInit;
        const body: unknown =
            typeof init === "object" && init !== null ? Reflect.get(init, "body") : undefined;
        return body === null || body === undefined ? (fromInput ?? 0) : sizeOfBody(body);
    };

    const BaseRequest = scope.Request;
    if (typeof BaseRequest !== "function") return { sizeOf, restore: () => undefined };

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
            uploads.set(request, sizeOf(args[0], args[1]));
            return request;
        },
    });
    proto.constructor = scope.Request;

    return {
        sizeOf,
        restore() {
            scope.Request = BaseRequest;
            proto.constructor = BaseRequest;
            if (cloneDesc) Object.defineProperty(proto, "clone", cloneDesc);
        },
    };
}
