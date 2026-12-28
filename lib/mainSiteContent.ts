import { asServiceArray } from './services-shape'
import { GROUNDING, delimitTranscript, hasWebAddress } from './services/groq.service'

/**
 * The main content generation behind /api/generate-website: what the model is
 * asked for, and how its reply is combined with content that already exists.
 *
 * Two rules hold here:
 *   • an empty answer is a valid answer, so nothing is padded up to a count;
 *   • a reply only ever fills gaps. Saved or edited content is never replaced.
 */

export type MainSiteContent = {
    tagline?: string
    about?: string
    services?: Array<{ name: string; description: string }>
    unique_selling_points?: string[]
    tone?: string
    featured_headline?: string
    featured_subheadline?: string
    featured_products?: Array<Record<string, unknown>>
}

type BusinessDetails = {
    business_name: string
    business_type: string
    owner_name?: string
    owner_phone?: string
    owner_email?: string
    address?: string
    city?: string
    transcript?: string
}

export function mainContentPrompt(business: BusinessDetails): string {
    const type = (business.business_type || '').toLowerCase()
    const isBeauty = /salon|spa|beauty|barber|nail|hair|lash|brow|aesthetic/.test(type)
    const isYmyl = /clinic|dental|medical|doctor|aesthetic/.test(type)
    const details = [
        ['Name', business.business_name],
        ['Type', business.business_type],
        ['Owner', business.owner_name],
        ['Location', [business.address, business.city].filter(Boolean).join(', ')],
        ['Phone', business.owner_phone],
        ['Email', business.owner_email],
    ].flatMap(([label, value]) => (value ? [`${label}: ${value}`] : [])).join('\n')

    return `You are a professional website content writer. Write the main website content for this business.

BUSINESS:
${details}

${business.transcript ? `${delimitTranscript(business.transcript)}\n\n` : ''}${GROUNDING}

Voice: ${isBeauty
        ? 'BEAUTY/SALON — high-touch personal service. Write to people who care about how they are treated, not just the result. Warm and intimate, never gimmicky.'
        : 'GENERAL — concrete, founder-voiced, no SaaS clichés.'}

Return a JSON object with these exact keys:
{
  "tagline": "tagline built from how the owner describes the place (max 10 words), or empty",
  "about": "up to 3 sentences describing the business, or empty",
  "services": [up to 6 of { "name": "2-3 words", "description": "one sentence, up to 20 words, using only what the owner said about it, or empty" } — one entry per service the owner named] or [],
  "unique_selling_points": [up to 4 short reasons the owner gives for choosing them] or [],
  "tone": "${isBeauty ? 'warm, refined' : 'professional-friendly'}",
  "featured_headline": "2-4 word headline for the entries below, or empty",
  "featured_subheadline": "one sentence introducing the entries below, or empty",
  "featured_products": [up to 3 of { "title": "the product or project", "description": "1-3 sentences on what the owner said about it", "tags": ["1-2 word type"], "testimonial": { "quote": "the customer's words as the owner reported them" } } — only specific products or finished projects the owner described] or []
}

RULES:
- SERVICE NAMES: 2-3 words, never a full sentence. SERVICE DESCRIPTIONS: one plain sentence, no "we offer" / "we provide" filler.
- A service the owner only named gets an empty description, not guessed details.
- TESTIMONIALS: only what the owner reported customers saying, in the transcript. If it isn't there, omit "testimonial" entirely. Never invent a customer or a quote — and never output a name: nobody is ever asked who said it, so a name can only be made up.
${isYmyl ? '- This is a medical, dental or aesthetic business. Be precise; no medical claims; no outcomes promised.\n' : ''}- Return ONLY valid JSON, no markdown or additional text`
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value)

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

/**
 * Keep only the keys the prompt asks for, in the shapes the page reads. Contact
 * details and the business name come from the submission, never from a model.
 */
export function parseMainContent(raw: string): MainSiteContent {
    const parsed: unknown = JSON.parse(raw.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim())
    const reply = isRecord(parsed) ? parsed : {}
    const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
    const tagline = text(reply.tagline)

    return {
        tagline: hasWebAddress(tagline) ? '' : tagline,
        about: text(reply.about),
        services: list(reply.services).flatMap((row) => {
            const name = text(isRecord(row) ? row.name : row)
            return name ? [{ name, description: isRecord(row) ? text(row.description) : '' }] : []
        }),
        unique_selling_points: list(reply.unique_selling_points).map(text).filter(Boolean),
        tone: text(reply.tone) || undefined,
        featured_headline: text(reply.featured_headline) || undefined,
        featured_subheadline: text(reply.featured_subheadline) || undefined,
        featured_products: list(reply.featured_products).filter(isRecord).filter((row) => text(row.title)),
    }
}

/**
 * Is there anything for the model to write? A short or emptied service list is
 * an answer, so only a list that was never written counts as missing.
 */
export function needsMainContent(content: Record<string, unknown> | null | undefined, hasTranscript: boolean): boolean {
    if (!content || !content.business_name || !content.tagline || !content.about) return true
    return content.services == null && hasTranscript
}

/** Add what is missing from `existing`. A value that is already there always wins. */
export function fillContentGaps<T extends Record<string, unknown>>(existing: T | null | undefined, generated: MainSiteContent) {
    const filled: Record<string, unknown> = { ...existing }
    for (const [key, value] of Object.entries(generated)) {
        const blankRequired = (key === 'tagline' || key === 'about') && !filled[key]
        if (filled[key] == null || blankRequired) filled[key] = value
    }
    return filled
}

/** Menu links for a new page. With no services there is no Services section to link to. */
export function menuLinksFor<T extends { href: string }>(links: T[], services: unknown): T[] {
    return asServiceArray(services).length > 0 ? links : links.filter((link) => link.href !== '#services')
}

/** Dead contact details this route used to print, and save, for owners who gave none. */
const isPlaceholderEmail = (email: string) => email.toLowerCase() === 'contact@example.com'
const isPlaceholderPhone = (phone: string) => phone.replace(/\D/g, '') === '639000000000'

/**
 * The page's email and phone: the submission's, else what was saved, else blank.
 * The page leaves out a blank one. Placeholders saved by earlier builds are blank.
 */
export function siteEmailAndPhone(
    business: Pick<BusinessDetails, 'owner_email' | 'owner_phone'>,
    saved?: { email?: unknown; phone?: unknown } | null,
): { email: string; phone: string } {
    const email = text(saved?.email)
    const phone = text(saved?.phone)
    return {
        email: business.owner_email || (isPlaceholderEmail(email) ? '' : email),
        phone: business.owner_phone || (isPlaceholderPhone(phone) ? '' : phone),
    }
}
