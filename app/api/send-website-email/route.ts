import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@clerk/nextjs/server'
import { fetchQuery, fetchMutation, fetchAction } from 'convex/nextjs'
import { api } from '@/convex/_generated/api'
import { Id } from '@/convex/_generated/dataModel'
import { sendOwnerPreviewEmail, sendPaymentLinkEmail } from '@/lib/email/service'
import { getPaymentConfig } from '@/lib/payment/config'
import { publishPolicyFor } from '@/convex/lib/ownerApp'
import { resolveWebsiteHtml } from '@/lib/website-html'

/**
 * Send payment link to business owner via email (replaces old approval email)
 * Generates cryptographic payment token for secure, one-time payment verification
 * POST /api/send-website-email
 */
export async function POST(request: NextRequest) {
    try {
        // Verify Clerk authentication
        const { userId, getToken } = await auth()
        if (!userId) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        }
        const token = await getToken({ template: 'convex' })
        if (!token) {
            return NextResponse.json({ error: 'Unable to authenticate admin session' }, { status: 401 })
        }

        // Verify admin role using Convex
        const creator = await fetchQuery(api.creators.getByClerkId, { clerkId: userId }, { token })
        if (!creator || creator.role !== 'admin' || creator.isDeleted || creator.status === 'deleted' || creator.status === 'suspended') {
            return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
        }

        const body = await request.json()
        const { submissionId, websiteUrl } = body

        if (!submissionId) {
            return NextResponse.json({ error: 'Submission ID is required' }, { status: 400 })
        }

        // Get the submission from Convex
        const submission = await fetchQuery(api.submissions.getById, {
            id: submissionId as Id<"submissions">
        }, { token })

        if (!submission) {
            return NextResponse.json({ error: 'Submission not found' }, { status: 404 })
        }

        if (submission.giveawayApplication) {
            return NextResponse.json({ error: 'Giveaway websites are free. Use Give Free to send the owner their website.' }, { status: 400 })
        }

        if (!submission.ownerEmail) {
            return NextResponse.json({ error: 'Business owner email not found' }, { status: 400 })
        }

        if (publishPolicyFor(submission) === 'pay_then_publish') {
            const website = await fetchQuery(api.generatedWebsites.getBySubmissionId, {
                submissionId: submissionId as Id<'submissions'>,
            }, { token })
            if (!website || !(await resolveWebsiteHtml(website))) {
                return NextResponse.json({ error: 'Build the private preview before inviting the owner.' }, { status: 409 })
            }
            // The owner cannot open a held site until this step, so it
            // comes before the email that links to it.
            let claimedAt: number | null = null
            if (submission.studioDraft || submission.previewHeldAt || submission.previewEmailSentAt || submission.previewEmailFailedAt) {
                const claim = await fetchMutation(api.studioDraft.claimPreviewSend, {
                    submissionId: submissionId as Id<'submissions'>,
                }, { token })
                if (!claim.send) return NextResponse.json({ error: claim.reason }, { status: 409 })
                claimedAt = claim.claimedAt
            }
            const previewUrl = `${request.nextUrl.origin}/my-business/${encodeURIComponent(submissionId)}`
            try {
                await sendOwnerPreviewEmail({
                    businessName: submission.businessName, ownerName: submission.ownerName,
                    ownerEmail: submission.ownerEmail, amount: submission.amount ?? 0, previewUrl,
                })
            } catch (error) {
                if (claimedAt !== null) {
                    await fetchMutation(api.studioDraft.previewSendFailed, {
                        submissionId: submissionId as Id<'submissions'>, claimedAt,
                    }, { token }).catch((e) => console.error('Failed to record the unsent preview email:', e))
                }
                throw error
            }
            // A private-review invitation is not a payment request: no checkout
            // token, pending_payment status or unpaid-public-site deadline.
            return NextResponse.json({ success: true, previewUrl, message: `Private preview sent to ${submission.ownerEmail}` })
        }

        // Check if payment token already exists for this submission
        const existingToken = await fetchQuery(api.paymentTokens.getBySubmissionId, {
            submissionId: submissionId as Id<"submissions">
        }, { token })

        let paymentToken = existingToken

        // If no token exists, create one
        if (!paymentToken) {
            // Use existing payment reference or generate a new one
            let referenceCode = submission.paymentReference
            if (!referenceCode) {
                // Generate a reference code locally (same logic as paymentReferences.ts)
                const SAFE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
                const chars: string[] = []
                for (let i = 0; i < 8; i++) {
                    chars.push(SAFE_ALPHABET[Math.floor(Math.random() * SAFE_ALPHABET.length)])
                }
                referenceCode = `ND-${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`
            }

            // Create payment token
            paymentToken = await fetchAction(api.paymentTokens.createPaymentToken, {
                submissionId: submissionId as Id<"submissions">,
                referenceCode: referenceCode,
                amount: submission.amount ?? 0,
            }, { token })
        }

        if (!paymentToken) {
            throw new Error('Failed to create payment token')
        }

        // Get published website URL
        let publishedUrl = websiteUrl
        if (!publishedUrl) {
            const website = await fetchQuery(api.generatedWebsites.getBySubmissionId, {
                submissionId: submissionId as Id<"submissions">
            }, { token })
            publishedUrl = website?.publishedUrl
        }

        const paymentConfig = getPaymentConfig()
        const paymentLink = paymentConfig.getPaymentLink(paymentToken.token)

        // Mint an owner claim token → "Edit my website" link (Phase 1 owner portal).
        // Best-effort: if it fails, still send the payment email (claim is additive).
        let editMyWebsiteUrl: string | undefined
        try {
            const claim = await fetchMutation(api.businessOwners.issueClaimTokenForEmail, {
                submissionId: submissionId as Id<"submissions">,
            }, { token })
            const base = process.env.NEXT_PUBLIC_SITE_URL?.startsWith('https://')
                ? process.env.NEXT_PUBLIC_SITE_URL.replace(/\/$/, '')
                : 'https://tendso.com'
            editMyWebsiteUrl = `${base}/my-business/claim?token=${claim.token}`
        } catch (e) {
            console.error('Failed to mint owner claim token (non-fatal):', e)
        }

        // Send payment link email (includes custom domain breakdown if applicable).
        // publishedUrl is computed above and now actually reaches the template —
        // publish always precedes this route, so the bill arrives with a working
        // link to the thing it is billing for.
        await sendPaymentLinkEmail({
            businessName: submission.businessName,
            businessOwnerName: submission.ownerName,
            businessOwnerEmail: submission.ownerEmail,
            amount: submission.amount ?? 0,
            websiteUrl: publishedUrl || undefined,
            referenceCode: paymentToken.referenceCode,
            platformEmail: process.env.WISE_EMAIL,
            customDomain: (submission as any).requestedDomain || undefined,
            domainCostPHP: (submission as any).domainCostPHP || undefined,
            domainChargedPHP: submission.domainChargedPHP,
            websiteListPrice: submission.websiteListPrice,
            editMyWebsiteUrl,
        })

        // Record email sent timestamp
        await fetchMutation(api.paymentTokens.recordEmailSent, {
            token: paymentToken.token,
        }, { token })

        // Mark status as pending_payment and record sentEmailAt
        await fetchMutation(api.admin.markEmailSent, {
            submissionId: submissionId as Id<"submissions">,
            adminId: userId,
        }, { token })

        return NextResponse.json({
            success: true,
            message: `Payment link sent successfully to ${submission.ownerEmail}`,
            paymentLink,
            referenceCode: paymentToken.referenceCode,
        })

    } catch (error: any) {
        console.error('Send payment link error:', error)
        return NextResponse.json(
            { error: error.message || 'Failed to send payment link' },
            { status: 500 }
        )
    }
}
