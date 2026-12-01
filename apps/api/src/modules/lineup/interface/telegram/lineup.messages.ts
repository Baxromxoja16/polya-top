import type { Language } from '@polya/shared-kernel';
import { defineMessages } from '../../../../platform/telegram/i18n.js';
import type { ChangeError, JoinError, OpenError } from '../../application/lineup.service.js';
import { MAX_OPEN_PER_AUTHOR, MAX_PENDING_PER_USER } from '../../application/lineup.service.js';
import { CUTOFF_MINUTES, type LineupLevel, NOTE_MAX } from '../../domain/lineup.js';

export interface CardView {
  needed: number;
  seatsLeft: number;
  venue: string;
  pitch: string;
  landmark: string;
  when: string;
  level: string | null;
  cost: string | null;
  note: string | null;
  author: string;
  reputation: string;
}

export const lineupMessages = defineMessages(
  {
    // Lenta (LU-4)
    feedTitle: (total: number) => `🤝 O'yinchi qidiryapmiz — ${total} ta e'lon`,
    feedEmpty:
      "🤝 Hozircha ochiq e'lon yo'q.\n\nMaydon bandlagan bo'lsangiz-u, odam yetmasa — e'lon bering, shahardagi o'yinchilar qo'shiladi 👇",
    feedLine: (p: { when: string; venue: string; left: number }) =>
      `• ${p.when} · ${p.venue} — ${p.left} ta joy`,
    rangeToday: 'Bugun',
    rangeTomorrow: 'Ertaga',
    rangeAll: 'Hammasi',
    btnPrev: '⬅️',
    btnNext: '➡️',
    btnNew: "➕ E'lon berish",
    btnMine: "📋 Mening e'lonlarim",
    noCity: 'Avval ⚙️ Sozlamalar orqali shaharni tanlang.',

    // Kartochka
    card: (p: CardView) =>
      [
        `🤝 ${p.needed} ta o'yinchi kerak — ${p.seatsLeft} ta joy qoldi`,
        '',
        `🏟 ${p.venue} · ${p.pitch}`,
        `📍 ${p.landmark}`,
        `🕒 ${p.when}`,
        p.level ? `📊 Daraja: ${p.level}` : null,
        p.cost ? `💰 Bir kishiga: ${p.cost}` : null,
        p.note ? `💬 ${p.note}` : null,
        '',
        `👤 ${p.author} · ${p.reputation}`,
      ]
        .filter((l) => l !== null)
        .join('\n'),
    free: 'tekin',
    sum: (s: string) => `${s} so'm`,
    level: (l: LineupLevel) => ({ CASUAL: 'havaskor', MEDIUM: "o'rta", STRONG: 'kuchli' })[l],
    reputation: (p: { completed: number; noShow: number; unreliable: boolean }) =>
      p.completed + p.noShow === 0
        ? '🆕 yangi'
        : `${p.unreliable ? '⚠️ ' : ''}🎯 ${p.completed} marta o'ynagan${p.noShow ? ` · 🚫 ${p.noShow} marta kelmagan` : ''}`,
    statusClosed: "🔒 Bu e'lon yopilgan.",
    statusFull: "✅ Bu e'londa joy qolmadi.",
    yourRequestPending: "⏳ So'rovingiz e'lon egasiga yuborilgan.",
    yourRequestAccepted: "✅ Siz shu o'yindasiz.",
    btnJoin: "✋ Qo'shilaman",
    btnMap: '📍 Xarita',
    btnShare: '📤 Ulashish',
    btnWithdraw: "↩️ So'rovni qaytarib olish",
    btnLeave: '🚪 Chiqaman',
    btnFeed: '⬅️ Lentaga',
    btnManage: '⚙️ Boshqarish',

    // Qo'shilish (LU-5)
    askSize: "Necha kishisiz? (o'zingiz bilan)",
    size: (n: number) => (n === 1 ? 'Faqat men' : `${n} kishi`),
    requested: (author: string) =>
      `✅ So'rov yuborildi. ${author} qabul qilsa, raqamlaringiz almashinadi.`,
    withdrawn: "↩️ So'rov qaytarib olindi.",
    leaveConfirm: "O'yindan chiqasizmi? E'lon egasiga xabar boradi.",
    btnYesLeave: '✅ Ha, chiqaman',
    left: "🚪 Siz o'yindan chiqdingiz.",

    // E'lon berish (LU-1…LU-3)
    chooseBooking: "Qaysi o'yin uchun odam qidiryapsiz?",
    noBookings:
      "E'lon berish uchun tasdiqlangan bandlov kerak (o'yinga 30 daqiqadan ko'p qolgan bo'lsin). Avval maydon bandlang 👇",
    btnFind: "⚽ Bo'sh maydon topish",
    askNeeded: (when: string) => `🕒 ${when}\n\nNecha o'yinchi kerak?`,
    askLevel: "O'yin darajasi qanday?",
    levelAny: "Farqi yo'q",
    askCost: "Bir kishiga qancha to'lov? (o'zingiz kelishgan narx)",
    costNone: "Ko'rsatmayman",
    costFree: 'Tekin',
    costOther: '✍️ Boshqa summa',
    askCostText: 'Summani yozing (masalan, 25000 yoki 25k):',
    invalidCost: "❌ Summa 0–500 000 so'm bo'lsin. Qayta yozing:",
    askNote: `Izoh qo'shasizmi? (≤ ${NOTE_MAX} belgi, masalan: "Forma oq rangda")`,
    btnSkip: "⏭ O'tkazib yuborish",
    invalidNote: `❌ Izoh ${NOTE_MAX} belgidan oshmasin, telefon raqami va havola bo'lmasin. Qayta yozing:`,
    preview: (card: string) => `📝 E'lon shunday ko'rinadi:\n\n${card}`,
    btnPublish: "✅ E'lon qilish",
    btnCancel: '❌ Bekor qilish',
    published:
      "🎉 E'lon qilindi! Shahardagi o'yinchilar ko'radi. Qo'shilish so'rovlari shu yerga keladi.\n\nTezroq to'lishi uchun guruhlarga ulashing 👇",
    draftLost: "E'lon qoralamasi topilmadi. Qaytadan boshlang.",

    // Boshqarish (LU-9…LU-11)
    mineTitle: "📋 Mening e'lonlarim",
    mineEmpty: "Sizda faol e'lon yoki so'rov yo'q.",
    mineAuthored: "Mening e'lonlarim:",
    mineJoined: "Qo'shilgan o'yinlarim:",
    manageTitle: (card: string, accepted: number, pending: number) =>
      `${card}\n\n✅ Qabul qilingan: ${accepted} · ⏳ Kutayotgan: ${pending}`,
    btnPeople: '👥 Ishtirokchilar',
    btnEditNeeded: "🔢 Kerakli sonni o'zgartirish",
    btnEditNote: "💬 Izohni o'zgartirish",
    btnClose: "🔒 E'lonni yopish",
    closeConfirm: "E'lonni yopasizmi? Kutayotgan so'rovlar rad etiladi.",
    btnYesClose: '✅ Ha, yopish',
    closed: "🔒 E'lon yopildi.",
    peopleTitle: '👥 Ishtirokchilar:',
    peopleEmpty: "Hozircha hech kim yo'q.",
    personAccepted: (name: string, size: number, phone: string) =>
      `✅ ${name}${size > 1 ? ` (+${size - 1})` : ''} · 📱 ${phone}`,
    personPending: (name: string, size: number) => `⏳ ${name}${size > 1 ? ` (+${size - 1})` : ''}`,
    btnAccept: (name: string) => `✅ ${name}`,
    btnDecline: (name: string) => `❌ ${name}`,
    btnRemove: (name: string) => `🚪 ${name} ni chiqarish`,
    saved: '✅ Saqlandi.',
    btnBack: '⬅️ Orqaga',

    // Xabarnomalar (4.6)
    toAuthorRequest: (p: {
      name: string;
      size: number;
      reputation: string;
      when: string;
      venue: string;
    }) =>
      `🤝 Yangi qo'shilish so'rovi\n🏟 ${p.venue} · 🕒 ${p.when}\n\n👤 ${p.name}${p.size > 1 ? ` (+${p.size - 1} kishi)` : ''}\n${p.reputation}\n\nQabul qilsangiz, raqamlaringiz almashinadi.`,
    toJoinerAccepted: (p: {
      venue: string;
      landmark: string;
      when: string;
      author: string;
      phone: string;
      cost: string | null;
    }) =>
      `🎉 Qabul qilindingiz!\n\n🏟 ${p.venue}\n📍 ${p.landmark}\n🕒 ${p.when}${p.cost ? `\n💰 Bir kishiga: ${p.cost}` : ''}\n\n👤 ${p.author}\n📱 ${p.phone}\nKelishib oling 🤝`,
    toAuthorAccepted: (p: { name: string; phone: string; left: number }) =>
      `✅ ${p.name} qabul qilindi · 📱 ${p.phone}\n${p.left > 0 ? `Yana ${p.left} ta joy bor.` : "🎉 Jamoa to'ldi! E'lon yopildi."}`,
    toJoinerDeclined: (p: { venue: string; when: string }) =>
      `😕 ${p.venue}, ${p.when} — e'lon egasi so'rovni qabul qilmadi. Boshqa e'lonlarni ko'ring 👇`,
    toJoinerFull: (p: { venue: string; when: string }) =>
      `😕 ${p.venue}, ${p.when} — bu e'londa joy qolmadi. Boshqa e'lonlarni ko'ring 👇`,
    toJoinerClosed: (p: { venue: string; when: string }) =>
      `🔒 ${p.venue}, ${p.when} — e'lon yopildi. Boshqa e'lonlarni ko'ring 👇`,
    toJoinerExpired: (p: { venue: string; when: string }) =>
      `⌛️ ${p.venue}, ${p.when} — e'lon egasi o'z vaqtida javob bermadi, so'rov bekor bo'ldi.`,
    toJoinerRemoved: (p: { venue: string; when: string }) =>
      `🚪 ${p.venue}, ${p.when} — e'lon egasi sizni ro'yxatdan chiqardi.`,
    toAllCancelled: (p: { venue: string; when: string }) =>
      `❌ ${p.venue}, ${p.when} — o'yin bekor qilindi (maydon bandlovi bekor bo'ldi).`,
    toAuthorLeft: (p: { name: string; left: number }) =>
      `🚪 ${p.name} o'yindan chiqdi. Bo'sh joy: ${p.left}. E'lon yana ochiq.`,
    btnFeedShort: "🤝 Boshqa e'lonlar",
    shareText: (p: { needed: number; venue: string; when: string }) =>
      `🤝 ${p.when}, «${p.venue}» — ${p.needed} ta o'yinchi kerak! Qo'shilish:`,

    // LU-8: e'lon egasiga eslatma
    toAuthorReminder: (p: { name: string; venue: string; when: string }) =>
      `⏰ ${p.name} 2 soatdan beri javob kutyapti\n🏟 ${p.venue} · 🕒 ${p.when}\n\nQabul qilasizmi?`,

    // LU-13: "Odam kerak" xabarlari
    alert: (card: string) => `🔔 Yangi e'lon — odam kerak!\n\n${card}`,
    btnAlertsOff: "🔕 Bunday xabarlarni o'chirish",
    alertsScreen: (on: boolean) =>
      `🔔 "Odam kerak" xabarlari: ${on ? 'yoqilgan ✅' : "o'chirilgan"}\n\nYoqsangiz, shahringizda kimgadir o'yinchi kerak bo'lganda xabar olasiz (08:00–22:00, kuniga ko'pi bilan 5 ta).`,
    btnAlertsOn: '🔔 Yoqish',
    btnAlertsDisable: "🔕 O'chirish",
    btnAlerts: (on: boolean) => `${on ? '🔔' : '🔕'} "Odam kerak" xabarlari`,
    alertsOn: "🔔 Yoqildi. Yangi e'lonlar haqida xabar beramiz.",
    alertsOff: "🔕 O'chirildi. Sozlamalarda qayta yoqish mumkin.",
  },
  {
    feedTitle: (total) => `🤝 Ищем игроков — объявлений: ${total}`,
    feedEmpty:
      '🤝 Открытых объявлений пока нет.\n\nЗабронировали поле, но не хватает людей? Дайте объявление — игроки города присоединятся 👇',
    feedLine: (p) => `• ${p.when} · ${p.venue} — мест: ${p.left}`,
    rangeToday: 'Сегодня',
    rangeTomorrow: 'Завтра',
    rangeAll: 'Все',
    btnPrev: '⬅️',
    btnNext: '➡️',
    btnNew: '➕ Дать объявление',
    btnMine: '📋 Мои объявления',
    noCity: 'Сначала выберите город в ⚙️ Настройках.',

    card: (p) =>
      [
        `🤝 Нужно игроков: ${p.needed} — свободно мест: ${p.seatsLeft}`,
        '',
        `🏟 ${p.venue} · ${p.pitch}`,
        `📍 ${p.landmark}`,
        `🕒 ${p.when}`,
        p.level ? `📊 Уровень: ${p.level}` : null,
        p.cost ? `💰 С человека: ${p.cost}` : null,
        p.note ? `💬 ${p.note}` : null,
        '',
        `👤 ${p.author} · ${p.reputation}`,
      ]
        .filter((l) => l !== null)
        .join('\n'),
    free: 'бесплатно',
    sum: (s) => `${s} сум`,
    level: (l) => ({ CASUAL: 'любительский', MEDIUM: 'средний', STRONG: 'сильный' })[l],
    reputation: (p) =>
      p.completed + p.noShow === 0
        ? '🆕 новичок'
        : `${p.unreliable ? '⚠️ ' : ''}🎯 сыграл ${p.completed} раз${p.noShow ? ` · 🚫 не пришёл ${p.noShow} раз` : ''}`,
    statusClosed: '🔒 Это объявление закрыто.',
    statusFull: '✅ В этом объявлении мест нет.',
    yourRequestPending: '⏳ Ваша заявка отправлена автору.',
    yourRequestAccepted: '✅ Вы в этой игре.',
    btnJoin: '✋ Присоединяюсь',
    btnMap: '📍 Карта',
    btnShare: '📤 Поделиться',
    btnWithdraw: '↩️ Отозвать заявку',
    btnLeave: '🚪 Выйти',
    btnFeed: '⬅️ К ленте',
    btnManage: '⚙️ Управление',

    askSize: 'Сколько вас? (вместе с вами)',
    size: (n) => (n === 1 ? 'Только я' : `${n} человека`),
    requested: (author) =>
      `✅ Заявка отправлена. Если ${author} примет её, вы обменяетесь номерами.`,
    withdrawn: '↩️ Заявка отозвана.',
    leaveConfirm: 'Выйти из игры? Автор объявления получит уведомление.',
    btnYesLeave: '✅ Да, выйти',
    left: '🚪 Вы вышли из игры.',

    chooseBooking: 'Для какой игры ищете игроков?',
    noBookings:
      'Для объявления нужна подтверждённая бронь (до игры больше 30 минут). Сначала забронируйте поле 👇',
    btnFind: '⚽ Найти свободное поле',
    askNeeded: (when) => `🕒 ${when}\n\nСколько игроков нужно?`,
    askLevel: 'Какой уровень игры?',
    levelAny: 'Неважно',
    askCost: 'Сколько платит каждый? (ваша договорённость)',
    costNone: 'Не указывать',
    costFree: 'Бесплатно',
    costOther: '✍️ Другая сумма',
    askCostText: 'Напишите сумму (например, 25000 или 25k):',
    invalidCost: '❌ Сумма должна быть 0–500 000 сум. Напишите ещё раз:',
    askNote: `Добавите комментарий? (≤ ${NOTE_MAX} символов, например: «Форма белая»)`,
    btnSkip: '⏭ Пропустить',
    invalidNote: `❌ Комментарий до ${NOTE_MAX} символов, без телефонов и ссылок. Напишите ещё раз:`,
    preview: (card) => `📝 Объявление будет выглядеть так:\n\n${card}`,
    btnPublish: '✅ Опубликовать',
    btnCancel: '❌ Отмена',
    published:
      '🎉 Объявление опубликовано! Игроки города его увидят. Заявки придут сюда.\n\nЧтобы набрать быстрее, поделитесь в группах 👇',
    draftLost: 'Черновик не найден. Начните заново.',

    mineTitle: '📋 Мои объявления',
    mineEmpty: 'У вас нет активных объявлений и заявок.',
    mineAuthored: 'Мои объявления:',
    mineJoined: 'Игры, куда я записан:',
    manageTitle: (card, accepted, pending) =>
      `${card}\n\n✅ Принято: ${accepted} · ⏳ Ожидают: ${pending}`,
    btnPeople: '👥 Участники',
    btnEditNeeded: '🔢 Изменить количество',
    btnEditNote: '💬 Изменить комментарий',
    btnClose: '🔒 Закрыть объявление',
    closeConfirm: 'Закрыть объявление? Ожидающие заявки будут отклонены.',
    btnYesClose: '✅ Да, закрыть',
    closed: '🔒 Объявление закрыто.',
    peopleTitle: '👥 Участники:',
    peopleEmpty: 'Пока никого.',
    personAccepted: (name, size, phone) =>
      `✅ ${name}${size > 1 ? ` (+${size - 1})` : ''} · 📱 ${phone}`,
    personPending: (name, size) => `⏳ ${name}${size > 1 ? ` (+${size - 1})` : ''}`,
    btnAccept: (name) => `✅ ${name}`,
    btnDecline: (name) => `❌ ${name}`,
    btnRemove: (name) => `🚪 Убрать ${name}`,
    saved: '✅ Сохранено.',
    btnBack: '⬅️ Назад',

    toAuthorRequest: (p) =>
      `🤝 Новая заявка\n🏟 ${p.venue} · 🕒 ${p.when}\n\n👤 ${p.name}${p.size > 1 ? ` (+${p.size - 1} чел.)` : ''}\n${p.reputation}\n\nЕсли примете — вы обменяетесь номерами.`,
    toJoinerAccepted: (p) =>
      `🎉 Вас приняли!\n\n🏟 ${p.venue}\n📍 ${p.landmark}\n🕒 ${p.when}${p.cost ? `\n💰 С человека: ${p.cost}` : ''}\n\n👤 ${p.author}\n📱 ${p.phone}\nДоговоритесь 🤝`,
    toAuthorAccepted: (p) =>
      `✅ ${p.name} принят · 📱 ${p.phone}\n${p.left > 0 ? `Осталось мест: ${p.left}.` : '🎉 Команда собрана! Объявление закрыто.'}`,
    toJoinerDeclined: (p) =>
      `😕 ${p.venue}, ${p.when} — автор не принял заявку. Посмотрите другие объявления 👇`,
    toJoinerFull: (p) =>
      `😕 ${p.venue}, ${p.when} — мест больше нет. Посмотрите другие объявления 👇`,
    toJoinerClosed: (p) => `🔒 ${p.venue}, ${p.when} — объявление закрыто. Посмотрите другие 👇`,
    toJoinerExpired: (p) => `⌛️ ${p.venue}, ${p.when} — автор не ответил вовремя, заявка отменена.`,
    toJoinerRemoved: (p) => `🚪 ${p.venue}, ${p.when} — автор убрал вас из списка.`,
    toAllCancelled: (p) => `❌ ${p.venue}, ${p.when} — игра отменена (бронь поля отменена).`,
    toAuthorLeft: (p) =>
      `🚪 ${p.name} вышел из игры. Свободно мест: ${p.left}. Объявление снова открыто.`,
    btnFeedShort: '🤝 Другие объявления',
    shareText: (p) => `🤝 ${p.when}, «${p.venue}» — нужно игроков: ${p.needed}! Присоединяйтесь:`,

    toAuthorReminder: (p) =>
      `⏰ ${p.name} ждёт ответа уже 2 часа\n🏟 ${p.venue} · 🕒 ${p.when}\n\nПримете?`,

    alert: (card) => `🔔 Новое объявление — нужны игроки!\n\n${card}`,
    btnAlertsOff: '🔕 Отключить такие сообщения',
    alertsScreen: (on) =>
      `🔔 Уведомления «Нужны игроки»: ${on ? 'включены ✅' : 'выключены'}\n\nЕсли включить, вы будете получать сообщения, когда в вашем городе ищут игроков (08:00–22:00, не больше 5 в день).`,
    btnAlertsOn: '🔔 Включить',
    btnAlertsDisable: '🔕 Выключить',
    btnAlerts: (on) => `${on ? '🔔' : '🔕'} Уведомления «Нужны игроки»`,
    alertsOn: '🔔 Включено. Будем сообщать о новых объявлениях.',
    alertsOff: '🔕 Выключено. Включить снова можно в настройках.',
  },
);

