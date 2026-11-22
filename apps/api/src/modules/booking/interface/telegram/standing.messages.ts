import { defineMessages } from '../../../../platform/telegram/i18n.js';
import { FREE_CANCEL_HOURS } from '../../domain/booking.js';
import {
  MAX_CONSECUTIVE_SKIPS,
  MAX_SKIPS_IN_WINDOW,
  SKIP_WINDOW_WEEKS,
} from '../../domain/standing-booking.js';

/** TZ 4.4.2: doimiy bron matnlari (o'yinchi tilida) */
export const standingMessages = defineMessages(
  {
    /** ISO hafta kuni: 1 = dushanba */
    weekday: (iso: number) =>
      ['dushanba', 'seshanba', 'chorshanba', 'payshanba', 'juma', 'shanba', 'yakshanba'][iso - 1] ??
      '',
    every: (day: string, time: string) => `Har ${day} · ${time}`,
    btnStanding: '🔁 Har hafta shu vaqtda',
    summary: (p: { venue: string; pitch: string; every: string; first: string; price: string }) =>
      `🔁 Doimiy bron\n\n🏟 ${p.venue} · ${p.pitch}\n📅 ${p.every}\n🗓 Birinchi o'yin: ${p.first}\n💰 ${p.price} so'm / hafta (narx o'zgarsa — yangi narx, joyida to'lanadi)`,
    rules: `\n\nℹ️ Bitta haftani o'tkazib yuborish mumkin: ketma-ket ${MAX_CONSECUTIVE_SKIPS} martagacha va ${SKIP_WINDOW_WEEKS} haftada ${MAX_SKIPS_IN_WINDOW} martagacha. Undan ko'p bo'lsa doimiy bron bekor bo'ladi. O'yinga ${FREE_CANCEL_HOURS} soatdan kam qolganda o'tkazish — kech bekor qilish.\n\nQancha muddatga?`,
    btnOpenEnded: '♾ Muddatsiz',
    btnWeeks: (w: number) => `${w / 4} oy (${w} hafta)`,
    btnBack: '⬅️ Orqaga',
    requested: (p: { code: string; phones: string; ttl: string }) =>
      `✅ Doimiy bron so'rovi yuborildi (${p.code}).\n\n📞 Stadion: ${p.phones}\nEgasi tasdiqlagach vaqt har hafta siz uchun band bo'ladi.\n⏳ Egasi ${p.ttl} gacha javob bermasa, so'rov bekor bo'ladi.`,
    busyDates: (dates: string) =>
      `\n\n⚠️ Bu sanalar allaqachon band, ular o'tkazib yuboriladi (hisobga kirmaydi): ${dates}`,
    confirmed: (p: { code: string; venue: string; every: string; next: string }) =>
      `🎉 Doimiy bron tasdiqlandi! (${p.code})\n🏟 ${p.venue}\n📅 ${p.every}\n🗓 Yaqin o'yinlar: ${p.next}\n\nHar o'yindan 24 soat oldin eslatamiz.`,
    rejected: (venue: string, every: string, note: string | null) =>
      `❌ ${venue}, ${every} — doimiy bron so'rovi rad etildi.${note ? `\nSabab: ${note}` : ''}`,
    expired: (venue: string, every: string) =>
      `⌛️ ${venue}, ${every} — egasi o'z vaqtida javob bermadi, doimiy bron so'rovi bekor bo'ldi.`,
    openedForYou: (p: { venue: string; every: string; next: string; phones: string }) =>
      `🔁 «${p.venue}» egasi siz uchun doimiy bron ochdi.\n📅 ${p.every}\n🗓 Yaqin o'yinlar: ${p.next}\n📞 ${p.phones}\n\nRozi bo'lmasangiz, rad eting — reytingingizga ta'sir qilmaydi.`,
    btnDecline: '❌ Men rozi emasman',

    reminder: (p: { venue: string; when: string; price: string; landmark: string }) =>
      `🔁 Ertaga o'yin! (doimiy bron)\n🏟 ${p.venue}\n🕒 ${p.when}\n💰 ${p.price} so'm\n📍 ${p.landmark}`,
    priceChanged: (from: string, to: string) => `\n⚠️ Narx o'zgardi: ${from} → ${to} so'm`,
    btnComing: '✅ Kelamiz',
    btnSkip: "⏭ Bu hafta o'tkazaman",
    btnShare: "📤 Do'stlarga yuborish",
    shareText: (p: { venue: string; when: string; landmark: string }) =>
      `⚽ O'yin: ${p.when}\n🏟 ${p.venue}\n📍 ${p.landmark}`,
    coming: "👍 Zo'r, kutamiz!",
    skipped: "⏭ Bu hafta o'tkazildi. Vaqt boshqalarga ochildi.",
    skippedLate: `\n⚠️ O'yinga ${FREE_CANCEL_HOURS} soatdan kam qolgan edi — kech bekor qilish sifatida yozildi.`,
    skipLimit: (consecutive: number, inWindow: number) =>
      `⚠️ Bu o'tkazish limitdan oshadi (ketma-ket: ${consecutive}, ${SKIP_WINDOW_WEEKS} haftada: ${inWindow}). Davom etsangiz, doimiy bron butunlay bekor bo'ladi.`,
    btnEndAnyway: '✅ Ha, bekor qilinsin',
    btnKeep: "↩️ Yo'q, o'ynaymiz",
    seriesEnded: '↩️ Doimiy bron bekor qilindi. Vaqtlar boshqalarga ochildi.',
    cannot: "Bu amalni endi bajarib bo'lmaydi.",

    endingSoon: (venue: string, every: string, end: string) =>
      `🔁 «${venue}» dagi doimiy broningiz (${every}) ${end} da tugaydi. Uzaytirasizmi?`,
    btnExtend: (w: number) => `➕ ${w} hafta`,
    extended: (end: string) => `✅ Doimiy bron uzaytirildi: ${end}`,
    openEnded: 'muddatsiz',
    weekBusy: (venue: string, date: string) =>
      `⚠️ ${venue}, ${date} — bu hafta maydon band yoki yopiq. Doimiy broningiz shu hafta o'tkazib yuboriladi (hisobga kirmaydi).`,
    terminated: (venue: string, every: string, reason: string) =>
      `↩️ ${venue}, ${every} — doimiy bron to'xtatildi: ${reason}.`,
    reason: (r: string) =>
      ({
        SKIP_LIMIT: "o'tkazishlar limiti",
        NO_SHOW_LIMIT: '8 haftada 2 marta kelinmadi',
        PLAYER_SUSPENDED: "bandlash huquqi vaqtincha to'xtatilgan",
      })[r] ?? r,
    cancelledByOwner: (venue: string, every: string, note: string) =>
      `❌ ${venue}, ${every} — doimiy broningizni egasi bekor qildi.\nSabab: ${note}`,

    btnMine: '🔁 Doimiy bronlarim',
    mineTitle: '🔁 Doimiy bronlaringiz:',
    mineEmpty: "Doimiy bron yo'q. Bo'sh vaqtni tanlab, «🔁 Har hafta shu vaqtda» tugmasini bosing.",
    status: (s: string) =>
      ({
        PENDING: 'egasi tasdiqlashi kutilmoqda',
        ACTIVE: 'faol',
      })[s] ?? s,
    details: (p: {
      code: string;
      venue: string;
      pitch: string;
      every: string;
      status: string;
      next: string;
      end: string;
      skips: number;
      phones: string;
    }) =>
      `🔁 ${p.code}\n🏟 ${p.venue} · ${p.pitch}\n📅 ${p.every}\n📌 ${p.status}\n⏭ Keyingi o'yin: ${p.next}\n🗓 Tugash: ${p.end}\n↩️ ${SKIP_WINDOW_WEEKS} haftada o'tkazilgan: ${p.skips}/${MAX_SKIPS_IN_WINDOW}\n📞 ${p.phones}`,
    btnSkipNext: "⏭ Keyingi haftani o'tkazish",
    btnExtendMenu: '➕ Uzaytirish',
    btnCancelSeries: '❌ Butunlay bekor qilish',
    cancelSeriesConfirm:
      "Doimiy bronni butunlay bekor qilasizmi? Kelgusi barcha o'yinlar bekor bo'ladi.",
    btnYesCancel: '✅ Ha, bekor qilish',
    seriesCancelled: '↩️ Doimiy bron bekor qilindi.',
    weekLabel: '🔁',
  },
  {
    weekday: (iso) =>
      ['понедельникам', 'вторникам', 'средам', 'четвергам', 'пятницам', 'субботам', 'воскресеньям'][
        iso - 1
      ] ?? '',
    every: (day, time) => `По ${day} · ${time}`,
    btnStanding: '🔁 Каждую неделю в это время',
    summary: (p) =>
      `🔁 Постоянная бронь\n\n🏟 ${p.venue} · ${p.pitch}\n📅 ${p.every}\n🗓 Первая игра: ${p.first}\n💰 ${p.price} сум / неделя (если цена изменится — по новой цене, оплата на месте)`,
    rules: `\n\nℹ️ Можно пропустить одну неделю: до ${MAX_CONSECUTIVE_SKIPS} раз подряд и до ${MAX_SKIPS_IN_WINDOW} раз за ${SKIP_WINDOW_WEEKS} недель. Больше — постоянная бронь отменяется. Пропуск менее чем за ${FREE_CANCEL_HOURS} ч до игры — поздняя отмена.\n\nНа какой срок?`,
    btnOpenEnded: '♾ Бессрочно',
    btnWeeks: (w) => `${w / 4} мес. (${w} нед.)`,
    btnBack: '⬅️ Назад',
    requested: (p) =>
      `✅ Запрос на постоянную бронь отправлен (${p.code}).\n\n📞 Стадион: ${p.phones}\nПосле подтверждения время будет закреплено за вами каждую неделю.\n⏳ Если владелец не ответит до ${p.ttl}, запрос отменится.`,
    busyDates: (dates) =>
      `\n\n⚠️ Эти даты уже заняты, они будут пропущены (не учитываются): ${dates}`,
    confirmed: (p) =>
      `🎉 Постоянная бронь подтверждена! (${p.code})\n🏟 ${p.venue}\n📅 ${p.every}\n🗓 Ближайшие игры: ${p.next}\n\nНапомним за 24 часа до каждой игры.`,
    rejected: (venue, every, note) =>
      `❌ ${venue}, ${every} — запрос на постоянную бронь отклонён.${note ? `\nПричина: ${note}` : ''}`,
    expired: (venue, every) =>
      `⌛️ ${venue}, ${every} — владелец не ответил вовремя, запрос на постоянную бронь отменён.`,
    openedForYou: (p) =>
      `🔁 Владелец «${p.venue}» открыл для вас постоянную бронь.\n📅 ${p.every}\n🗓 Ближайшие игры: ${p.next}\n📞 ${p.phones}\n\nЕсли вы не согласны — откажитесь, на рейтинг это не влияет.`,
    btnDecline: '❌ Я не согласен',

    reminder: (p) =>
      `🔁 Завтра игра! (постоянная бронь)\n🏟 ${p.venue}\n🕒 ${p.when}\n💰 ${p.price} сум\n📍 ${p.landmark}`,
    priceChanged: (from, to) => `\n⚠️ Цена изменилась: ${from} → ${to} сум`,
    btnComing: '✅ Придём',
    btnSkip: '⏭ Пропущу эту неделю',
    btnShare: '📤 Отправить друзьям',
    shareText: (p) => `⚽ Игра: ${p.when}\n🏟 ${p.venue}\n📍 ${p.landmark}`,
    coming: '👍 Отлично, ждём!',
    skipped: '⏭ Эта неделя пропущена. Время открыто для других.',
    skippedLate: `\n⚠️ До игры оставалось меньше ${FREE_CANCEL_HOURS} ч — записано как поздняя отмена.`,
    skipLimit: (consecutive, inWindow) =>
      `⚠️ Этот пропуск превышает лимит (подряд: ${consecutive}, за ${SKIP_WINDOW_WEEKS} недель: ${inWindow}). Если продолжить, постоянная бронь будет полностью отменена.`,
    btnEndAnyway: '✅ Да, отменить',
    btnKeep: '↩️ Нет, играем',
    seriesEnded: '↩️ Постоянная бронь отменена. Время открыто для других.',
    cannot: 'Это действие уже недоступно.',

    endingSoon: (venue, every, end) =>
      `🔁 Ваша постоянная бронь в «${venue}» (${every}) заканчивается ${end}. Продлить?`,
    btnExtend: (w) => `➕ ${w} нед.`,
    extended: (end) => `✅ Постоянная бронь продлена: ${end}`,
    openEnded: 'бессрочно',
    weekBusy: (venue, date) =>
      `⚠️ ${venue}, ${date} — на этой неделе поле занято или закрыто. Ваша постоянная бронь на эту неделю пропускается (не учитывается).`,
    terminated: (venue, every, reason) =>
      `↩️ ${venue}, ${every} — постоянная бронь остановлена: ${reason}.`,
    reason: (r) =>
      ({
        SKIP_LIMIT: 'лимит пропусков',
        NO_SHOW_LIMIT: '2 неявки за 8 недель',
        PLAYER_SUSPENDED: 'бронирование временно ограничено',
      })[r] ?? r,
    cancelledByOwner: (venue, every, note) =>
      `❌ ${venue}, ${every} — владелец отменил вашу постоянную бронь.\nПричина: ${note}`,

    btnMine: '🔁 Мои постоянные брони',
    mineTitle: '🔁 Ваши постоянные брони:',
    mineEmpty:
      'Постоянных броней нет. Выберите свободное время и нажмите «🔁 Каждую неделю в это время».',
    status: (s) =>
      ({
        PENDING: 'ждёт подтверждения владельца',
        ACTIVE: 'активна',
      })[s] ?? s,
    details: (p) =>
      `🔁 ${p.code}\n🏟 ${p.venue} · ${p.pitch}\n📅 ${p.every}\n📌 ${p.status}\n⏭ Следующая игра: ${p.next}\n🗓 До: ${p.end}\n↩️ Пропущено за ${SKIP_WINDOW_WEEKS} недель: ${p.skips}/${MAX_SKIPS_IN_WINDOW}\n📞 ${p.phones}`,
    btnSkipNext: '⏭ Пропустить следующую неделю',
    btnExtendMenu: '➕ Продлить',
    btnCancelSeries: '❌ Отменить полностью',
    cancelSeriesConfirm: 'Полностью отменить постоянную бронь? Все будущие игры будут отменены.',
    btnYesCancel: '✅ Да, отменить',
    seriesCancelled: '↩️ Постоянная бронь отменена.',
    weekLabel: '🔁',
  },
);

