/** Reviews kontekstining ochiq API'si. */
export { type ReviewActor, ReviewService } from './application/review.service.js';
/** EC-R5 filtri boshqa matnlar uchun ham (TZ LU-3, EC-L17) */
export { needsModeration, type Review, type ReviewId } from './domain/review.js';
export { ReviewInviter } from './interface/review-inviter.js';
export { ReviewsModule } from './reviews.module.js';
