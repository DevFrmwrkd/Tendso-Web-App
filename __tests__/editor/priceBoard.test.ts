/**
 * Price Board (services:CY).
 *
 * It is `manualOnly`: somebody has to pick it by name. The automatic choice
 * hashes a shop into its family's list, so one more entry in that list would
 * move existing shops to another design on their next rebuild. The first block
 * proves none move. The second covers the rules that decide what the page shows.
 */
import { ALL_TEMPLATES, ownerTemplates, sectionsForTemplate, TEMPLATE_FAMILIES } from "@/components/editor/templateCatalog";
import { TEMPLATE_FIELD_PATHS } from "@/components/editor/templateFieldPaths.generated";
import { autoTemplateFor, resolveHeroStyle } from "@/lib/templatePicker";
import { columnsFor, galleryLayout, newTab, priceBoard, safeLink } from "../../astro-site-template/src/components/services/priceBoard";

const CODE = "services:CY";

describe("Price Board is only used when somebody picks it", () => {
    type Family = (typeof TEMPLATE_FAMILIES)[number];
    /** The real picker, reading a changed catalogue. */
    const pickerFor = (change: (family: Family) => Family): typeof autoTemplateFor => {
        let picker!: typeof autoTemplateFor;
        jest.isolateModules(() => {
            jest.doMock("@/components/editor/templateCatalog", () => ({ TEMPLATE_FAMILIES: TEMPLATE_FAMILIES.map(change) }));
            picker = jest.requireActual<typeof import("@/lib/templatePicker")>("@/lib/templatePicker").autoTemplateFor;
        });
        jest.dontMock("@/components/editor/templateCatalog");
        return picker;
    };
    const types = [
        "Law Office", "Laundry shop", "Appliance repair", "Printing Services", "Cleaning agency", "Accounting", "Photo studio",
        "Barber/Salon", "Auto Shop", "Spa/Massage", "Restaurant", "Clinic", "Craft/Producer", "Other",
    ];
    const shops = types.flatMap((type) => Array.from({ length: 500 }, (_, i) => [type, `submission-${type}-${i}`] as const));
    const picksOf = (picker: typeof autoTemplateFor) => shops.map(([type, seed]) => picker(type, seed));

    it("leaves every automatic pick as it was before the design existed", () => {
        const now = picksOf(autoTemplateFor);
        const before = picksOf(pickerFor((family) => ({ ...family, templates: family.templates.filter((t) => t.code !== CODE) })));
        expect(now).toEqual(before);

        // The same shops do move once the mark is gone, so the line above can fail.
        const unmarked = picksOf(pickerFor((family) => ({ ...family, templates: family.templates.map((t) => ({ ...t, manualOnly: undefined })) })));
        expect(unmarked.filter((code, i) => code !== before[i]).length).toBeGreaterThan(1000);
    });

    it("never picks a manual-only design, whatever the shop is called", () => {
        const manual = ALL_TEMPLATES.filter((t) => t.manualOnly).map((t) => t.code);
        expect(manual).toEqual([CODE]);
        const picks = [...picksOf(autoTemplateFor), ...types.map((type) => autoTemplateFor(type, "")), autoTemplateFor("Other", "seed", "Price Board Services")];
        expect(picks.filter((code) => manual.includes(code))).toEqual([]);
    });

    it("keeps a site that already uses it", () => {
        expect(resolveHeroStyle(CODE, "Restaurant", "seed")).toBe(CODE);
        expect(resolveHeroStyle("CY", "Restaurant", "seed")).toBe(CODE);
    });

    it("shows it to an owner only when their site uses it", () => {
        const others = ALL_TEMPLATES.filter((t) => t.code !== CODE);
        expect(ownerTemplates(["services:AS"])).toEqual(others);
        expect(ownerTemplates([])).toEqual(others);
        expect(ownerTemplates([CODE, "services:AS"])).toEqual(ALL_TEMPLATES);
    });

    it("lists its sections in page order and lets the owner type prices", () => {
        expect(sectionsForTemplate(CODE).map((s) => s.block)).toEqual([
            "HERO", "TRUST", "SERVICES", "WHY-US", "GALLERY", "ABOUT", "CREDENTIALS",
            "HOW-IT-WORKS", "TESTIMONIALS", "SERVICE-AREA", "LOCATION", "FAQ", "CTA-BAND", "FOOTER",
        ]);
        expect(TEMPLATE_FIELD_PATHS[CODE]).toEqual(expect.arrayContaining([
            "services.items.N.title", "services.items.N.price", "services.items.N.duration", "services.items.N.note",
        ]));
    });
});