/** Owner/Staff matnlari — boshqa Owner xabarlari kabi o'zbekcha (TZ 4.6) */
export const standingOwnerText = {
  newRequest: (p: {
    venue: string;
    pitch: string;
    every: string;
    first: string;
    end: string;
    price: string;
    name: string;
    phone: string;
  }) =>
    `🔁 Yangi doimiy bron so'rovi\n🏟 ${p.venue} · ${p.pitch}\n📅 ${p.every}\n🗓 Birinchisi: ${p.first} · muddat: ${p.end}\n💰 ${p.price} so'm / hafta\n👤 ${p.name} · 📱 ${p.phone}`,
  busy: (dates: string) => `\n⚠️ Band sanalar (o'tkazib yuboriladi): ${dates}`,
  confirmed: (by: string, n: number) => `\n\n✅ Tasdiqlandi (${by}): ${n} ta hafta band qilindi.`,
  rejected: (by: string) => `\n\n❌ Rad etildi (${by}).`,
  cancelledByPlayer: (name: string, venue: string, every: string) =>
    `↩️ ${name} doimiy bronni bekor qildi\n🏟 ${venue}\n📅 ${every}`,
  extended: (name: string, venue: string, every: string, end: string) =>
    `🔁 ${name} doimiy bronni uzaytirdi: ${end}\n🏟 ${venue}\n📅 ${every}`,
  terminated: (name: string, venue: string, every: string, reason: string) =>
    `↩️ ${name} — doimiy bron to'xtatildi (${reason}). Kelgusi vaqtlar bo'shatildi.\n🏟 ${venue}\n📅 ${every}`,
  listTitle: '🔁 Doimiy bronlar:',
  listEmpty: "Doimiy bron yo'q. Jadvalda bo'sh vaqtni bosib, «🔁 Doimiy bron»ni tanlang.",
  line: (p: { pitch: string; every: string; name: string; phone: string; pending: boolean }) =>
    `${p.pending ? '🟡' : '🔁'} ${p.pitch} · ${p.every}\n   👤 ${p.name} · 📱 ${p.phone}`,
  details: (p: {
    code: string;
    pitch: string;
    every: string;
    name: string;
    phone: string;
    next: string;
    end: string;
    skips: number;
  }) =>
    `🔁 ${p.code}\n🏟 ${p.pitch}\n📅 ${p.every}\n👤 ${p.name} · 📱 ${p.phone}\n⏭ Keyingi: ${p.next}\n🗓 Tugash: ${p.end}\n↩️ 8 haftada o'tkazilgan: ${p.skips}/${MAX_SKIPS_IN_WINDOW}`,
  btnCancel: '❌ Bekor qilish (sabab bilan)',
  askReason: "Bekor qilish sababini yozing (o'yinchiga yuboriladi):",
  cancelled: "❌ Doimiy bron bekor qilindi, o'yinchiga xabar yuborildi.",
  btnOpen: '🔁 Doimiy bron',
  chooseHours: 'Necha soat? (har hafta)',
  askGuest:
    "Mijoz ismi va telefonini yozing, masalan: «Sardor 901234567». Raqam botda ro'yxatdan o'tgan o'yinchiniki bo'lsa, unga xabar boradi va u rad eta oladi.",
  opened: (every: string, n: number) =>
    `✅ Doimiy bron ochildi: ${every}. ${n} ta hafta band qilindi.`,
  forPlayer: "\n📨 O'yinchiga xabar yuborildi.",
  failed: "Amalni bajarib bo'lmadi (vaqt band yoki ish vaqtidan tashqarida).",
};