export const openErrors: Record<Language, Record<OpenError, string>> = {
  uz: {
    NOT_ELIGIBLE: "Bu bandlov uchun e'lon berib bo'lmaydi (u tasdiqlanmagan yoki sizniki emas).",
    TOO_LATE: `O'yinga ${CUTOFF_MINUTES} daqiqadan kam qoldi — egasiga o'zingiz qo'ng'iroq qiling.`,
    TOO_MANY_OPEN: `Bir vaqtda ko'pi bilan ${MAX_OPEN_PER_AUTHOR} ta faol e'lon bo'ladi.`,
    ALREADY_OPEN: "Bu o'yin uchun e'lon allaqachon bor.",
    INVALID_NOTE: lineupMessagesInvalidNote('uz'),
    INVALID: "Ma'lumotlarda xato bor. Qaytadan boshlang.",
  },
  ru: {
    NOT_ELIGIBLE: 'Для этой брони нельзя дать объявление (она не подтверждена или не ваша).',
    TOO_LATE: `До игры меньше ${CUTOFF_MINUTES} минут — позвоните владельцу сами.`,
    TOO_MANY_OPEN: `Одновременно можно иметь не больше ${MAX_OPEN_PER_AUTHOR} активных объявлений.`,
    ALREADY_OPEN: 'Для этой игры объявление уже есть.',
    INVALID_NOTE: lineupMessagesInvalidNote('ru'),
    INVALID: 'Ошибка в данных. Начните заново.',
  },
};

