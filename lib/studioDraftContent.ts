import { headlineLines, telHref } from './aiPipeline/fieldMapping';

type StudioBusiness = {
    businessName: string;
    businessType: string;
    city: string;
    address?: string;
    ownerPhone?: string;
    ownerEmail?: string;
    coordinates?: { lat: number; lng: number };
};

/** The builder and its save must agree on the copy, images and intake they read. */
export async function studioDraftFingerprint(
    submission: StudioBusiness & { contentSource?: string; photos?: string[]; templateId?: string; interviewQa?: unknown; transcript?: string },
    website: Record<string, unknown>,
): Promise<string> {
    const input = [studioDraftContent(website, submission), submission.photos, submission.templateId,
        submission.interviewQa,
        // The builder never reads an app interview's transcript, and a repeat transcription must not cancel its draft.
        submission.contentSource === 'owner_intake' ? submission.transcript : null,
        website.enhancedImages];
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(input)));
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

function text(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

/** Adapt Studio's callback to the editable Astro field paths. */
export function studioDraftContent(copy: Record<string, unknown>, business: StudioBusiness) {
    const headline = text(copy.heroHeadline);
    const story = text(copy.aboutDescription);
    if (!headline || !story) return null;

    const name = business.businessName;
    const locality = [business.businessType, business.city].filter(Boolean).join(' · ');
    const sub = text(copy.heroSubHeadline);
    const tagline = text(copy.tagline) || sub || locality || name;
    const aboutHeadline = text(copy.aboutHeadline) || name;
    const servicesHeadline = text(copy.servicesHeadline) || 'Services';
    const servicesDescription = text(copy.servicesSubheadline) || text(copy.servicesDescription);
    const services = Array.isArray(copy.services) ? copy.services.flatMap((service: unknown) => {
        if (!service || typeof service !== 'object' || !('name' in service)) return [];
        const title = text(service.name);
        const description = 'description' in service ? text(service.description) : '';
        return title ? [{ title, desc: description, description }] : [];
    }) : [];
    const phone = business.ownerPhone ?? '';
    const email = business.ownerEmail ?? '';
    const address = [business.address, business.city].filter(Boolean).join(', ');
    const call = telHref(phone);
    const cta = { text: text(copy.heroCtaLabel) || text(copy.contactCta) || (call ? 'Call us' : 'Find us'), href: call || '#visit' };

    return {
        business_name: name,
        business_type: business.businessType,
        tagline,
        about_headline: aboutHeadline,
        about_description: story,
        services_headline: servicesHeadline,
        services_subheadline: servicesDescription,
        hero_badge_text: text(copy.heroBadgeText),
        contact: { phone, email, address },
        navbar_links: [
            { label: 'About', href: '#about' },
            ...(services.length ? [{ label: 'Services', href: '#services' }] : []),
            { label: 'Visit', href: '#visit' },
        ],
        navCtaText: cta.text,
        navCtaHref: cta.href,
        hero: {
            kicker: text(copy.heroBadgeText) || locality,
            headline,
            headlineLines: headlineLines(headline),
            sub,
            cta1: cta,
            ...(services.length ? { cta2: { text: 'See services', href: '#services' } } : {}),
        },
        about: {
            tag: 'Our story',
            headline: aboutHeadline,
            lead: story,
            paragraphs: [],
        },
        services: {
            tag: 'Services',
            headline: servicesHeadline,
            sub: servicesDescription,
            items: services,
        },
        location: { tag: 'Visit', headline: 'Find us', address, phone, ...business.coordinates },
        footer: { brand: name, locality: business.city, blurb: tagline, brand_blurb: tagline },
    };
}
