/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as admin from "../admin.js";
import type * as adminAccess from "../adminAccess.js";
import type * as affiliates from "../affiliates.js";
import type * as aiKeys from "../aiKeys.js";
import type * as aiPipeline_orchestrator from "../aiPipeline/orchestrator.js";
import type * as aiPipeline_persist from "../aiPipeline/persist.js";
import type * as aiPipeline_progress from "../aiPipeline/progress.js";
import type * as aiPipeline_providers from "../aiPipeline/providers.js";
import type * as aiPipeline_steps from "../aiPipeline/steps.js";
import type * as aiPipeline_validators from "../aiPipeline/validators.js";
import type * as airtable from "../airtable.js";
import type * as analytics from "../analytics.js";
import type * as analyticsJobs from "../analyticsJobs.js";
import type * as announcements from "../announcements.js";
import type * as approvals from "../approvals.js";
import type * as attribution from "../attribution.js";
import type * as auditLogs from "../auditLogs.js";
import type * as booking from "../booking.js";
import type * as buildProgress from "../buildProgress.js";
import type * as businessOwners from "../businessOwners.js";
import type * as callReminders from "../callReminders.js";
import type * as changeRequests from "../changeRequests.js";
import type * as creatorOverrides from "../creatorOverrides.js";
import type * as creatorPortal from "../creatorPortal.js";
import type * as creatorProgram from "../creatorProgram.js";
import type * as creatorReminders from "../creatorReminders.js";
import type * as creators from "../creators.js";
import type * as crons from "../crons.js";
import type * as discord from "../discord.js";
import type * as discordMembers from "../discordMembers.js";
import type * as domains from "../domains.js";
import type * as drive from "../drive.js";
import type * as driveHelpers from "../driveHelpers.js";
import type * as earnings from "../earnings.js";
import type * as escalations from "../escalations.js";
import type * as fieldAgentOnboarding from "../fieldAgentOnboarding.js";
import type * as files from "../files.js";
import type * as followUp from "../followUp.js";
import type * as generatedWebsites from "../generatedWebsites.js";
import type * as giveaway from "../giveaway.js";
import type * as giveawayEmails from "../giveawayEmails.js";
import type * as http from "../http.js";
import type * as hyperagent from "../hyperagent.js";
import type * as intakeVoice from "../intakeVoice.js";
import type * as kb from "../kb.js";
import type * as knowledge from "../knowledge.js";
import type * as knowledgeAI from "../knowledgeAI.js";
import type * as knowledgeAccount from "../knowledgeAccount.js";
import type * as knowledgeContent_affiliates from "../knowledgeContent/affiliates.js";
import type * as knowledgeContent_common from "../knowledgeContent/common.js";
import type * as knowledgeContent_fieldAgents from "../knowledgeContent/fieldAgents.js";
import type * as knowledgeContent_owners from "../knowledgeContent/owners.js";
import type * as knowledgeContent_types from "../knowledgeContent/types.js";
import type * as knowledgeFlowGuides from "../knowledgeFlowGuides.js";
import type * as knowledgeHelpFacts from "../knowledgeHelpFacts.js";
import type * as knowledgeRoleGuides from "../knowledgeRoleGuides.js";
import type * as knowledgeSeed from "../knowledgeSeed.js";
import type * as knowledgeTraining from "../knowledgeTraining.js";
import type * as landingLeads from "../landingLeads.js";
import type * as leadNotes from "../leadNotes.js";
import type * as leads from "../leads.js";
import type * as lib_affiliateCalendar from "../lib/affiliateCalendar.js";
import type * as lib_affiliateOffer from "../lib/affiliateOffer.js";
import type * as lib_affiliateSignup from "../lib/affiliateSignup.js";
import type * as lib_affiliateSocialLinks from "../lib/affiliateSocialLinks.js";
import type * as lib_attribution from "../lib/attribution.js";
import type * as lib_auth from "../lib/auth.js";
import type * as lib_availability from "../lib/availability.js";
import type * as lib_calendarCalls from "../lib/calendarCalls.js";
import type * as lib_cloudflare from "../lib/cloudflare.js";
import type * as lib_communityFinds from "../lib/communityFinds.js";
import type * as lib_creatorRecruits from "../lib/creatorRecruits.js";
import type * as lib_encryption from "../lib/encryption.js";
import type * as lib_enhancedImages from "../lib/enhancedImages.js";
import type * as lib_fxRate from "../lib/fxRate.js";
import type * as lib_giveaway from "../lib/giveaway.js";
import type * as lib_h3 from "../lib/h3.js";
import type * as lib_hostinger from "../lib/hostinger.js";
import type * as lib_interviewRecording from "../lib/interviewRecording.js";
import type * as lib_knowledgeAccess from "../lib/knowledgeAccess.js";
import type * as lib_knowledgeAssistant from "../lib/knowledgeAssistant.js";
import type * as lib_mediaChunker from "../lib/mediaChunker.js";
import type * as lib_ownerApp from "../lib/ownerApp.js";
import type * as lib_ownerAuth from "../lib/ownerAuth.js";
import type * as lib_ownerCreatorCode from "../lib/ownerCreatorCode.js";
import type * as lib_ownerInbox from "../lib/ownerInbox.js";
import type * as lib_paymentPricing from "../lib/paymentPricing.js";
import type * as lib_phone from "../lib/phone.js";
import type * as lib_prospectViewport from "../lib/prospectViewport.js";
import type * as lib_quality from "../lib/quality.js";
import type * as lib_referralCodes from "../lib/referralCodes.js";
import type * as lib_reminders from "../lib/reminders.js";
import type * as lib_settlement from "../lib/settlement.js";
import type * as lib_shopCaptureProgress from "../lib/shopCaptureProgress.js";
import type * as lib_studioRound from "../lib/studioRound.js";
import type * as lib_submissionAccess from "../lib/submissionAccess.js";
import type * as lib_submissionReview from "../lib/submissionReview.js";
import type * as lib_tendsoGoogle from "../lib/tendsoGoogle.js";
import type * as lib_wise from "../lib/wise.js";
import type * as lib_wiseWebhookVerify from "../lib/wiseWebhookVerify.js";
import type * as migrations_migrateContent from "../migrations/migrateContent.js";
import type * as nativeBookings from "../nativeBookings.js";
import type * as notifications from "../notifications.js";
import type * as outreach from "../outreach.js";
import type * as outreachAuth from "../outreachAuth.js";
import type * as outscraper from "../outscraper.js";
import type * as ownerApp from "../ownerApp.js";
import type * as ownerEmails from "../ownerEmails.js";
import type * as ownerInbox from "../ownerInbox.js";
import type * as ownerIntake from "../ownerIntake.js";
import type * as ownerPayments from "../ownerPayments.js";
import type * as ownerSiteEdits from "../ownerSiteEdits.js";
import type * as owners from "../owners.js";
import type * as paymentSimulator from "../paymentSimulator.js";
import type * as paymentTokens from "../paymentTokens.js";
import type * as payments from "../payments.js";
import type * as payoutMethods from "../payoutMethods.js";
import type * as prospects from "../prospects.js";
import type * as prospectsMigration from "../prospectsMigration.js";
import type * as r2 from "../r2.js";
import type * as referrals from "../referrals.js";
import type * as scrape from "../scrape.js";
import type * as seed_houseCreator from "../seed/houseCreator.js";
import type * as settings from "../settings.js";
import type * as storage from "../storage.js";
import type * as studioDraft from "../studioDraft.js";
import type * as submissions from "../submissions.js";
import type * as transcription from "../transcription.js";
import type * as unpublish from "../unpublish.js";
import type * as visitRequests from "../visitRequests.js";
import type * as websiteContent from "../websiteContent.js";
import type * as withdrawals from "../withdrawals.js";
import type * as xendit from "../xendit.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  admin: typeof admin;
  adminAccess: typeof adminAccess;
  affiliates: typeof affiliates;
  aiKeys: typeof aiKeys;
  "aiPipeline/orchestrator": typeof aiPipeline_orchestrator;
  "aiPipeline/persist": typeof aiPipeline_persist;
  "aiPipeline/progress": typeof aiPipeline_progress;
  "aiPipeline/providers": typeof aiPipeline_providers;
  "aiPipeline/steps": typeof aiPipeline_steps;
  "aiPipeline/validators": typeof aiPipeline_validators;
  airtable: typeof airtable;
  analytics: typeof analytics;
  analyticsJobs: typeof analyticsJobs;
  announcements: typeof announcements;
  approvals: typeof approvals;
  attribution: typeof attribution;
  auditLogs: typeof auditLogs;
  booking: typeof booking;
  buildProgress: typeof buildProgress;
  businessOwners: typeof businessOwners;
  callReminders: typeof callReminders;
  changeRequests: typeof changeRequests;
  creatorOverrides: typeof creatorOverrides;
  creatorPortal: typeof creatorPortal;
  creatorProgram: typeof creatorProgram;
  creatorReminders: typeof creatorReminders;
  creators: typeof creators;
  crons: typeof crons;
  discord: typeof discord;
  discordMembers: typeof discordMembers;
  domains: typeof domains;
  drive: typeof drive;
  driveHelpers: typeof driveHelpers;
  earnings: typeof earnings;
  escalations: typeof escalations;
  fieldAgentOnboarding: typeof fieldAgentOnboarding;
  files: typeof files;
  followUp: typeof followUp;
  generatedWebsites: typeof generatedWebsites;
  giveaway: typeof giveaway;
  giveawayEmails: typeof giveawayEmails;
  http: typeof http;
  hyperagent: typeof hyperagent;
  intakeVoice: typeof intakeVoice;
  kb: typeof kb;
  knowledge: typeof knowledge;
  knowledgeAI: typeof knowledgeAI;
  knowledgeAccount: typeof knowledgeAccount;
  "knowledgeContent/affiliates": typeof knowledgeContent_affiliates;
  "knowledgeContent/common": typeof knowledgeContent_common;
  "knowledgeContent/fieldAgents": typeof knowledgeContent_fieldAgents;
  "knowledgeContent/owners": typeof knowledgeContent_owners;
  "knowledgeContent/types": typeof knowledgeContent_types;
  knowledgeFlowGuides: typeof knowledgeFlowGuides;
  knowledgeHelpFacts: typeof knowledgeHelpFacts;
  knowledgeRoleGuides: typeof knowledgeRoleGuides;
  knowledgeSeed: typeof knowledgeSeed;
  knowledgeTraining: typeof knowledgeTraining;
  landingLeads: typeof landingLeads;
  leadNotes: typeof leadNotes;
  leads: typeof leads;
  "lib/affiliateCalendar": typeof lib_affiliateCalendar;
  "lib/affiliateOffer": typeof lib_affiliateOffer;
  "lib/affiliateSignup": typeof lib_affiliateSignup;
  "lib/affiliateSocialLinks": typeof lib_affiliateSocialLinks;
  "lib/attribution": typeof lib_attribution;
  "lib/auth": typeof lib_auth;
  "lib/availability": typeof lib_availability;
  "lib/calendarCalls": typeof lib_calendarCalls;
  "lib/cloudflare": typeof lib_cloudflare;
  "lib/communityFinds": typeof lib_communityFinds;
  "lib/creatorRecruits": typeof lib_creatorRecruits;
  "lib/encryption": typeof lib_encryption;
  "lib/enhancedImages": typeof lib_enhancedImages;
  "lib/fxRate": typeof lib_fxRate;
  "lib/giveaway": typeof lib_giveaway;
  "lib/h3": typeof lib_h3;
  "lib/hostinger": typeof lib_hostinger;
  "lib/interviewRecording": typeof lib_interviewRecording;
  "lib/knowledgeAccess": typeof lib_knowledgeAccess;
  "lib/knowledgeAssistant": typeof lib_knowledgeAssistant;
  "lib/mediaChunker": typeof lib_mediaChunker;
  "lib/ownerApp": typeof lib_ownerApp;
  "lib/ownerAuth": typeof lib_ownerAuth;
  "lib/ownerCreatorCode": typeof lib_ownerCreatorCode;
  "lib/ownerInbox": typeof lib_ownerInbox;
  "lib/paymentPricing": typeof lib_paymentPricing;
  "lib/phone": typeof lib_phone;
  "lib/prospectViewport": typeof lib_prospectViewport;
  "lib/quality": typeof lib_quality;
  "lib/referralCodes": typeof lib_referralCodes;
  "lib/reminders": typeof lib_reminders;
  "lib/settlement": typeof lib_settlement;
  "lib/shopCaptureProgress": typeof lib_shopCaptureProgress;
  "lib/studioRound": typeof lib_studioRound;
  "lib/submissionAccess": typeof lib_submissionAccess;
  "lib/submissionReview": typeof lib_submissionReview;
  "lib/tendsoGoogle": typeof lib_tendsoGoogle;
  "lib/wise": typeof lib_wise;
  "lib/wiseWebhookVerify": typeof lib_wiseWebhookVerify;
  "migrations/migrateContent": typeof migrations_migrateContent;
  nativeBookings: typeof nativeBookings;
  notifications: typeof notifications;
  outreach: typeof outreach;
  outreachAuth: typeof outreachAuth;
  outscraper: typeof outscraper;
  ownerApp: typeof ownerApp;
  ownerEmails: typeof ownerEmails;
  ownerInbox: typeof ownerInbox;
  ownerIntake: typeof ownerIntake;
  ownerPayments: typeof ownerPayments;
  ownerSiteEdits: typeof ownerSiteEdits;
  owners: typeof owners;
  paymentSimulator: typeof paymentSimulator;
  paymentTokens: typeof paymentTokens;
  payments: typeof payments;
  payoutMethods: typeof payoutMethods;
  prospects: typeof prospects;
  prospectsMigration: typeof prospectsMigration;
  r2: typeof r2;
  referrals: typeof referrals;
  scrape: typeof scrape;
  "seed/houseCreator": typeof seed_houseCreator;
  settings: typeof settings;
  storage: typeof storage;
  studioDraft: typeof studioDraft;
  submissions: typeof submissions;
  transcription: typeof transcription;
  unpublish: typeof unpublish;
  visitRequests: typeof visitRequests;
  websiteContent: typeof websiteContent;
  withdrawals: typeof withdrawals;
  xendit: typeof xendit;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  agent: import("@convex-dev/agent/_generated/component.js").ComponentApi<"agent">;
};