function lineupMessagesInvalidNote(lang: Language): string {
  return lang === 'ru'
    ? 'Комментарий не должен содержать телефоны, ссылки и грубые слова.'
    : "Izohda telefon raqami, havola yoki so'kinish bo'lmasin.";
}

export const joinErrors: Record<Language, Record<JoinError, string>> = {
  uz: {
    PHONE_REQUIRED: 'Telefon raqamingiz kerak.',
    RESTRICTED: "Ko'p marta kelmaganingiz uchun hozircha o'yinlarga qo'shila olmaysiz.",
    NOT_FOUND: "E'lon topilmadi.",
    PLAYER_OVERLAP: "Shu vaqtda sizning boshqa o'yiningiz bor.",
    TOO_MANY_PENDING: `Bir vaqtda ko'pi bilan ${MAX_PENDING_PER_USER} ta so'rov kutishi mumkin. Javobni kuting yoki birini qaytarib oling.`,
    INVALID: "Noto'g'ri tanlov.",
    INVALID_NOTE: "Noto'g'ri izoh.",
    FORBIDDEN: 'Bu amal sizga ruxsat etilmagan.',
    TOO_LATE: `O'yinga ${CUTOFF_MINUTES} daqiqadan kam qoldi — qo'shilish yopildi.`,
    NOT_OPEN: "Bu e'lon yopilgan yoki joy qolmagan.",
    NO_SEATS: 'Shuncha joy qolmadi. Kamroq kishini tanlang.',
    OWN_LINEUP: "Bu sizning e'loningiz.",
    ALREADY_REQUESTED: "Siz allaqachon so'rov yuborgansiz.",
    NOT_ALLOWED_AGAIN: "Bu e'longa qayta so'rov yuborib bo'lmaydi.",
    NOT_PENDING: "So'rov allaqachon hal qilingan.",
    NOT_ACCEPTED: "Bu o'yinchi ro'yxatda yo'q.",
    BELOW_ACCEPTED: "Qabul qilinganlardan kam bo'lishi mumkin emas.",
    NOT_AUTHOR: "Faqat e'lon egasi.",
  },
  ru: {
    PHONE_REQUIRED: 'Нужен ваш номер телефона.',
    RESTRICTED: 'Из-за частых неявок вы пока не можете присоединяться к играм.',
    NOT_FOUND: 'Объявление не найдено.',
    PLAYER_OVERLAP: 'В это время у вас другая игра.',
    TOO_MANY_PENDING: `Одновременно может ждать не больше ${MAX_PENDING_PER_USER} заявок. Дождитесь ответа или отзовите одну.`,
    INVALID: 'Неверный выбор.',
    INVALID_NOTE: 'Неверный комментарий.',
    FORBIDDEN: 'Это действие вам недоступно.',
    TOO_LATE: `До игры меньше ${CUTOFF_MINUTES} минут — запись закрыта.`,
    NOT_OPEN: 'Объявление закрыто или мест нет.',
    NO_SEATS: 'Столько мест не осталось. Выберите меньше.',
    OWN_LINEUP: 'Это ваше объявление.',
    ALREADY_REQUESTED: 'Вы уже отправили заявку.',
    NOT_ALLOWED_AGAIN: 'Повторная заявка в это объявление невозможна.',
    NOT_PENDING: 'Заявка уже обработана.',
    NOT_ACCEPTED: 'Этого игрока нет в списке.',
    BELOW_ACCEPTED: 'Не может быть меньше уже принятых.',
    NOT_AUTHOR: 'Только автор объявления.',
  },
};

/** `ChangeError` — `JoinError`ning qismi */
export const changeErrors = joinErrors as Record<Language, Record<ChangeError, string>>;
