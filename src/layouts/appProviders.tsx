import { LanguageContext } from "@hooks/useLanguage";
import { useLayoutEffect, useSyncExternalStore } from "react";

import { DirectionProvider } from "@/components/ui/direction";
import { getLanguage, setLanguage, subscribeLanguage } from "@/i18n/language";

export function AppProviders({ children }: { children: React.ReactNode }) {
    const language = useSyncExternalStore(subscribeLanguage, getLanguage);
    const direction = language === "ar" ? "rtl" : "ltr";

    useLayoutEffect(() => {
        document.documentElement.lang = language;
        document.documentElement.dir = direction;
    }, [language, direction]);

    return (
        <LanguageContext value={{ language, changeLanguage: setLanguage }}>
            {/* Remount on language change so memoized t() output re-renders. */}
            <DirectionProvider key={language} direction={direction}>
                {children}
            </DirectionProvider>
        </LanguageContext>
    );
}
