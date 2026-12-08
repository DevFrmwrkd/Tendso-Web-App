import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "cheerio";

import GiveawayPage from "@/app/100-pages-giveaway/page";
import { metadata } from "@/app/100-pages-giveaway/layout";
import { PosterStep } from "@/app/start/_components/PosterStep";

let mockStatus: { open: boolean; slotsLeft: number; given: number } | undefined;
jest.mock("convex/react", () => ({ useQuery: () => mockStatus }));
jest.mock("@/convex/_generated/api", () => ({ api: { giveaway: { giveawayStatus: "giveaway:giveawayStatus" } } }));
jest.mock("@/components/v2/fonts", () => ({ v2Fonts: "test-v2-fonts" }));
jest.mock("@/components/v2/pages-b/pages-b.css", () => ({}));

describe("public giveaway landing", () => {
    it("shows live availability and links to the application and printable poster while open", () => {
        mockStatus = { open: true, slotsLeft: 3, given: 95 };
        const html = renderToStaticMarkup(createElement(GiveawayPage));
        const $ = load(html);

        expect($('aside[aria-label="Free websites left"] [role="status"] b').text()).toBe('3');
        expect($('aside[aria-label="Free websites left"] [role="status"] span').text()).toBe('of 100 left');
        expect(html).toContain('href="/start?campaign=giveaway&amp;src=direct"');
        expect(html).toContain('href="/100-pages-giveaway-poster.pdf" download=""');
        expect($('h1').text()).toBe("100 free websites.");
        expect($.text()).toContain("A gift from Off the Record, built by Tendso.");
        expect(html).toContain("For walk-in businesses");
        expect(html).toContain("any print shop");
        expect($.text()).toContain("The poster and your sign in the same shot.");
        expect($.text()).toContain("Off the Record checks it. Tendso builds your site.");
        expect($.text()).toContain("₱4,999 each");
        expect($.text()).toContain("₱300K+ in websites");
    });

    it("describes sites as given only when all 100 were actually delivered", () => {
        mockStatus = { open: false, slotsLeft: 0, given: 100 };
        const html = renderToStaticMarkup(createElement(GiveawayPage));
        const $ = load(html);

        expect($('h1').text()).toBe("All 100 given.");
        expect($.text()).not.toContain("Reserved slots include");
        expect(html).toContain("Applications already under review stay in the queue.");
        expect($.text()).toContain("Get your website for ₱4,999");
        expect(html).toContain('href="/start"');
        expect(html).not.toContain("campaign=");
        expect(html).not.toContain("Download the poster");
        expect($('ol.pb-gw-steps').length).toBe(0);
        expect($('.pb-gw-lock span').map((_, brand) => $(brand).text()).get()).toEqual(['Off the Record', 'Tendso']);
    });

    it("distinguishes a fully reserved allocation from websites already given away", () => {
        mockStatus = { open: false, slotsLeft: 0, given: 0 };
        const html = renderToStaticMarkup(createElement(GiveawayPage));
        const $ = load(html);

        expect($('h1').text()).toBe("The giveaway is closed.");
        expect($.text()).toContain("Reserved slots include applications still awaiting review.");
        expect($.text()).not.toContain("All 100 given");
        expect(html).not.toContain("100 free websites have been given away");
        expect(html).not.toContain('href="/start?campaign=giveaway');
    });

    it("does not claim the campaign is full when intake is closed with slots remaining", () => {
        mockStatus = { open: false, slotsLeft: 100, given: 0 };
        const html = renderToStaticMarkup(createElement(GiveawayPage));
        const $ = load(html);

        expect($('h1').text()).toBe("The giveaway is closed.");
        expect($('.pb-gw-stamp').text()).toBe("Closed");
        expect($.text()).toContain("New applications are currently closed.");
        expect(html).not.toContain("All 100");
        expect(html).not.toContain("all 100");
        expect(html).not.toContain("All giveaway slots");
        expect(html).not.toContain("given away");
    });

    it("waits for availability before offering an application link", () => {
        mockStatus = undefined;
        const html = renderToStaticMarkup(createElement(GiveawayPage));
        const $ = load(html);

        expect($.text()).toContain("Checking availability");
        expect($('aside[aria-label="Free websites left"] [role="status"] b').text()).toBe("…");
        expect(html).not.toContain('href="/start?campaign=giveaway');
        // Nav renders its one primary action in both desktop and mobile slots.
        expect($('button[disabled]').filter((_, button) => $(button).text().includes('Checking availability')).length).toBe(4);
    });

    it("provides the OTR poster download directly in the evidence step", () => {
        const html = renderToStaticMarkup(createElement(PosterStep, {
            photo: null, busy: false, error: null, tried: false, onPick: () => {}, onRemove: () => {},
        }));
        expect(html).toContain("Show your Off the Record poster.");
        expect(html).toContain('href="/100-pages-giveaway-poster.pdf" download=""');
        expect(html).toContain("Off the Record checks this photo before your free Tendso website is built.");
    });

    it("identifies OTR as the giver in search and social sharing metadata", () => {
        expect(metadata.title).toBe("Off the Record: 100 free Tendso websites");
        expect(metadata.openGraph?.title).toContain("Off the Record");
        expect(metadata.twitter?.title).toContain("Off the Record");
        expect(metadata.openGraph?.title).toContain("more than ₱300,000 in free websites");
    });
});
