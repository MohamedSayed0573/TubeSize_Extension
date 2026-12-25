import type { UploadBodyReader } from "./uploadBody";

export interface RequestScope {
    Request?: typeof Request;
}

export interface RequestUploads {
    /** The init to pass on in place of `init`, and how many body bytes the request has sent. */
    measure(
        input: unknown,
        init: RequestInit | undefined,
    ): [init: RequestInit | undefined, uploadedBytes: () => number];
    restore(): void;
}

// A Request does not expose the size of its body, so remember it when one is created.
// Serialized into blob: workers via Function.prototype.toString(), so it must
// stay self-contained and reference only its parameters and JS/DOM globals.
export function patchRequest(scope: RequestScope, bodyReader: UploadBodyReader): RequestUploads {
    const uploads = new WeakMap<object, () => number>();

    const measure: RequestUploads["measure"] = (input, init) => {
        const body: unknown = init?.body;
        if (!init || body === null || body === undefined) {
            const known =
                typeof input === "object" && input !== null ? uploads.get(input) : undefined;
            return [init, known ?? (() => 0)];
        }
        const [sent, uploadedBytes] = bodyReader.measure(body);
        if (sent === body) return [init, uploadedBytes];
        // Inherit from the page's init rather than copying it: libraries detect streaming
        // support by checking whether the browser reads a `duplex` getter.
        const measuredInit: RequestInit = Object.create(init, { body: { value: sent } });
        return [measuredInit, uploadedBytes];
    };

    const BaseRequest = scope.Request;
    if (typeof BaseRequest !== "function") return { measure, restore: () => undefined };

    const proto = BaseRequest.prototype;
    const cloneDesc = Object.getOwnPropertyDescriptor(proto, "clone");
    const baseClone: Request["clone"] = cloneDesc?.value;
    if (cloneDesc && typeof baseClone === "function") {
        proto.clone = function () {
            const copy = Reflect.apply(baseClone, this, []);
            const uploadedBytes = uploads.get(this);
            if (uploadedBytes) uploads.set(copy, uploadedBytes);
            return copy;
        };
    }
    scope.Request = new Proxy(BaseRequest, {
        construct(target, args: ConstructorParameters<typeof Request>, newTarget) {
            const [init, uploadedBytes] = measure(args[0], args[1]);
            const measuredArgs = init === args[1] ? args : [args[0], init];
            const request: Request = Reflect.construct(target, measuredArgs, newTarget);
            uploads.set(request, uploadedBytes);
            return request;
        },
    });

    return {
        measure,
        restore() {
            scope.Request = BaseRequest;
            if (cloneDesc) Object.defineProperty(proto, "clone", cloneDesc);
        },
    };
}