describe("what Price Board shows", () => {
    const board = (content: Record<string, unknown>, visibility = {}) =>
        priceBoard({ layout: { businessName: "Luntian Cleaning" }, visibility, content });
    const visit = { location: { address: "12 Sampaguita Street" } };
    const urls = (count: number) => Array.from({ length: count }, (_, i) => `/photos/${i + 1}.webp`);

    it.each([
        ["https://example.test/a?b=1", "https://example.test/a?b=1"], ["/prices", "/prices"], ["tel:+63 (900) 000-0000", "tel:+639000000000"], ["mailto:hi@example.test", "mailto:hi@example.test"],
        ["javascript:alert(1)", ""], [" JaVaScRiPt:alert(1)", ""], ["java\nscript:alert(1)", ""], ["data:text/html,x", ""], ["//example.test", ""], ["/\\example.test", ""],
        ["https://user:pass@example.test", ""], ["mailto:a\"b@example.test", ""], ["example.test", ""], ["", ""], [undefined, ""], [{}, ""],
    ])("turns the link %j into %j", (value, expected) => expect(safeLink(value)).toBe(expected));

    it("opens only other sites in a new tab", () => {
        expect(newTab("https://example.test")).toEqual({ target: "_blank", rel: "noopener" });
        for (const href of ["#visit", "/prices", "tel:+639000000000", "mailto:hi@example.test"]) expect(newTab(href)).toEqual({});
    });

    it("drops menu links whose section is not on the page, and keeps each row's own number", () => {
        const links = [{ label: "Prices", href: "#services" }, { label: "FAQ", href: "#faq" }, { label: "Contact", href: "#contact" }, { label: "Odd", href: "#constructor" }, { label: "Home", href: "#top" }];
        expect(board({ ...visit, navbar_links: links }).menu).toEqual([{ text: "Contact", href: "#visit", i: 2 }, { text: "Home", href: "#main", i: 4 }]);
        const services = { items: [{ title: "Wash" }] };
        expect(board({ ...visit, services, navbar_links: links }).menu[0]).toEqual({ text: "Prices", href: "#services", i: 0 });
        expect(board({ ...visit, services, navbar_links: links }, { servicesSection: false }).menu.map((link) => link.text)).toEqual(["Contact", "Home"]);
    });

    it("sends a main button to the location, then the phone, then email, and leaves it out when there is none", () => {
        const button = { navCtaText: "Book", navCtaHref: "#services" };
        expect(board({ ...button, ...visit }).headerButton).toEqual({ text: "Book", href: "#visit" });
        const contact = { phone: "+63 900 000 0000", email: "hi@example.test" };
        expect(board({ ...button, contact }, { locationBlock: false }).headerButton.href).toBe("tel:+639000000000");
        expect(board({ ...button, contact: { email: contact.email } }, { locationBlock: false }).headerButton.href).toBe("mailto:hi@example.test");
        expect(board(button).headerButton).toEqual({ text: "", href: "" });
    });

    it("prints a price only when one was typed, and a duration only beside a price", () => {
        const rows = board({ services: { items: [{ title: "Wash", price: "₱45", duration: "/ kilo" }, {}, { title: "Fold", duration: "/ kilo" }, { price: "₱9" }] } }).services.rows;
        expect(rows).toEqual([
            { title: "Wash", desc: "", note: "", price: "₱45", duration: "/ kilo", i: 0 },
            { title: "Fold", desc: "", note: "", price: "", duration: "", i: 2 },
        ]);
    });

    it("uses each photo once: banner, then About, then the gallery", () => {
        const withPhotos = (count: number, about: object = { lead: "We clean." }) =>
            board({ photos: urls(count), hero: { headline: "Hello" }, about, gallery: { items: urls(count).map((image) => ({ image })) } });
        const placed = [0, 1, 2, 3, 5].map((count) => {
            const page = withPhotos(count);
            return [page.hero.photo, page.about.photo, page.gallery.rows.length, page.shown.gallery];
        });
        expect(placed).toEqual([
            ["", "", 0, false], ["/photos/1.webp", "", 0, false], ["/photos/1.webp", "/photos/2.webp", 0, false],
            ["/photos/1.webp", "/photos/2.webp", 1, true], ["/photos/1.webp", "/photos/2.webp", 3, true],
        ]);
        expect(withPhotos(3).gallery.rows).toEqual([{ image: "/photos/3.webp", caption: "", i: 2 }]);
        // No About text: its photo goes back to the gallery.
        expect(withPhotos(3, {}).gallery.rows.map((row) => row.i)).toEqual([1, 2]);
        expect(board({ photos: ["javascript:alert(1)"], hero: { headline: "Hello" } }).hero.photo).toBe("");
    });

    it("leaves no hole in the boxes or the gallery", () => {
        expect([1, 2, 3, 4, 5, 6, 7, 8].map((count) => columnsFor(count, 3))).toEqual([1, 2, 3, 2, 3, 3, 2, 2]);
        expect([1, 2, 3, 4, 5, 6, 7, 8].map((count) => columnsFor(count, 4))).toEqual([1, 2, 3, 4, 3, 3, 4, 4]);
        // Three columns. A wide or tall first tile fills the cell the last row would leave empty.
        expect([1, 2, 3, 4, 5, 6, 7].map(galleryLayout)).toEqual([
            "first-wide phone-first-wide", "pair phone-even", "even phone-first-wide", "first-wide phone-even",
            "first-tall phone-first-wide", "even phone-even", "first-wide phone-first-wide",
        ]);
    });

    it("hides the areas when the only one is the shop's own city", () => {
        expect(board({ business_city: "Imus", area: { places: ["imus"] } }).shown.area).toBe(false);
        expect(board({ business_city: "Imus", area: { places: ["Imus", "Bacoor"] } }).shown.area).toBe(true);
        expect(board({ business_city: "Imus", area: { places: ["Bacoor"] } }).shown.area).toBe(true);
    });

    it("does not pin a shop with cleared coordinates in the sea", () => {
        const place = (lat: unknown, lng: unknown) => board({ location: { address: "Imus", lat, lng } }).location.map?.point;
        expect(place("", "")).toBeNull();
        expect(place(null, 120)).toBeNull();
        expect(place(14.4, 220)).toBeNull();
        expect(place("14.4", 120.9)).toEqual({ lat: 14.4, lng: 120.9 });
    });

    it("shows nothing for an empty site and survives broken data", () => {
        const empty = board({});
        expect(Object.values(empty.shown)).toEqual(Array(10).fill(false));
        expect(empty.hero.show).toBe(false);
        expect(empty.facts).toEqual([]);
        for (const junk of [null, undefined, "text", 7, []]) expect(() => priceBoard(junk)).not.toThrow();
        expect(() => board({ services: { items: [null, "x", 4] }, faq: "no", hero: [], photos: {}, footer: { hours: [null] } })).not.toThrow();
    });
});
