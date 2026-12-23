/**
 * How people reach Tendso. One place, so the footer, the Help Center's contact
 * card and the error state never disagree.
 */
import { safeStoreUrl } from "./v2/appLinks";

export { SUPPORT_EMAIL } from "../packages/shared/contact";
/** The registered company behind Tendso. */
export const OPERATOR = "VONAS, OPC";
/**
 * The field-agent Discord server, where new creators get onboarded and coached.
 * The invite comes only from NEXT_PUBLIC_DISCORD_INVITE_URL, inlined at build
 * time (https only, no credentials). Empty means unset or invalid: pages then
 * leave their Discord link out.
 */
export const DISCORD_INVITE_URL = safeStoreUrl(process.env.NEXT_PUBLIC_DISCORD_INVITE_URL, "");
