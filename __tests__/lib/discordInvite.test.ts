import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";

jest.mock("@clerk/nextjs", () => ({ useAuth: () => ({}), useUser: () => ({}), useClerk: () => ({}) }));
jest.mock("convex/react", () => ({
    useAction: jest.fn(),
    useConvex: jest.fn(),
    useConvexAuth: () => ({ isAuthenticated: false, isLoading: false }),
    useMutation: jest.fn(),
    useQuery: jest.fn(),
}));
jest.mock("@/convex/_generated/api", () => ({ api: jest.requireActual("convex/server").anyApi }));
jest.mock("next/navigation", () => ({
    usePathname: () => "/",
    useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock("@/components/landing/ChatBot", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/v2/chat/AskTendso", () => ({ AskTendsoInline: () => null }));
jest.mock("@/components/v2/pages-a/pages-a.css", () => ({}));
jest.mock("@/components/v2/pages-b/pages-b.css", () => ({}));
jest.mock("next/font/local", () => ({ __esModule: true, default: () => ({ className: "", variable: "" }) }));

const KEY = "NEXT_PUBLIC_DISCORD_INVITE_URL";
const INVITE = "https://discord.example/test-invite";
const original = process.env[KEY];

/** The invite is read once at module load, as in a build, so each case loads fresh modules. */
function withInvite<T>(value: string | undefined, load: () => T): T {
    if (value === undefined) delete process.env[KEY];
    else process.env[KEY] = value;
    jest.resetModules();
    return load();
}

afterAll(() => {
    if (original === undefined) delete process.env[KEY];
    else process.env[KEY] = original;
});

const readInvite = (value: string | undefined) =>
    withInvite(value, () => (jest.requireActual("@/lib/contact") as typeof import("@/lib/contact")).DISCORD_INVITE_URL);

describe("DISCORD_INVITE_URL", () => {
    it("uses the configured https invite", () => {
        expect(readInvite(INVITE)).toBe(INVITE);
    });

    it.each([
        ["missing", undefined],
        ["empty", ""],
        ["blank", "   "],
        ["not a URL", "discord.example/test-invite"],
        ["http", "http://discord.example/test-invite"],
        ["javascript", "javascript:alert(1)"],
        ["with credentials", "https://user:pass@discord.example/test-invite"],
    ])("counts a value that is %s as unset", (_label, value) => {
        expect(readInvite(value)).toBe("");
    });
});

/* eslint-disable @typescript-eslint/no-require-imports -- pages must load after the env value is set */
const pages: [string, () => ComponentType<Record<string, unknown>>, Record<string, unknown>, string][] = [
    ["for-creators", () => require("@/app/for-creators/_components/ForCreators").default, { initialSites: [] }, 'id="app"'],
    ["knowledge contact card", () => require("@/app/knowledge/_components/ContactCard").ContactCard, {}, 'href="mailto:'],
    ["about", () => require("@/components/v2/pages-a/AboutPage").AboutPage, {}, 'href="/for-field-agents"'],
    ["help", () => require("@/components/v2/pages-b/HelpPage").HelpPage, { initial: null }, 'href="mailto:'],
];
/* eslint-enable @typescript-eslint/no-require-imports */

describe.each(pages)("Discord link on %s", (_label, load, props, kept) => {
    // React itself is reloaded by resetModules, so render with the copy the page uses.
    const render = (value: string | undefined) =>
        withInvite(value, () => {
            const Page = load();
            const react = jest.requireActual("react") as { createElement: typeof createElement };
            const server = jest.requireActual("react-dom/server") as { renderToStaticMarkup: typeof renderToStaticMarkup };
            return server.renderToStaticMarkup(react.createElement(Page, props));
        });
    const invites = /Join the Discord|Join the creator Discord|Open Discord|>Discord<|Copy Discord invite/;

    it("links to the configured invite", () => {
        const html = render(INVITE);
        expect(html).toContain(`href="${INVITE}"`);
        expect(html).toMatch(invites);
        expect(html).toContain(kept);
    });

    it("leaves the link out when no invite is configured, keeping the rest", () => {
        const html = render(undefined);
        expect(html).not.toMatch(invites);
        expect(html).not.toContain('href=""');
        expect(html).toContain(kept);
    });
});

describe("hardcoded Discord invites", () => {
    const INVITE_LITERAL = /discord\.gg\/|discord(?:app)?\.com\/invite\//i;
    const root = path.resolve(__dirname, "../..");

    it("stay out of the shipped source", () => {
        const files = execFileSync(
            "git",
            ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "app", "components", "lib", "packages", "apps/mobile"],
            { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
        )
            .split("\0")
            .filter((file) => /\.(?:[cm]?[jt]sx?|json|html|css|mdx?|ya?ml|xml|plist)$/i.test(file) && existsSync(path.join(root, file)));

        // An empty listing would pass without checking anything.
        expect(files).toContain("lib/contact.ts");
        expect(files.filter((file) => INVITE_LITERAL.test(readFileSync(path.join(root, file), "utf8")))).toEqual([]);
    });
});
