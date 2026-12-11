import { isFirefox } from "./browser";

export interface StoreListing {
    readonly url: string;
    readonly name: string;
    readonly iconPath: string;
}

const CHROME_WEB_STORE_LISTING: StoreListing = {
    url: "https://chromewebstore.google.com/detail/tubesize/bdpkcpbkonollfbgcnkknkjdbfpacnoi",
    name: "Chrome Web Store",
    iconPath: "icons/chrome-web-store.svg",
};

const FIREFOX_ADDONS_LISTING: StoreListing = {
    url: "https://addons.mozilla.org/firefox/addon/tubesize/",
    name: "Firefox Add-ons",
    iconPath: "icons/firefox-addons.svg",
};

export function getStoreListing(): StoreListing {
    return isFirefox() ? FIREFOX_ADDONS_LISTING : CHROME_WEB_STORE_LISTING;
}
