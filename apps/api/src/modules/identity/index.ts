/**
 * Identity kontekstining ochiq API'si. Boshqa kontekstlar FAQAT shu fayldan import qiladi
 * (dependency-cruiser: module-boundaries).
 */
export {
  type AccountView,
  IdentityQueries,
  type UserContactView,
} from './application/identity.queries.js';
export { type AudienceMember, MarketingAudience } from './application/marketing-audience.js';
export {
  OwnerApplicationFacade,
  type OwnerApplicationSettlement,
} from './application/owner-application.use-cases.js';
export {
  type BlockUserError,
  GrantRoleUseCase,
  SetUserBlockedUseCase,
} from './application/update-profile.use-cases.js';
export {
  type BotBlockedPage,
  type BotBlockedUserView,
  type UserCounts,
  UserStatistics,
} from './application/user-statistics.js';
export { IdentityModule } from './identity.module.js';
export { PhoneGate } from './interface/telegram/phone-gate.js';
