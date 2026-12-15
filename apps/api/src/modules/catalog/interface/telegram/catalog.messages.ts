import { defineMessages } from '../../../../platform/telegram/i18n.js';
import type { ProfileGap } from '../../domain/venue.js';

export const catalogMessages = defineMessages(
  {
    // --- Owner paneli ---
    panelTitle: '🏟 Stadionlarim',
    panelEmpty: "Sizda hali stadion yo'q. Birinchisini qo'shing 👇",
    btnAddVenue: "➕ Stadion qo'shish",
    btnDailyOn: '🗓 Ertangi jadval (21:00): yoqilgan',
    btnDailyOff: "🗓 Ertangi jadval (21:00): o'chirilgan",
    btnPending: "⏳ So'rovlar",
    btnToday: '📋 Bugungi jadval',
    btnStanding: '🔁 Doimiy bronlar',
    statusPending: '⏳ tasdiqlanmoqda',
    statusApproved: '🟢 faol',
    statusRejected: '🔴 rad etilgan',
    statusArchived: '🗄 arxivda',
    statusBlocked: '⛔️ bloklangan',

    // --- Onboarding (TZ VC-2) ---
    resumeDraft: (name: string) => `Sizda tugallanmagan stadion bor: «${name}». Davom ettiramizmi?`,
    btnResume: '▶️ Davom ettirish',
    btnRestart: '🆕 Yangidan boshlash',
    askName: '1/5. Polya nomini yozing (masalan: «Olmaliq Arena»):',
    invalidName: "❌ Nom 2–60 belgidan iborat bo'lishi kerak. Qayta yozing:",
    askLocation:
      '2/5. 📍 Stadion qayerda joylashgan?\n\n' +
      '• Stadion yonidamisiz — pastdagi «📍 Men hozir stadiondaman» tugmasini bosing.\n' +
      "• Boshqa joydamisiz — 📎 → Lokatsiya → xaritani surib, pinni stadion ustiga qo'ying → Yuborish.\n" +
      '• Yoki Google / Yandex / 2GIS xarita havolasini tashlang.\n\n' +
      "Viloyat va shahar/tumanni o'zimiz aniqlaymiz.",
    btnAtStadium: '📍 Men hozir stadiondaman',
    locationNotText:
      "📍 Bu lokatsiya emas. Stadion yonida bo'lsangiz — pastdagi tugmani bosing, aks holda " +
      '📎 → Lokatsiya orqali xaritada belgilang yoki xarita havolasini tashlang.',
    mapLinkUnreadable:
      "❌ Havoladan stadion nuqtasini o'qiy olmadim. 📎 → Lokatsiya orqali xaritada belgilang " +
      'yoki koordinatani yozing (masalan: 41.3111, 69.2797).',
    locationDetected: (area: string) =>
      `✅ ${area}\nNoto'g'ri bo'lsa — shunchaki boshqa lokatsiya yuboring.`,
    locationUpdated: (area: string) => `✅ Lokatsiya yangilandi: ${area}`,
    outsideCoverage:
      "❌ Bu lokatsiya O'zbekiston hududida emas. Stadion turgan joyni xaritada belgilab, qayta yuboring:",
    askLandmark:
      '3/5. Orientir — odamlar qanday topadi? (masalan: «5-mikrorayon, 21-maktab orqasida»)\n' +
      "Shart emas — «⏭ O'tkazib yuborish» ni bosing.",
    btnSkipLandmark: "⏭ O'tkazib yuborish",
    invalidLandmark: "❌ Orientir kamida 5 belgidan iborat bo'lishi kerak. Qayta yozing:",
    askHours: "4/5. Ish vaqti (har kuni bir xil, keyin o'zgartirish mumkin):",
    btnOtherHours: '✏️ Boshqa',
    askCustomHours: 'Ish vaqtini yozing, masalan: «08-23» yoki «16:00-02:00»:',
    invalidHours: '❌ Tushunmadim. Butun soatlarda yozing, masalan «08-23» yoki «16-02»:',
    hoursChosen: (hours: string, overnight: boolean) =>
      `🕒 Ish vaqti: ${hours}${overnight ? ' (yarim tundan keyin ertasi kungacha)' : ''}`,
    askPrice: "5/5. 1 soatlik narx (so'mda), masalan: «150000» yoki «150k»:",
    invalidPrice: "❌ Narxni tushunmadim. Masalan: «150000», «150 000 so'm» yoki «150k»:",
    confirmPrice: (price: string) => `${price} so'm demoqchimisiz?`,
    btnYes: '✅ Ha',
    submitted: (name: string) =>
      `✅ «${name}» yuborildi! Admin tasdiqlagach qidiruvda ko'rinadi.\n\n` +
      "📊 Profil: 50% to'ldirilgan.\nKeyingi qadam: rasm qo'shing (+20%).",
    btnManage: '⚙️ Boshqarish',
    phoneRequired: "Stadion qo'shish uchun telefon raqamingiz kerak.",
    cityRequired: 'Avval sozlamalarda shahringizni tanlang: ⚙️ Sozlamalar → 🏙 Shahar.',
    cityInactive:
      "Bu viloyatda hozircha yangi stadion qabul qilinmayapti. Savollar bo'lsa, admin bilan bog'laning.",
    notOwner: "Stadion qo'shish uchun avval Owner arizasi tasdiqlanishi kerak.",

    // --- Stadion egasi arizasi (TZ VC-1: bitta oqim) ---
    applyIntro:
      "🏟 Stadion egasi bo'lish uchun ariza.\n\n" +
      "Stadioningiz haqida 5 ta savolga javob bering. Admin tasdiqlagach, siz stadion egasi bo'lasiz va stadioningiz qidiruvda ko'rinadi.",
    applyPending: "⏳ Arizangiz ko'rib chiqilmoqda. Tasdiqlangach xabar beramiz.",
    applySubmitted: (name: string) =>
      `✅ Arizangiz qabul qilindi: «${name}».\n\n` +
      "Admin tasdiqlagach, siz stadion egasi bo'lasiz va stadioningiz qidiruvda ko'rinadi. Shundan keyin rasm qo'shishingiz mumkin.",
    applyApproved: (name: string) =>
      `🎉 Tabriklaymiz! Siz stadion egasi sifatida tasdiqlandingiz, «${name}» endi qidiruvda ko'rinadi.\n\n` +
      "«🏟 Stadion egasiman» tugmasi orqali stadioningizni boshqaring: rasm (+20%) va tavsif qo'shing.",
    applyRejected: (name: string, reason: string | null) =>
      `Afsuski, «${name}» bo'yicha arizangiz rad etildi.${reason ? `\nSabab: ${reason}` : ''}\n\n` +
      "Qayta ariza berish uchun «🏟 Stadion egasiman» tugmasini bosing. Savollar bo'lsa, admin bilan bog'laning.",

    // --- Admin qarori natijasi ---
    venueApproved: (name: string) => `🎉 «${name}» tasdiqlandi va endi qidiruvda ko'rinadi!`,
    // --- TZ AD-7: profilni to'ldirish eslatmasi ---
    profileReminder: (name: string, pct: number, lines: string) =>
      `📋 «${name}» profili ${pct}% to'ldirilgan.\n` +
      "O'yinchilar rasmi va lokatsiyasi bor stadionni ko'proq tanlaydi. Qo'shing:\n" +
      `${lines}\n\n` +
      "👇 Tugmani bosing — bot nima yuborishni o'zi aytadi.",
    gapLine: (gap: ProfileGap, points: number) =>
      `• ${
        {
          PHOTOS: '🖼 Rasm',
          LOCATION: '📍 Lokatsiya',
          PITCH_DETAILS: '⚽ Maydon formati va qoplamasi',
          AMENITIES: '✅ Qulayliklar (parkovka, dush…)',
          DESCRIPTION: '📝 Qisqa tavsif',
        }[gap]
      } (+${points}%)`,
    btnStartWith: (gap: ProfileGap) =>
      ({
        PHOTOS: "▶️ Rasm qo'shishdan boshlash",
        LOCATION: '▶️ Lokatsiya yuborishdan boshlash',
        PITCH_DETAILS: '▶️ Maydon tafsilotlaridan boshlash',
        AMENITIES: '▶️ Qulayliklarni belgilashdan boshlash',
        DESCRIPTION: '▶️ Tavsif yozishdan boshlash',
      })[gap],
    btnVenuePage: '📋 Stadion sahifasi',
    premiumEnding: (name: string, days: number, until: string) =>
      `⏳ «${name}»: PREMIUM ${days === 1 ? 'ertaga' : `${days} kundan keyin`} tugaydi (${until}).\n\n` +
      "Uzaytirish uchun admin bilan bog'laning. Tugagach ma'lumotlar o'chmaydi — faqat FREE limitlari amal qiladi.",
    founderTrial: (until: string) =>
      `🎁 Siz — «Asoschi hamkor»! PREMIUM tarif ${until} gacha bepul: 15 ta rasm, qidiruvda «⭐ Tavsiya etiladi», chegirma e'lonlari.`,
    venueRejected: (name: string, reason: string | null) =>
      `«${name}» rad etildi.${reason ? `\nSabab: ${reason}` : ''}\n\nTahrirlab, qayta yuborishingiz mumkin: 🏟 Stadion egasiman → stadion → 🔁 Qayta yuborish.`,
  },
  {
    panelTitle: '🏟 Мои стадионы',
    panelEmpty: 'У вас пока нет стадионов. Добавьте первый 👇',
    btnAddVenue: '➕ Добавить стадион',
    btnDailyOn: '🗓 Расписание на завтра (21:00): вкл',
    btnDailyOff: '🗓 Расписание на завтра (21:00): выкл',
    btnPending: '⏳ Запросы',
    btnToday: '📋 Расписание на сегодня',
    btnStanding: '🔁 Постоянные брони',
    statusPending: '⏳ на проверке',
    statusApproved: '🟢 активен',
    statusRejected: '🔴 отклонён',
    statusArchived: '🗄 в архиве',
    statusBlocked: '⛔️ заблокирован',

    resumeDraft: (name) => `У вас есть незавершённый стадион: «${name}». Продолжим?`,
    btnResume: '▶️ Продолжить',
    btnRestart: '🆕 Начать заново',
    askName: '1/5. Напишите название поля (например: «Olmaliq Arena»):',
    invalidName: '❌ Название должно содержать 2–60 символов. Напишите ещё раз:',
    askLocation:
      '2/5. 📍 Где находится стадион?\n\n' +
      '• Вы рядом со стадионом — нажмите кнопку «📍 Я сейчас на стадионе» ниже.\n' +
      '• Вы в другом месте — 📎 → Геопозиция → передвиньте карту, поставьте метку на стадион → Отправить.\n' +
      '• Или пришлите ссылку Google / Яндекс / 2GIS.\n\n' +
      'Область и город/район определим сами.',
    btnAtStadium: '📍 Я сейчас на стадионе',
    locationNotText:
      '📍 Это не локация. Если вы у стадиона — нажмите кнопку ниже, иначе отметьте точку ' +
      'на карте: 📎 → Геопозиция, или пришлите ссылку на карту.',
    mapLinkUnreadable:
      '❌ Не удалось прочитать точку из ссылки. Отметьте стадион на карте: 📎 → Геопозиция ' +
      'или напишите координаты (например: 41.3111, 69.2797).',
    locationDetected: (area) => `✅ ${area}\nЕсли неверно — просто отправьте другую локацию.`,
    locationUpdated: (area) => `✅ Локация обновлена: ${area}`,
    outsideCoverage:
      '❌ Эта локация не на территории Узбекистана. Отметьте место стадиона на карте и отправьте ещё раз:',
    askLandmark:
      '3/5. Ориентир — как вас найти? (например: «5-микрорайон, за школой №21»)\n' +
      'Необязательно — нажмите «⏭ Пропустить».',
    btnSkipLandmark: '⏭ Пропустить',
    invalidLandmark: '❌ Ориентир должен содержать минимум 5 символов. Напишите ещё раз:',
    askHours: '4/5. Время работы (каждый день одинаково, потом можно изменить):',
    btnOtherHours: '✏️ Другое',
    askCustomHours: 'Напишите время работы, например: «08-23» или «16:00-02:00»:',
    invalidHours: '❌ Не понял. Укажите целые часы, например «08-23» или «16-02»:',
    hoursChosen: (hours, overnight) =>
      `🕒 Время работы: ${hours}${overnight ? ' (после полуночи — до следующего дня)' : ''}`,
    askPrice: '5/5. Цена за 1 час (в сумах), например: «150000» или «150k»:',
    invalidPrice: '❌ Не понял цену. Например: «150000», «150 000 сум» или «150k»:',
    confirmPrice: (price) => `Вы имели в виду ${price} сум?`,
    btnYes: '✅ Да',
    submitted: (name) =>
      `✅ «${name}» отправлен! После одобрения администратором он появится в поиске.\n\n` +
      '📊 Профиль заполнен на 50%.\nДальше: добавьте фото (+20%).',
    btnManage: '⚙️ Управление',
    phoneRequired: 'Чтобы добавить стадион, нужен ваш номер телефона.',
    cityRequired: 'Сначала выберите город в настройках: ⚙️ Настройки → 🏙 Город.',
    cityInactive:
      'В этой области пока не принимаются новые стадионы. Если есть вопросы, свяжитесь с администратором.',
    notOwner: 'Чтобы добавить стадион, заявка владельца должна быть одобрена.',

    applyIntro:
      '🏟 Заявка на роль владельца стадиона.\n\n' +
      'Ответьте на 5 вопросов о стадионе. После одобрения администратором вы станете владельцем, а стадион появится в поиске.',
    applyPending: '⏳ Ваша заявка на рассмотрении. Сообщим, когда её одобрят.',
    applySubmitted: (name) =>
      `✅ Заявка принята: «${name}».\n\n` +
      'После одобрения вы станете владельцем, а стадион появится в поиске. Затем можно добавить фото.',
    applyApproved: (name) =>
      `🎉 Поздравляем! Вы подтверждены как владелец стадиона, «${name}» теперь виден в поиске.\n\n` +
      'Управляйте стадионом через кнопку «🏟 Я владелец стадиона»: добавьте фото (+20%) и описание.',
    applyRejected: (name, reason) =>
      `К сожалению, заявка по «${name}» отклонена.${reason ? `\nПричина: ${reason}` : ''}\n\n` +
      'Чтобы подать заново, нажмите «🏟 Я владелец стадиона». Если есть вопросы, свяжитесь с администратором.',

    venueApproved: (name) => `🎉 «${name}» одобрен и теперь виден в поиске!`,
    profileReminder: (name, pct, lines) =>
      `📋 Профиль «${name}» заполнен на ${pct}%.\n` +
      'Игроки чаще выбирают стадионы с фото и локацией. Добавьте:\n' +
      `${lines}\n\n` +
      '👇 Нажмите кнопку — бот сам подскажет, что отправить.',
    gapLine: (gap, points) =>
      `• ${
        {
          PHOTOS: '🖼 Фото',
          LOCATION: '📍 Локация',
          PITCH_DETAILS: '⚽ Формат и покрытие поля',
          AMENITIES: '✅ Удобства (парковка, душ…)',
          DESCRIPTION: '📝 Короткое описание',
        }[gap]
      } (+${points}%)`,
    btnStartWith: (gap) =>
      ({
        PHOTOS: '▶️ Начать с фото',
        LOCATION: '▶️ Начать с локации',
        PITCH_DETAILS: '▶️ Начать с данных поля',
        AMENITIES: '▶️ Начать с удобств',
        DESCRIPTION: '▶️ Начать с описания',
      })[gap],
    btnVenuePage: '📋 Страница стадиона',
    premiumEnding: (name, days, until) =>
      `⏳ «${name}»: PREMIUM заканчивается ${days === 1 ? 'завтра' : `через ${days} дней`} (${until}).\n\n` +
      'Для продления свяжитесь с админом. Данные не удалятся — будут действовать лимиты FREE.',
    founderTrial: (until) =>
      `🎁 Вы — «Партнёр-основатель»! PREMIUM бесплатно до ${until}: 15 фото, «⭐ Рекомендуем» в поиске, объявления о скидках.`,
    venueRejected: (name, reason) =>
      `«${name}» отклонён.${reason ? `\nПричина: ${reason}` : ''}\n\nИсправьте и отправьте снова: 🏟 Я владелец стадиона → стадион → 🔁 Отправить снова.`,
  },
);

/** "150 000" */
export const formatSum = (amount: number) => amount.toLocaleString('ru-RU').replace(/ /g, ' ');
