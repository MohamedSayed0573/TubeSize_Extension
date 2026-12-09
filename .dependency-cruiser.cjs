/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
    // Default-deny layer allowlist (Class A): every edge in the graph must match
    // one of these rules. Any new top-level src/ folder or entrypoint fails
    // depcruise until its allowed layer edges are declared here.
    allowedSeverity: "error",
    allowed: [
        // External packages and runtime builtins (still constrained by forbidden rules)
        { from: {}, to: { path: "^node_modules/" } },
        { from: {}, to: { dependencyTypes: ["core"] } },
        { from: {}, to: { path: "^bun(?::|$)" } },

        // Tooling scripts and root configs
        {
            from: { path: "^(?:scripts/|wxt\\.config\\.ts$|playwright\\.config\\.ts$)" },
            to: { path: "^(?:scripts/|src/shared/|src/entrypoints/background/media/)" },
        },

        // Test suites (folder isolation enforced by no-cross-folder-test-imports)
        {
            from: { path: "^src/tests/" },
            to: { path: "^(?:src/|public/)" },
        },

        // Leaf & shared core modules
        {
            from: { path: "^src/types/" },
            to: { path: "^src/(?:types|shared)/" },
        },
        {
            from: { path: "^src/i18n/" },
            to: { path: "^(?:src/(?:i18n|types)/|public/)" },
        },
        {
            from: { path: "^src/db\\.ts$" },
            to: { path: "^src/(?:shared|types)/" },
        },
        {
            from: { path: "^src/badge\\.ts$" },
            to: { path: "^(?:src/db\\.ts$|src/shared/)" },
        },
        {
            from: { path: "^src/messaging\\.ts$" },
            to: { path: "^src/(?:shared|types)/" },
        },
        {
            from: { path: "^src/shared/" },
            to: { path: "^(?:src/(?:shared|types|i18n)/|src/(?:db|badge|messaging)\\.ts$)" },
        },

        // React UI layers
        {
            from: { path: "^src/ui/" },
            to: { path: "^src/(?:ui|shared|types)/" },
        },
        {
            from: { path: "^src/hooks/" },
            to: { path: "^(?:src/(?:hooks|ui|shared|types|i18n)/|src/(?:badge|messaging)\\.ts$)" },
        },
        {
            from: { path: "^src/components/" },
            to: { path: "^src/(?:components|hooks|ui|shared|types|i18n)/" },
        },
        {
            from: { path: "^src/layouts/" },
            to: { path: "^src/(?:layouts|components|hooks|ui|shared|types|i18n)/" },
        },
        {
            from: { path: "^src/pages/" },
            to: {
                path: "^(?:src/(?:pages|components|hooks|ui|shared|types|i18n|assets|styles)/|src/db\\.ts$)",
            },
        },

        // Extension entrypoints (each explicitly mapped; new entrypoints fail by default)
        {
            from: { path: "^src/entrypoints/background/" },
            to: {
                path: "^(?:src/entrypoints/background/|src/(?:shared|types)/|src/(?:db|badge|messaging)\\.ts$)",
            },
        },
        {
            from: { path: "^src/entrypoints/content/" },
            to: {
                path: "^(?:src/entrypoints/content/|src/(?:shared|types|i18n|styles)/|src/messaging\\.ts$)",
            },
        },
        {
            from: { path: "^src/entrypoints/genericObserver\\.content/" },
            to: { path: "^(?:src/entrypoints/genericObserver\\.content/|src/types/)" },
        },
        {
            from: { path: "^src/entrypoints/usageBridge\\.content\\.ts$" },
            to: { path: "^(?:src/entrypoints/genericObserver\\.content/|src/messaging\\.ts$)" },
        },
        {
            from: { path: "^src/entrypoints/popup/" },
            to: { path: "^src/(?:entrypoints/popup|pages|layouts|components|ui|shared|styles)/" },
        },
        {
            from: { path: "^src/entrypoints/dashboard/" },
            to: {
                path: "^src/(?:entrypoints/dashboard|pages|layouts|components|ui|shared|styles)/",
            },
        },
    ],
    forbidden: [
        {
            name: "no-circular",
            severity: "error",
            comment:
                "This dependency is part of a circular relationship. You might want to revise " +
                "your solution (i.e. use dependency inversion, make sure the modules have a single responsibility) ",
            from: {},
            to: {
                circular: true,
            },
        },
        {
            name: "no-orphans",
            comment:
                "This is an orphan module - it's likely not used (anymore?). Either use it or " +
                "remove it. If it's logical this module is an orphan (i.e. it's a config file), " +
                "add an exception for it in your dependency-cruiser configuration. By default " +
                "this rule does not scrutinize dot-files (e.g. .eslintrc.js), TypeScript declaration " +
                "files (.d.ts), tsconfig.json and some of the babel and webpack configs.",
            severity: "warn",
            from: {
                orphan: true,
                pathNot: [
                    "(^|/)[.][^/]+[.](?:js|cjs|mjs|ts|cts|mts|json)$", // dot files
                    "[.]d[.]ts$", // TypeScript declaration files
                    "(^|/)tsconfig[.]json$", // TypeScript config
                    "(^|/)(?:babel|webpack)[.]config[.](?:js|cjs|mjs|ts|cts|mts|json)$", // other configs
                ],
            },
            to: {},
        },
        {
            name: "no-deprecated-core",
            comment:
                "A module depends on a node core module that has been deprecated. Find an alternative - these are " +
                "bound to exist - node doesn't deprecate lightly.",
            severity: "warn",
            from: {},
            to: {
                dependencyTypes: ["core"],
                path: [
                    "^v8/tools/codemap$",
                    "^v8/tools/consarray$",
                    "^v8/tools/csvparser$",
                    "^v8/tools/logreader$",
                    "^v8/tools/profile_view$",
                    "^v8/tools/profile$",
                    "^v8/tools/SourceMap$",
                    "^v8/tools/splaytree$",
                    "^v8/tools/tickprocessor-driver$",
                    "^v8/tools/tickprocessor$",
                    "^node-inspect/lib/_inspect$",
                    "^node-inspect/lib/internal/inspect_client$",
                    "^node-inspect/lib/internal/inspect_repl$",
                    "^async_hooks$",
                    "^punycode$",
                    "^domain$",
                    "^constants$",
                    "^sys$",
                    "^_linklist$",
                    "^_stream_wrap$",
                ],
            },
        },
        {
            name: "not-to-deprecated",
            comment:
                "This module uses a (version of an) npm module that has been deprecated. Either upgrade to a later " +
                "version of that module, or find an alternative. Deprecated modules are a security risk.",
            severity: "warn",
            from: {},
            to: {
                dependencyTypes: ["deprecated"],
            },
        },
        {
            name: "no-non-package-json",
            severity: "error",
            comment:
                "This module depends on an npm package that isn't in the 'dependencies' section of your package.json. " +
                "That's problematic as the package either (1) won't be available on live (2 - worse) will be " +
                "available on live with an non-guaranteed version. Fix it by adding the package to the dependencies " +
                "in your package.json.",
            from: {},
            to: {
                dependencyTypes: ["npm-no-pkg", "npm-unknown"],
            },
        },
        {
            name: "not-to-unresolvable",
            comment:
                "This module depends on a module that cannot be found ('resolved to disk'). If it's an npm " +
                "module: add it to your package.json. In all other cases you likely already know what to do.",
            severity: "error",
            from: {},
            to: {
                couldNotResolve: true,
            },
        },
        {
            name: "no-duplicate-dep-types",
            comment:
                "Likely this module depends on an external ('npm') package that occurs more than once " +
                "in your package.json i.e. both as a devDependencies and in dependencies. This will cause " +
                "maintenance problems later on.",
            severity: "warn",
            from: {},
            to: {
                moreThanOneDependencyType: true,
                // as it's common to use a devDependency for type-only imports: don't
                // consider type-only dependencyTypes for this rule
                dependencyTypesNot: ["type-only"],
            },
        },

        // rules you might want to tweak for your specific situation:

        {
            name: "not-to-spec",
            comment:
                "This module depends on a spec (test) file. The responsibility of a spec file is to test code. " +
                "If there's something in a spec that's of use to other modules, it doesn't have that single " +
                "responsibility anymore. Factor it out into (e.g.) a separate utility/ helper or a mock.",
            severity: "error",
            from: {},
            to: {
                path: "[.](?:spec|test)[.](?:js|mjs|cjs|jsx|ts|mts|cts|tsx)$",
            },
        },
        {
            name: "not-to-dev-dep",
            severity: "error",
            comment:
                "This module depends on an npm package from the 'devDependencies' section of your " +
                "package.json. It looks like something that ships to production, though. To prevent problems " +
                "with npm packages that aren't there on production declare it (only!) in the 'dependencies'" +
                "section of your package.json. If this module is development only - add it to the " +
                "from.pathNot re of the not-to-dev-dep rule in the dependency-cruiser configuration",
            from: {
                path: "^(src)",
                pathNot: ["[.](?:spec|test)[.](?:js|mjs|cjs|jsx|ts|mts|cts|tsx)$", "^src/tests/"],
            },
            to: {
                dependencyTypes: ["npm-dev"],
                // type only dependencies are not a problem as they don't end up in the
                // production code or are ignored by the runtime.
                dependencyTypesNot: ["type-only"],
                pathNot: ["node_modules/@types/", "^node_modules/wxt/"],
            },
        },
        {
            name: "optional-deps-used",
            severity: "info",
            comment:
                "This module depends on an npm package that is declared as an optional dependency " +
                "in your package.json. As this makes sense in limited situations only, it's flagged here. " +
                "If you use an optional dependency here by design - add an exception to your" +
                "dependency-cruiser configuration.",
            from: {},
            to: {
                dependencyTypes: ["npm-optional"],
            },
        },
        {
            name: "peer-deps-used",
            comment:
                "This module depends on an npm package that is declared as a peer dependency " +
                "in your package.json. This makes sense if your package is e.g. a plugin, but in " +
                "other cases - maybe not so much. If the use of a peer dependency is intentional " +
                "add an exception to your dependency-cruiser configuration.",
            severity: "warn",
            from: {},
            to: {
                dependencyTypes: ["npm-peer"],
            },
        },

        // Project architectural & boundary rules:

        {
            name: "no-node-builtins-in-src",
            severity: "error",
            comment: "Node built-in modules cannot be imported in browser extension code.",
            from: {
                path: "^src/",
                pathNot: "^src/tests/",
            },
            to: {
                dependencyTypes: ["core"],
            },
        },
        {
            name: "no-bun-builtins-in-src",
            severity: "error",
            comment: "Bun built-in modules cannot be imported in browser extension code.",
            from: {
                path: "^src/",
                pathNot: "^src/tests/",
            },
            to: {
                path: "^bun(?::|$)",
            },
        },
        {
            name: "no-direct-webext-core-messaging",
            severity: "error",
            comment:
                "Do not import @webext-core/messaging directly; use the typed context-scoped helpers from @/messaging.",
            from: {
                path: "^src/",
                pathNot: ["^src/messaging\\.ts$", "^src/tests/"],
            },
            to: {
                path: "^node_modules/@webext-core/messaging/",
            },
        },
        {
            name: "no-direct-wxt-storage",
            severity: "error",
            comment: "Only dedicated storage-owning modules may import @wxt-dev/storage.",
            from: {
                path: "^src/",
                pathNot: [
                    "^src/tests/",
                    "^src/i18n/language\\.ts$",
                    "^src/entrypoints/background/migrations\\.ts$",
                    "^src/entrypoints/background/pageVideos/manifestObserver\\.ts$",
                    "^src/shared/extension/settings\\.ts$",
                    "^src/ui/popupPrefs\\.ts$",
                    "^src/shared/domain/trackingPolicy\\.ts$",
                    "^src/shared/extension/mediaCache\\.ts$",
                    "^src/shared/extension/twitchClientId\\.ts$",
                    "^src/shared/extension/codecSupport\\.ts$",
                    "^src/hooks/useChangelogNotice\\.ts$",
                ],
            },
            to: {
                path: "^node_modules/@wxt-dev/storage/",
            },
        },
        {
            name: "no-heavy-deps-in-content-scripts",
            severity: "error",
            comment:
                "Content scripts must stay lightweight and vanilla DOM; do not import React, UI libraries, or heavy dependencies (offload heavy work to background via @/messaging).",
            from: {
                path: "^src/entrypoints/(?:content/|.*\\.content(?:\\.|/))",
            },
            to: {
                path: "^node_modules/(?:react(?:-dom|-router)?|@base-ui/react|lucide-react|recharts|shadcn|tailwindcss|tw-animate-css|class-variance-authority|clsx|tailwind-merge|@tanstack/react-query|dexie(?:-react-hooks)?|cheerio|m3u8-parser|tldts-icann|zod|@fontsource-variable)/",
            },
        },
        {
            name: "no-ui-or-db-in-content-scripts",
            severity: "error",
            comment:
                "Content scripts must stay vanilla DOM and cannot import React components, pages, layouts, hooks, or db directly.",
            from: {
                path: "^src/entrypoints/(?:content/|.*\\.content(?:\\.|/))",
            },
            to: {
                path: "^src/(?:components|pages|layouts|hooks|ui)/|^src/db\\.ts$",
            },
        },
        {
            name: "content-scripts-shared-allowlist",
            severity: "error",
            comment:
                "Content scripts may only import explicitly allowlisted content-safe modules from src/shared/ (new src/shared/ modules are blocked by default).",
            from: {
                path: "^src/entrypoints/(?:content/|.*\\.content(?:\\.|/))",
            },
            to: {
                path: "^src/shared/",
                pathNot: [
                    "^src/shared/utils/format\\.ts$",
                    "^src/shared/extension/mediaCache\\.ts$",
                    "^src/shared/domain/mediaEstimate\\.ts$",
                    "^src/shared/domain/mediaEstimateClient\\.ts$",
                    "^src/shared/domain/mediaEstimateError\\.ts$",
                    "^src/shared/domain/platformUrl\\.ts$",
                    "^src/shared/extension/settings\\.ts$",
                ],
            },
        },
        {
            name: "encapsulate-feature-subfolders-from-outside",
            severity: "error",
            comment:
                "Feature subfolders under background/ and content/ are deep modules; external callers must import their index.ts barrel, not internal files.",
            from: {
                path: "^src/",
                pathNot: ["^src/tests/", "^src/entrypoints/(?:background|content)/[^/]+/"],
            },
            to: {
                path: "^src/entrypoints/(?:background|content)/[^/]+/(?!index\\.ts$).+",
            },
        },
        {
            name: "encapsulate-feature-subfolders-from-siblings",
            severity: "error",
            comment:
                "Feature subfolders under background/ and content/ may only import another feature subfolder via its index.ts barrel, not internal files.",
            from: {
                path: "^src/entrypoints/(background|content)/([^/]+)/",
            },
            to: {
                path: "^src/entrypoints/$1/(?!$2/)[^/]+/(?!index\\.ts$).+",
            },
        },
        {
            name: "thin-content-index-bootstrap",
            severity: "error",
            comment:
                "Keep src/entrypoints/content/index.ts a thin platform-agnostic bootstrap; wire platform features through src/entrypoints/content/platformHooks.ts (CONTENT_PLATFORM_HOOKS) and src/entrypoints/content/contentSession.ts.",
            from: {
                path: "^src/entrypoints/content/index\\.ts$",
            },
            to: {
                pathNot: [
                    "^src/shared/domain/platformUrl\\.ts$",
                    "^node_modules/wxt/dist/utils/define-content-script",
                    "^src/i18n/language\\.ts$",
                    "^src/messaging\\.ts$",
                    "^src/entrypoints/content/contentSession\\.ts$",
                    "^src/entrypoints/content/resolution\\.ts$",
                ],
            },
        },
        {
            name: "no-upstream-imports-in-shared",
            severity: "error",
            comment:
                "src/shared/ cannot import from components, pages, layouts, hooks, ui, or entrypoints.",
            from: {
                path: "^src/shared/",
            },
            to: {
                path: "^src/(?:components|pages|layouts|hooks|ui|entrypoints)/",
            },
        },
        {
            name: "isolated-main-world-generic-observer",
            severity: "error",
            comment:
                "MAIN-world genericObserver.content modules may only import sibling ./ modules or @app-types/*.",
            from: {
                path: "^src/entrypoints/genericObserver\\.content/",
                pathNot: "^src/entrypoints/genericObserver\\.content/index\\.ts$",
            },
            to: {
                pathNot: ["^src/entrypoints/genericObserver\\.content/", "^src/types/"],
            },
        },
        {
            name: "isolated-main-world-generic-observer-index",
            severity: "error",
            comment:
                "MAIN-world genericObserver.content/index.ts may only import sibling ./ modules, @app-types/*, or wxt/utils/define-content-script.",
            from: {
                path: "^src/entrypoints/genericObserver\\.content/index\\.ts$",
            },
            to: {
                pathNot: [
                    "^src/entrypoints/genericObserver\\.content/",
                    "^src/types/",
                    "^node_modules/wxt/dist/utils/define-content-script",
                ],
            },
        },
        {
            name: "no-messaging-in-ui",
            severity: "error",
            comment:
                "UI layouts, pages, and components must not import directly from @/messaging; go through @hooks/* or @shared/*.",
            from: {
                path: "^src/(?:layouts|pages|components)/",
            },
            to: {
                path: "^src/messaging\\.ts$",
            },
        },
        {
            name: "no-media-estimate-client-in-ui",
            severity: "error",
            comment:
                "UI layouts, pages, and components must not call media estimate RPCs directly; go through @hooks/* and keep views on pure @shared/domain/mediaEstimate.",
            from: {
                path: "^src/(?:layouts|pages|components)/",
            },
            to: {
                path: "^src/shared/domain/mediaEstimateClient\\.ts$",
            },
        },
        {
            name: "no-runtime-db-in-ui",
            severity: "error",
            comment:
                "UI layouts, pages, and components must not import values directly from db; go through @hooks/* or @shared/*.",
            from: {
                path: "^src/(?:layouts|pages|components)/",
            },
            to: {
                path: "^src/db\\.ts$",
                dependencyTypesNot: ["type-only"],
            },
        },
        {
            name: "no-react-dom-client-in-tests",
            severity: "error",
            comment:
                "Do not hand-roll React DOM roots in tests; use renderApp / renderAppHook from ./render (backed by @testing-library/react).",
            from: {
                path: "^src/tests/",
            },
            to: {
                path: "^node_modules/react-dom/client",
            },
        },
        {
            name: "no-happy-dom-in-tests",
            severity: "error",
            comment:
                "DOM globals are registered once by src/tests/happyDom.ts via @happy-dom/global-registrator; do not import happy-dom or re-register in tests.",
            from: {
                path: "^src/tests/",
                pathNot: ["^src/tests/happyDom\\.ts$", "^src/tests/setup\\.ts$"],
            },
            to: {
                path: "^node_modules/(?:happy-dom|@happy-dom/global-registrator)/",
            },
        },
        {
            name: "no-cross-folder-test-imports",
            severity: "error",
            comment:
                "Test suites must not cross-import from other test folders; import shared test utilities from src/tests/ root (render, fetchStub, fakeWebRequest) or your own sibling ./helpers.",
            from: {
                path: "^src/tests/([^/]+)/",
            },
            to: {
                path: "^src/tests/[^/]+/",
                pathNot: "^src/tests/$1/",
            },
        },
        {
            name: "no-root-test-to-subfolder-imports",
            severity: "error",
            comment:
                "Root-level test helpers and specs under src/tests/ must not import from feature test subfolders.",
            from: {
                path: "^src/tests/[^/]+$",
            },
            to: {
                path: "^src/tests/[^/]+/",
            },
        },
        {
            name: "no-playwright-core-in-scripts",
            severity: "error",
            comment: "Import from @playwright/test instead of playwright-core.",
            from: {
                path: "^(?:scripts/|wxt\\.config\\.ts$|playwright\\.config\\.ts$)",
            },
            to: {
                path: "^node_modules/playwright-core/",
            },
        },

        // Layered architecture & transitive reachability guardrails:

        {
            name: "content-cannot-reach-heavy-deps-or-db",
            severity: "error",
            comment:
                "Content scripts must never transitively reach React, UI libraries, heavy parsers, UI layers, db.ts, or badge.ts.",
            from: {
                path: "^src/entrypoints/(?:content/|.*\\.content(?:\\.|/))",
            },
            to: {
                path: "^(?:node_modules/(?:react(?:-dom|-router)?|@base-ui/react|lucide-react|recharts|shadcn|tailwindcss|tw-animate-css|class-variance-authority|clsx|tailwind-merge|@tanstack/react-query|dexie(?:-react-hooks)?|cheerio|m3u8-parser|tldts-icann|zod|@fontsource-variable)/|src/(?:components|pages|layouts|hooks|ui)/|src/(?:db|badge)\\.ts$)",
                reachable: true,
            },
        },
        {
            name: "background-cannot-reach-ui",
            severity: "error",
            comment:
                "Background service worker must never transitively reach UI layers (pages, components, layouts, hooks) or React/UI libraries.",
            from: {
                path: "^src/entrypoints/background/",
            },
            to: {
                path: "^(?:src/(?:pages|components|layouts|hooks|ui)/|node_modules/(?:react(?:-dom|-router)?|@base-ui/react|lucide-react|recharts)/)",
                reachable: true,
            },
        },
        {
            name: "no-cross-entrypoint-imports",
            severity: "error",
            comment: "Entrypoint folders must not import from other entrypoints.",
            from: {
                path: "^src/entrypoints/([^/]+)/",
            },
            to: {
                path: "^src/entrypoints/",
                pathNot: "^src/entrypoints/$1/",
            },
        },
        {
            name: "no-top-level-entrypoint-cross-imports",
            severity: "error",
            comment:
                "Top-level entrypoint files must not import from other entrypoints (except usageBridge.content.ts importing genericObserver.content).",
            from: {
                path: "^src/entrypoints/[^/]+\\.ts$",
                pathNot: "^src/entrypoints/usageBridge\\.content\\.ts$",
            },
            to: {
                path: "^src/entrypoints/",
            },
        },
        {
            name: "no-usage-bridge-cross-entrypoint-imports",
            severity: "error",
            comment:
                "usageBridge.content.ts may only import from genericObserver.content among entrypoints.",
            from: {
                path: "^src/entrypoints/usageBridge\\.content\\.ts$",
            },
            to: {
                path: "^src/entrypoints/",
                pathNot: "^src/entrypoints/genericObserver\\.content/",
            },
        },
        {
            name: "no-ui-or-hooks-to-entrypoints",
            severity: "error",
            comment: "UI layers and hooks must not import from src/entrypoints/.",
            from: {
                path: "^src/(?:pages|layouts|components|hooks)/",
            },
            to: {
                path: "^src/entrypoints/",
            },
        },
        {
            name: "no-layouts-to-pages",
            severity: "error",
            comment:
                "src/layouts/ must not import from src/pages/; shared layout chrome belongs in src/components/.",
            from: {
                path: "^src/layouts/",
            },
            to: {
                path: "^src/pages/",
            },
        },
        {
            name: "no-components-to-pages-or-layouts",
            severity: "error",
            comment:
                "src/components/ must stay reusable and cannot import from src/pages/ or src/layouts/.",
            from: {
                path: "^src/components/",
            },
            to: {
                path: "^src/(?:pages|layouts)/",
            },
        },
        {
            name: "no-hooks-to-ui",
            severity: "error",
            comment:
                "src/hooks/ must not import from src/pages/, src/layouts/, or src/components/.",
            from: {
                path: "^src/hooks/",
            },
            to: {
                path: "^src/(?:pages|layouts|components)/",
            },
        },
        {
            name: "no-badge-in-ui",
            severity: "error",
            comment:
                "UI layers must not import src/badge.ts directly; badge refreshes belong in background, hooks, or lib/usage.ts.",
            from: {
                path: "^src/(?:pages|layouts|components)/",
            },
            to: {
                path: "^src/badge\\.ts$",
            },
        },
        {
            name: "no-cross-page-feature-imports",
            severity: "error",
            comment:
                "Page feature folders must not import from each other; move shared UI to src/components/ or src/hooks/.",
            from: {
                path: "^src/pages/([^/]+)/",
            },
            to: {
                path: "^src/pages/[^/]+/",
                pathNot: "^src/pages/$1/",
            },
        },
        {
            name: "no-runtime-deps-in-types",
            severity: "error",
            comment: "src/types/ must stay pure and may only use type-only imports.",
            from: {
                path: "^src/types/",
            },
            to: {
                dependencyTypesNot: ["type-only"],
            },
        },
        {
            name: "no-upstream-imports-in-i18n",
            severity: "error",
            comment:
                "src/i18n/ is a bottom-layer leaf and cannot import from other src/ folders (except src/types/).",
            from: {
                path: "^src/i18n/",
            },
            to: {
                path: "^src/",
                pathNot: ["^src/i18n/", "^src/types/"],
            },
        },
    ],
    options: {
        // Which modules not to follow further when encountered
        doNotFollow: {
            // path: an array of regular expressions in strings to match against
            path: ["node_modules"],
        },

        // Which modules to exclude
        // exclude : {
        //   // path: an array of regular expressions in strings to match against
        //   path: '',
        // },

        // Which modules to exclusively include (array of regular expressions in strings)
        // dependency-cruiser will skip everything that doesn't match this pattern
        // includeOnly : [''],

        // List of module systems to cruise.
        // When left out dependency-cruiser will fall back to the list of _all_
        // module systems it knows of ('amd', 'cjs', 'es6', 'tsd']). It's the
        // default because it's the safe option. It comes at a performance penalty, though
        // As in practice only commonjs ('cjs') and ecmascript modules ('es6')
        // are in wide use, you can limit the moduleSystems to those.
        // moduleSystems: ['cjs', 'es6'],

        // false: don't look at JSDoc imports (the default)
        // true: detect dependencies in JSDoc-style import statements.
        // Implies parser: 'tsc', which a.o. means the typescript compiler will need
        // to be installed in the same spot you run dependency-cruiser from.
        // detectJSDocImports: true,

        // false: don't look at imports in ambient module declarations (the default)
        // true: detect imports, re-exports and import-equals declarations inside
        // ambient modules and namespaces. Implies parser: 'tsc'.
        // detectImportsInAmbientModules: true,

        // false: don't look at process.getBuiltinModule calls (the default)
        // true: dependency-cruiser will detect calls to process.getBuiltinModule/
        // globalThis.process.getBuiltinModule as imports.
        detectProcessBuiltinModuleCalls: true,

        // prefix for links in html, d2, mermaid and dot/ svg output (e.g. 'https://github.com/you/yourrepo/blob/main/'
        // to open it on your online repo or `vscode://file/${process.cwd()}/` to
        // open it in visual studio code),
        // prefix: `vscode://file/${process.cwd()}/`,

        // suffix for links in output. E.g. put .html here if you use it to link to
        // your coverage reports.
        // suffix: '.html',

        // false (the default): ignore dependencies that only exist before typescript-to-javascript compilation
        // true: also detect dependencies that only exist before typescript-to-javascript compilation
        // 'specify': for each dependency identify whether it only exists before compilation or also after
        tsPreCompilationDeps: true,

        // list of extensions to scan that aren't javascript or compile-to-javascript.
        // Empty by default. Only put extensions in here that you want to take into
        // account that are _not_ parsable.
        // extraExtensionsToScan: ['.json', '.jpg', '.png', '.svg', '.webp'],

        // if true combines the package.jsons found from the module up to the base
        // folder the cruise is initiated from. Useful for how (some) mono-repos
        // manage dependencies & dependency definitions.
        // combinedDependencies: false,

        // if true leave symlinks untouched, otherwise use the realpath
        // preserveSymlinks: false,

        // TypeScript project file ('tsconfig.json') to use for
        // (1) compilation and
        // (2) resolution (e.g. with the paths property)
        //
        // The (optional) fileName attribute specifies which file to take (relative to
        // dependency-cruiser's current working directory). When not provided
        // defaults to './tsconfig.json'.
        tsConfig: {
            fileName: "tsconfig.json",
        },

        // Webpack configuration to use to get resolve options from.
        //
        // The (optional) fileName attribute specifies which file to take (relative
        // to dependency-cruiser's current working directory. When not provided defaults
        // to './webpack.conf.js'.
        //
        // The (optional) 'env' and 'arguments' attributes contain the parameters
        // to be passed if your webpack config is a function and takes them (see
        //  webpack documentation for details)
        // webpackConfig: {
        //  fileName: 'webpack.config.js',
        //  env: {},
        //  arguments: {}
        // },

        // Babel config ('.babelrc', '.babelrc.json', '.babelrc.json5', ...) to use
        // for compilation
        // babelConfig: {
        //   fileName: '.babelrc',
        // },

        // List of strings you have in use in addition to cjs/ es6 requires
        // & imports to declare module dependencies. Use this e.g. if you've
        // re-declared require, use a require-wrapper or use window.require as
        // a hack.
        // exoticRequireStrings: [],

        // options to pass on to enhanced-resolve, the package dependency-cruiser
        // uses to resolve module references to disk. The values below should be
        // suitable for most situations
        //
        // If you use webpack: you can also set these in webpack.conf.js. The set
        // there will override the ones specified here.
        enhancedResolveOptions: {
            // What to consider as an 'exports' field in package.jsons
            exportsFields: ["exports"],

            // List of conditions to check for in the exports field.
            // Only works when the 'exportsFields' array is non-empty.
            conditionNames: ["import", "require", "node", "default", "types"],

            // The extensions, by default are the same as the ones dependency-cruiser
            // can access (run `npx dependency-cruiser --info` to see which ones that are in
            // _your_ environment). If that list is larger than you need you can pass
            // the extensions you actually use (e.g. ['.js', '.jsx']). This can speed
            // up module resolution, which is the most expensive step.
            // extensions: [".js", ".jsx", ".ts", ".tsx", ".d.ts"],

            // What to consider a 'main' field in package.json
            mainFields: ["module", "main", "types", "typings"],

            // A list of alias fields in package.jsons
            // See https://github.com/defunctzombie/package-browser-field-spec and
            // the webpack [resolve.alias](https://webpack.js.org/configuration/resolve/#resolvealiasfields)
            // documentation.
            // Defaults to an empty array (= don't use alias fields).
            // aliasFields: ['browser'],
        },

        // skipAnalysisNotInRules will make dependency-cruiser execute
        // analysis strictly necessary for checking the rule set only.
        // See https://github.com/sverweij/dependency-cruiser/blob/main/doc/options-reference.md#skipanalysisnotinrules
        skipAnalysisNotInRules: true,

        /* List of built-in modules to use on top of the ones node declares.

       See https://github.com/sverweij/dependency-cruiser/blob/main/doc/options-reference.md#builtinmodules-influencing-what-to-consider-built-in--core-modules
       for details
    */
        builtInModules: {
            add: [
                "bun",
                "bun:ffi",
                "bun:jsc",
                "bun:sqlite",
                "bun:test",
                "bun:wrap",
                "detect-libc",
                "undici",
                "ws",
            ],
        },

        reporterOptions: {
            dot: {
                // Pattern of modules to consolidate to. The default pattern in this configuration
                // collapses everything in node_modules to one folder deep so you see
                // the external modules, but not their innards.
                collapsePattern: "node_modules/(?:@[^/]+/[^/]+|[^/]+)",

                // Options to tweak the appearance of your graph. See
                // https://github.com/sverweij/dependency-cruiser/blob/main/doc/options-reference.md#reporteroptions
                // If you don't specify a theme dependency-cruiser falls back to a built-in one.
                // theme: {
                //   graph: {
                //     // splines: 'ortho' - straight lines; slow on big graphs
                //     // splines: 'true' - bezier curves; fast but not as nice as ortho
                //     splines: 'true'
                //   },
                // },
            },
            archi: {
                // Pattern of modules to consolidate to.
                collapsePattern:
                    "^(?:packages|src|lib(s?)|app(s?)|bin|test(s?)|spec(s?))/[^/]+|node_modules/(?:@[^/]+/[^/]+|[^/]+)",

                // Options to tweak the appearance of your graph. If you don't specify a
                // theme for 'archi' dependency-cruiser will use the one specified in the
                // dot section above and otherwise use the default one.
                // theme: { },
            },
            text: {
                highlightFocused: true,
            },
        },
    },
};
// generated: dependency-cruiser@18.9.0 on 2026-12-07T19:09:32.265Z
