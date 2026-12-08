import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function typedEntries<K extends string, V>(record: Readonly<Record<K, V>>): Array<[K, V]> {
    // eslint-disable-next-line typescript/no-unsafe-type-assertion -- Object.entries widens branded string keys to string
    return Object.entries(record) as Array<[K, V]>;
}

export type PageHtmlFetcher = (url: string) => Promise<string | undefined>;

export function cn(...inputs: ClassValue[]) {
    return twMerge(clsx(inputs));
}
