# ADR-0007: Admin web paneli — hisobotlar uchun faqat o'qiladigan read model

- **Holat:** Qabul qilingan
- **Sana:** 2026-12-07
- **Bog'liq:** TZ 4.7, 7.7; frontend TZ (`polya_top_frontend/docs/TZ.md`) 2–4; ADR-0001, ADR-0006

## Kontekst
Admin hozir faqat bot orqali ishlaydi (`/stats`, `/pending`, `/blockuser`...). Platformani to'liq kuzatish uchun web panel kerak:
- qaysi Owner'ga so'rov kelyapti, u qancha vaqtda javob beryapti, nechtasini rad etyapti, nechtasini javobsiz qoldiryapti;
- stadionlar, bandlovlar (holatlar tarixi bilan), foydalanuvchilar, doimiy bronlar, e'lonlar, sharhlar, kampaniyalar, obunalar, shaharlar bo'yicha statistika.

Bu ma'lumotlar 6+ bounded context'ga tarqalgan (Booking, Catalog, Identity, Lineup, Reviews, Subscription, Marketing). Ularni har bir kontekstning port'i orqali yig'ish:
- o'nlab yangi query metodlarini talab qiladi;
- aggregatsiyani (median, p90, kun bo'yicha seriya, heatmap) xotirada bajarishga majbur qiladi.

## Qaror
- Yangi `reporting` moduli — **CQRS read side**. U `AdminReports` port'i (application) va `MongoAdminReports` adapteri (infrastructure) dan iborat.
- Adapter kolleksiyalarni **to'g'ridan-to'g'ri, faqat o'qish uchun** so'raydi (`connection.db.collection(...)`, aggregation pipeline):
  - `$median`/`$percentile` (`method: 'approximate'`);
  - `$dateToString`/`$isoDayOfWeek` (`timezone` bilan — kun shahar vaqti bo'yicha).
- Hech qachon yozmaydi. Barcha **amallar** (tasdiqlash, bloklash, premium, moderatsiya) mavjud use case/facade'lar orqali bajariladi (`VenueReview`, `ModerationNotifier`, `FeatureGate`...). Bot bilan bir xil xabarnomalar, bir xil invariantlar.
- Javob — tayyor API DTO'lari (`@polya/contracts/admin.ts`), domain modeli yo'q.
- Metrikalar ta'rifi bitta joyda: `application/funnel.ts` (unit testli) va `infrastructure/pipelines.ts` (`bookingFacts`). Owner qarori bandlov `history`sidan aniqlanadi (`by` — kim, `null` — tizim).
- Davr: `from`/`to` (shahar kuni, ikkala chegara kiradi), standart — oxirgi 30 kun, ko'pi bilan 366 kun. Taqqoslash uchun — oldingi teng davr.
- Admin jadvallari **offset** bilan sahifalanadi (`limit ≤ 200`). Saralash istalgan ustun bo'yicha, umumiy son ko'rsatiladi.
- Kirish:
  - `AdminGuard` — DB'dagi `ADMIN` roli **va** `ADMIN_TELEGRAM_IDS` ro'yxati;
  - brauzerga kirish — botdagi `/web` beradigan bir martalik kod (Redis, 5 daqiqa, GETDEL) → `POST /auth/code` → JWT.

## Oqibatlari
- ➕ Bitta pipeline bilan har qanday kesim (Owner, stadion, shahar, kun, soat). Yangi hisobot faqat shu modulda qo'shiladi.
- ➕ Domain kontekstlari hisobot ehtiyojlari bilan "ifloslanmaydi".
- ➖ Read model kolleksiya sxemalariga bog'liq. Maydon nomi o'zgarsa, reporting ham o'zgaradi; buni e2e test (`test/admin/admin-web.e2e.spec.ts`) ushlaydi.
- ➖ Hisob har so'rovda jonli bajariladi. Hozirgi hajmda (minglab bandlov) ms'larda, chunki indekslar mavjud. Hajm oshsa — kunlik snapshot kolleksiyasi (materialized view) qo'shiladi, API o'zgarmaydi.
- ➖ Stadion/Owner ro'yxatlari xotirada saralanadi (stadionlar soni yuzlab). Minglab bo'lsa — `$facet` bilan DB'ga o'tkaziladi.
